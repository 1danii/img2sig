// img2sig — converts SVG files into a legacy Preview signature store
// (com.apple.Preview.signatures.plist) that AnnotationKit migrates into
// the iCloud Keychain the next time Preview opens the signature list.
//
// Build:  swiftc -O img2sig.swift -o img2sig
// Usage:  ./img2sig [--key HEX32] [--height PT] [--baseline FRAC] [--out FILE] [--png DIR] a.svg [b.svg ...]

import AppKit
import CommonCrypto
import CoreGraphics
import Foundation

// MARK: - CLI

var keyHex: String?
var targetHeight: CGFloat = 100
var baselineFrac: CGFloat = 0.25
var outPath = "com.apple.Preview.signatures.plist"
var pngDir: String?
var inputs: [String] = []

var argIt = CommandLine.arguments.dropFirst().makeIterator()
while let a = argIt.next() {
    switch a {
    case "--key": keyHex = argIt.next()
    case "--height": targetHeight = CGFloat(Double(argIt.next() ?? "") ?? 100)
    case "--baseline": baselineFrac = CGFloat(Double(argIt.next() ?? "") ?? 0.25)
    case "--out": outPath = argIt.next() ?? outPath
    case "--png": pngDir = argIt.next()
    case "-h", "--help":
        print("usage: img2sig [--key HEX32] [--height PT=100] [--baseline FRAC=0.25] [--out FILE] [--png DIR] file.svg ...")
        exit(0)
    default: inputs.append(a)
    }
}
guard !inputs.isEmpty else { fputs("no input SVG\n", stderr); exit(1) }

func die(_ s: String) -> Never { fputs("error: \(s)\n", stderr); exit(1) }

// MARK: - SVG transform parsing

func numbers(_ s: Substring) -> [CGFloat] {
    var out: [CGFloat] = []
    var sc = PathScanner(String(s))
    while let n = sc.number() { out.append(n) }
    return out
}

func parseTransform(_ s: String) -> CGAffineTransform {
    var t = CGAffineTransform.identity
    let re = try! NSRegularExpression(pattern: "(matrix|translate|scale|rotate|skewX|skewY)\\s*\\(([^)]*)\\)")
    for m in re.matches(in: s, range: NSRange(s.startIndex..., in: s)) {
        let name = String(s[Range(m.range(at: 1), in: s)!])
        let v = numbers(s[Range(m.range(at: 2), in: s)!])
        var x = CGAffineTransform.identity
        switch name {
        case "matrix" where v.count == 6: x = CGAffineTransform(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5])
        case "translate": x = CGAffineTransform(translationX: v.first ?? 0, y: v.count > 1 ? v[1] : 0)
        case "scale": x = CGAffineTransform(scaleX: v.first ?? 1, y: v.count > 1 ? v[1] : (v.first ?? 1))
        case "rotate":
            let r = (v.first ?? 0) * .pi / 180
            if v.count == 3 {
                x = CGAffineTransform(translationX: v[1], y: v[2]).rotated(by: r).translatedBy(x: -v[1], y: -v[2])
            } else { x = CGAffineTransform(rotationAngle: r) }
        case "skewX": x = CGAffineTransform(a: 1, b: 0, c: tan((v.first ?? 0) * .pi / 180), d: 1, tx: 0, ty: 0)
        case "skewY": x = CGAffineTransform(a: 1, b: tan((v.first ?? 0) * .pi / 180), c: 0, d: 1, tx: 0, ty: 0)
        default: break
        }
        // SVG: transform list applies right-to-left to points => t = x * t (x applied first)
        t = x.concatenating(t)
    }
    return t
}

// MARK: - Path data parsing

struct PathScanner {
    let c: [UInt8]; var i = 0
    init(_ s: String) { c = Array(s.utf8) }
    mutating func skipSep() { while i < c.count, c[i] == 32 || c[i] == 9 || c[i] == 10 || c[i] == 13 || c[i] == 44 { i += 1 } }
    mutating func command() -> UInt8? {
        skipSep()
        guard i < c.count else { return nil }
        let ch = c[i]
        if (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122), ch != 101, ch != 69 { i += 1; return ch }
        return nil
    }
    var atEnd: Bool { mutating get { skipSep(); return i >= c.count } }
    mutating func flag() -> CGFloat? {
        skipSep(); guard i < c.count, c[i] == 48 || c[i] == 49 else { return number() }
        defer { i += 1 }; return c[i] == 49 ? 1 : 0
    }
    mutating func number() -> CGFloat? {
        skipSep()
        let start = i
        if i < c.count, c[i] == 43 || c[i] == 45 { i += 1 }
        var digits = false, dot = false
        while i < c.count {
            if c[i] >= 48 && c[i] <= 57 { digits = true; i += 1 }
            else if c[i] == 46 && !dot { dot = true; i += 1 }
            else { break }
        }
        if digits, i < c.count, c[i] == 101 || c[i] == 69 {
            var j = i + 1
            if j < c.count, c[j] == 43 || c[j] == 45 { j += 1 }
            if j < c.count, c[j] >= 48 && c[j] <= 57 {
                i = j; while i < c.count, c[i] >= 48 && c[i] <= 57 { i += 1 }
            }
        }
        guard digits else { i = start; return nil }
        return CGFloat(Double(String(decoding: c[start..<i], as: UTF8.self))!)
    }
}

func addArc(_ p: CGMutablePath, from p0: CGPoint, rx rxIn: CGFloat, ry ryIn: CGFloat, phiDeg: CGFloat,
            large: Bool, sweep: Bool, to p1: CGPoint) {
    var rx = abs(rxIn), ry = abs(ryIn)
    if rx == 0 || ry == 0 || p0 == p1 { p.addLine(to: p1); return }
    let phi = phiDeg * .pi / 180, cp = cos(phi), sp = sin(phi)
    let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
    let x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy
    let lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
    if lam > 1 { rx *= sqrt(lam); ry *= sqrt(lam) }
    let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
    let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
    var co = sqrt(max(0, num / den)); if large == sweep { co = -co }
    let cx1 = co * rx * y1 / ry, cy1 = -co * ry * x1 / rx
    let cx = cp * cx1 - sp * cy1 + (p0.x + p1.x) / 2
    let cy = sp * cx1 + cp * cy1 + (p0.y + p1.y) / 2
    func ang(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat { atan2(ux * vy - uy * vx, ux * vx + uy * vy) }
    let t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
    var dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
    if !sweep && dt > 0 { dt -= 2 * .pi } else if sweep && dt < 0 { dt += 2 * .pi }
    let tr = CGAffineTransform(translationX: cx, y: cy).rotated(by: phi).scaledBy(x: rx, y: ry)
    p.addRelativeArc(center: .zero, radius: 1, startAngle: t1, delta: dt, transform: tr)
}

func parsePathData(_ d: String) -> CGMutablePath {
    let p = CGMutablePath()
    var sc = PathScanner(d)
    var cur = CGPoint.zero, start = CGPoint.zero, lastCtrl: CGPoint?, lastCmd: UInt8 = 0
    var cmd: UInt8 = 0
    while !sc.atEnd {
        if let c = sc.command() { cmd = c } else if cmd == 0 || cmd == 90 || cmd == 122 { break }
        let rel = cmd >= 97
        let C = rel ? cmd - 32 : cmd
        func pt() -> CGPoint? {
            guard let x = sc.number(), let y = sc.number() else { return nil }
            return rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        }
        var ok = true
        switch C {
        case 77: // M
            guard let q = pt() else { ok = false; break }
            p.move(to: q); cur = q; start = q; lastCtrl = nil
            cmd = rel ? 108 : 76 // subsequent pairs are lineto
        case 76: guard let q = pt() else { ok = false; break }; p.addLine(to: q); cur = q; lastCtrl = nil
        case 72: guard let x = sc.number() else { ok = false; break }; cur.x = rel ? cur.x + x : x; p.addLine(to: cur); lastCtrl = nil
        case 86: guard let y = sc.number() else { ok = false; break }; cur.y = rel ? cur.y + y : y; p.addLine(to: cur); lastCtrl = nil
        case 67:
            guard let c1 = pt(), let c2 = pt(), let q = pt() else { ok = false; break }
            p.addCurve(to: q, control1: c1, control2: c2); lastCtrl = c2; cur = q
        case 83:
            let c1 = (lastCmd == 67 || lastCmd == 83) && lastCtrl != nil ? CGPoint(x: 2 * cur.x - lastCtrl!.x, y: 2 * cur.y - lastCtrl!.y) : cur
            guard let c2 = pt(), let q = pt() else { ok = false; break }
            p.addCurve(to: q, control1: c1, control2: c2); lastCtrl = c2; cur = q
        case 81:
            guard let c1 = pt(), let q = pt() else { ok = false; break }
            p.addQuadCurve(to: q, control: c1); lastCtrl = c1; cur = q
        case 84:
            let c1 = (lastCmd == 81 || lastCmd == 84) && lastCtrl != nil ? CGPoint(x: 2 * cur.x - lastCtrl!.x, y: 2 * cur.y - lastCtrl!.y) : cur
            guard let q = pt() else { ok = false; break }
            p.addQuadCurve(to: q, control: c1); lastCtrl = c1; cur = q
        case 65:
            guard let rx = sc.number(), let ry = sc.number(), let rot = sc.number(),
                  let la = sc.flag(), let sw = sc.flag(), let q = pt() else { ok = false; break }
            addArc(p, from: cur, rx: rx, ry: ry, phiDeg: rot, large: la != 0, sweep: sw != 0, to: q)
            cur = q; lastCtrl = nil
        case 90:
            p.closeSubpath(); cur = start; lastCtrl = nil
        default: ok = false
        }
        if !ok { break }
        lastCmd = C
    }
    return p
}

// MARK: - SVG document walk

struct Style {
    var fill: String? = "#000"
    var stroke: String? = nil
    var strokeWidth: CGFloat = 1
    var cap: CGLineCap = .butt
    var join: CGLineJoin = .miter
    var miter: CGFloat = 4
    var evenOdd = false
    var hidden = false
}

final class SVGWalker: NSObject, XMLParserDelegate {
    var stack: [(CGAffineTransform, Style)] = [(.identity, Style())]
    var shapes: [CGPath] = []
    var warnings: Set<String> = []
    var defsDepth = 0

    func attrs(_ a: [String: String]) -> [String: String] {
        var r = a
        if let st = a["style"] {
            for decl in st.split(separator: ";") {
                let kv = decl.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                if kv.count == 2 { r[kv[0]] = kv[1] }
            }
        }
        return r
    }

    func parser(_ parser: XMLParser, didStartElement el: String, namespaceURI: String?, qualifiedName: String?, attributes raw: [String: String]) {
        let name = el.split(separator: ":").last.map(String.init) ?? el
        let a = attrs(raw)
        var (t, s) = stack.last!
        if let tr = a["transform"] { t = parseTransform(tr).concatenating(t) }
        if let v = a["fill"] { s.fill = v == "none" ? nil : v }
        if let v = a["stroke"] { s.stroke = v == "none" ? nil : v }
        if let v = a["stroke-width"], let n = numbers(Substring(v)).first { s.strokeWidth = n }
        if let v = a["stroke-linecap"] { s.cap = v == "round" ? .round : v == "square" ? .square : .butt }
        if let v = a["stroke-linejoin"] { s.join = v == "round" ? .round : v == "bevel" ? .bevel : .miter }
        if let v = a["stroke-miterlimit"], let n = Double(v) { s.miter = CGFloat(n) }
        if let v = a["fill-rule"] { s.evenOdd = v == "evenodd" }
        if a["display"] == "none" || a["visibility"] == "hidden" { s.hidden = true }
        if let v = a["fill-opacity"] ?? a["opacity"], Double(v) == 0 { s.fill = nil }
        stack.append((t, s))
        if ["defs", "clipPath", "mask", "symbol", "marker", "pattern"].contains(name) { defsDepth += 1 }
        guard defsDepth == 0, !s.hidden else { return }

        func n(_ k: String) -> CGFloat { numbers(Substring(a[k] ?? "0")).first ?? 0 }
        var geom: CGPath?
        switch name {
        case "path": geom = parsePathData(a["d"] ?? "")
        case "rect": geom = CGPath(rect: CGRect(x: n("x"), y: n("y"), width: n("width"), height: n("height")), transform: nil)
        case "circle": geom = CGPath(ellipseIn: CGRect(x: n("cx") - n("r"), y: n("cy") - n("r"), width: 2 * n("r"), height: 2 * n("r")), transform: nil)
        case "ellipse": geom = CGPath(ellipseIn: CGRect(x: n("cx") - n("rx"), y: n("cy") - n("ry"), width: 2 * n("rx"), height: 2 * n("ry")), transform: nil)
        case "line":
            let m = CGMutablePath(); m.move(to: CGPoint(x: n("x1"), y: n("y1"))); m.addLine(to: CGPoint(x: n("x2"), y: n("y2"))); geom = m
            if s.stroke == nil { s.stroke = "#000" }; s.fill = nil
        case "polyline", "polygon":
            let v = numbers(Substring(a["points"] ?? ""))
            let m = CGMutablePath()
            for k in stride(from: 0, to: v.count - 1, by: 2) {
                let q = CGPoint(x: v[k], y: v[k + 1]); k == 0 ? m.move(to: q) : m.addLine(to: q)
            }
            if name == "polygon" { m.closeSubpath() }
            geom = m
        case "text", "image", "use": warnings.insert("ignored <\(name)> — convert it to paths first")
        default: break
        }
        guard let g = geom, !g.isEmpty else { return }
        var outline: CGPath?
        if s.fill != nil {
            outline = g.normalized(using: s.evenOdd ? .evenOdd : .winding)
        }
        if s.stroke != nil, s.strokeWidth > 0 {
            let st = g.copy(strokingWithWidth: s.strokeWidth, lineCap: s.cap, lineJoin: s.join, miterLimit: s.miter)
            outline = outline.map { $0.union(st) } ?? st.normalized()
        }
        guard var o = outline else { return }
        var tt = t
        o = o.copy(using: &tt) ?? o
        shapes.append(o)
    }

    func parser(_ parser: XMLParser, didEndElement el: String, namespaceURI: String?, qualifiedName: String?) {
        let name = el.split(separator: ":").last.map(String.init) ?? el
        if ["defs", "clipPath", "mask", "symbol", "marker", "pattern"].contains(name) { defsDepth -= 1 }
        stack.removeLast()
    }
}

func loadSVG(_ path: String) -> CGPath {
    guard let data = FileManager.default.contents(atPath: path) else { die("cannot read \(path)") }
    let w = SVGWalker()
    let xp = XMLParser(data: data)
    xp.delegate = w
    guard xp.parse() else { die("XML parse failed for \(path): \(xp.parserError?.localizedDescription ?? "?")") }
    for warn in w.warnings { fputs("warning (\(path)): \(warn)\n", stderr) }
    guard !w.shapes.isEmpty else { die("no drawable shapes in \(path)") }
    // Union everything into a single non-overlapping outline (renderer uses non-zero fill).
    var all: CGPath = w.shapes[0]
    for s in w.shapes.dropFirst() { all = all.union(s) }
    // Flip Y (SVG is y-down, Cocoa is y-up), move to origin, scale to target height.
    let b = all.boundingBoxOfPath
    let k = targetHeight / max(b.height, 0.0001)
    var t = CGAffineTransform(a: k, b: 0, c: 0, d: -k, tx: -b.minX * k, ty: b.maxY * k)
    return all.copy(using: &t)!
}

// MARK: - Legacy archive classes (encoded under Preview's legacy class names)

@objc(SVGSigPayload) final class Payload: NSObject, NSSecureCoding {
    static var supportsSecureCoding: Bool { true }
    let path: NSBezierPath; let baseline: Double; let date: Date
    init(path: NSBezierPath, baseline: Double, date: Date) { self.path = path; self.baseline = baseline; self.date = date }
    required init?(coder: NSCoder) { fatalError() }
    func encode(with c: NSCoder) {
        c.encode(path, forKey: "path")
        c.encode(baseline, forKey: "baselineHeight")
        c.encode(date, forKey: "creationDate")
        c.encode(date, forKey: "lastUsedDate")
    }
}

@objc(SVGSigItem) final class Item: NSObject, NSSecureCoding {
    static var supportsSecureCoding: Bool { true }
    let data: Data
    init(data: Data) { self.data = data }
    required init?(coder: NSCoder) { fatalError() }
    func encode(with c: NSCoder) { c.encode(data as NSData, forKey: "data") }
}

func archive(_ obj: NSObject, className: String) -> Data {
    let a = NSKeyedArchiver(requiringSecureCoding: true)
    a.setClassName(className, for: type(of: obj))
    a.encode(obj, forKey: NSKeyedArchiveRootObjectKey)
    a.finishEncoding()
    return a.encodedData
}

func sha256(_ d: Data) -> Data {
    var h = [UInt8](repeating: 0, count: 32)
    d.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG(d.count), &h) }
    return Data(h)
}

func aes128Encrypt(_ plain: Data, key: [UInt8]) -> Data {
    var out = [UInt8](repeating: 0, count: plain.count + kCCBlockSizeAES128)
    var moved = 0
    let st = plain.withUnsafeBytes { p in
        CCCrypt(CCOperation(kCCEncrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                key, 16, nil, p.baseAddress, plain.count, &out, out.count, &moved)
    }
    guard st == kCCSuccess else { die("CCCrypt failed \(st)") }
    return Data(out[0..<moved])
}

// MARK: - Main

var key = [UInt8](repeating: 0, count: 16)
if let kh = keyHex {
    let s = Array(kh.uppercased().utf8)
    guard s.count == 32 else { die("--key must be 32 hex chars") }
    func hv(_ c: UInt8) -> UInt8 { c <= 57 ? c - 48 : c - 55 }
    for i in 0..<16 { key[i] = hv(s[2 * i]) << 4 | hv(s[2 * i + 1]) }
} else {
    _ = SecRandomCopyBytes(kSecRandomDefault, 16, &key)
}
let keyString = key.map { String(format: "%02X", $0) }.joined()

var items: [Data] = []
for (idx, f) in inputs.enumerated() {
    let cg = loadSVG(f)
    let bp = NSBezierPath(cgPath: cg)
    let b = cg.boundingBoxOfPath
    let payload = archive(Payload(path: bp, baseline: Double(b.height * baselineFrac), date: Date().addingTimeInterval(Double(idx))),
                          className: "PVSignaturePayload")
    let enc = aes128Encrypt(sha256(payload) + payload, key: key)
    items.append(archive(Item(data: enc), className: "PVSignature"))
    print("✓ \(f): \(Int(b.width))×\(Int(b.height)) pt, \(bp.elementCount) path elements")

    if let dir = pngDir {
        let pad: CGFloat = 10, scale: CGFloat = 3
        let W = Int((b.width + 2 * pad) * scale), H = Int((b.height + 2 * pad) * scale)
        let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(.white); ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
        ctx.scaleBy(x: scale, y: scale); ctx.translateBy(x: pad, y: pad)
        ctx.setFillColor(.black); ctx.addPath(cg); ctx.fillPath()
        let url = URL(fileURLWithPath: dir).appendingPathComponent("\(idx)-" + URL(fileURLWithPath: f).deletingPathExtension().lastPathComponent + ".png")
        let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
        try! rep.representation(using: .png, properties: [:])!.write(to: url)
    }
}

let plist = try! PropertyListSerialization.data(fromPropertyList: ["items-1": items], format: .binary, options: 0)
try! plist.write(to: URL(fileURLWithPath: outPath))
print("wrote \(outPath) (\(items.count) signature(s))")
print("KEY=\(keyString)")
