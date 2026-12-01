import PathKitInit, { type PathKit, type SkPath } from "pathkit-wasm/bin/pathkit.js";
import wasmUrl from "pathkit-wasm/bin/pathkit.wasm?url";

import { fixWinding, parsePathData, type Segment } from "./path-data";
import { parseSvg, sizeSvg } from "./svg-doc";

/**
 * Converts SVG shapes straight into one filled outline with Skia's PathKit (WASM):
 * strokes become outlines, everything is unioned, and contours are oriented for non-zero fill,
 * which is what Preview renders. Returns null when the SVG uses something this can't
 * reproduce exactly (text, images, gradients, masks, dashes…), so the caller can trace it instead.
 */

/** Pixel size of the layout the shapes are measured in; also the stroking precision. */
const LAYOUT_SIZE = 1000;

/** Elements whose effect can't be expressed as unioned outlines. */
const UNSUPPORTED =
  "text, image, use, foreignObject, mask, clipPath, pattern, filter, marker, switch, symbol";
const SHAPES = "path, rect, circle, ellipse, line, polyline, polygon";

let pathKit: Promise<PathKit> | undefined;

type Paint = "none" | "light" | "dark";

function paintOf(value: string, opacity: string): Paint | null {
  if (value === "none" || Number.parseFloat(opacity) === 0) return "none";
  const m = value.match(/^rgba?\(([^)]+)\)$/);
  if (!m) return null; // url(#gradient), context-fill…
  const [r, g, b, a = 1] = m[1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number.parseFloat);
  if (a === 0) return "none";
  return Math.min(r, g, b) > 230 ? "light" : "dark";
}

function geometry(el: SVGElement): string {
  const n = (v: SVGAnimatedLength) => v.baseVal.value;
  if (el instanceof SVGPathElement) return el.getAttribute("d") ?? "";
  if (el instanceof SVGRectElement) {
    const [x, y, w, h] = [n(el.x), n(el.y), n(el.width), n(el.height)];
    if (!(w > 0 && h > 0)) return "";
    let rx = el.hasAttribute("rx") ? n(el.rx) : -1;
    let ry = el.hasAttribute("ry") ? n(el.ry) : -1;
    if (rx < 0) rx = ry;
    if (ry < 0) ry = rx;
    rx = Math.min(Math.max(rx, 0), w / 2);
    ry = Math.min(Math.max(ry, 0), h / 2);
    if (rx === 0 || ry === 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
    return (
      `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}` +
      `A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}` +
      `V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`
    );
  }
  if (el instanceof SVGCircleElement || el instanceof SVGEllipseElement) {
    const cx = n(el.cx);
    const cy = n(el.cy);
    const rx = el instanceof SVGCircleElement ? n(el.r) : n(el.rx);
    const ry = el instanceof SVGCircleElement ? n(el.r) : n(el.ry);
    if (!(rx > 0 && ry > 0)) return "";
    return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
  }
  if (el instanceof SVGLineElement) return `M${n(el.x1)} ${n(el.y1)}L${n(el.x2)} ${n(el.y2)}`;
  if (el instanceof SVGPolylineElement || el instanceof SVGPolygonElement) {
    const pts = [...el.points].map((p) => `${p.x} ${p.y}`);
    if (pts.length === 0) return "";
    return `M${pts.join("L")}${el instanceof SVGPolygonElement ? "Z" : ""}`;
  }
  return "";
}

function isHidden(el: Element, root: Element): boolean {
  if (el.closest("defs")) return true;
  for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) {
    if (getComputedStyle(e).display === "none") return true;
  }
  return getComputedStyle(el).visibility !== "visible";
}

/** Strips anything that could run code or load resources once the SVG is in the page. */
function sanitize(root: Element) {
  for (const el of root.querySelectorAll("script")) el.remove();
  for (const el of [root, ...root.querySelectorAll("*")]) {
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name) || /href$/i.test(attr.name)) el.removeAttribute(attr.name);
    }
  }
  for (const style of root.querySelectorAll("style")) {
    style.textContent = (style.textContent ?? "").replace(/@import[^;]*;?|url\([^)]*\)/gi, "");
  }
}

/** Builds the unioned outline of every visible shape, or null if the SVG needs tracing. */
function outline(PK: PathKit, root: SVGSVGElement): string | null {
  const acc = PK.NewPath();
  const temp: SkPath[] = [];
  const add = (p: SkPath | null) => {
    if (!p) return;
    temp.push(p);
    acc.op(p, PK.PathOp.UNION);
  };
  try {
    return unionShapes(PK, root, add);
  } finally {
    for (const p of new Set([acc, ...temp])) p.delete();
  }

  function unionShapes(PK: PathKit, root: SVGSVGElement, add: (p: SkPath | null) => void): string | null {
    let sawDark = false;
    for (const el of root.querySelectorAll<SVGGeometryElement>(SHAPES)) {
      if (isHidden(el, root)) continue;
      const cs = getComputedStyle(el);
      const fill = paintOf(cs.fill, cs.fillOpacity);
      const stroke = paintOf(cs.stroke, cs.strokeOpacity);
      if (fill === null || stroke === null) return null;
      // A light shape drawn over ink is a knockout, which a union can't express.
      if ((fill === "light" || stroke === "light") && sawDark) return null;
      if (fill !== "dark" && stroke !== "dark") continue;
      sawDark = true;

      const ctm = el.getCTM();
      const base = PK.FromSVGString(geometry(el));
      if (!ctm || !base) continue;
      temp.push(base);
      // Work at layout scale so stroking and curve flattening are precise, whatever the viewBox.
      const s = Math.sqrt(Math.abs(ctm.a * ctm.d - ctm.b * ctm.c)) || 1;
      base.transform(s, 0, 0, 0, s, 0, 0, 0, 1);
      const toLayout = [ctm.a / s, ctm.c / s, ctm.e, ctm.b / s, ctm.d / s, ctm.f, 0, 0, 1];

      if (fill === "dark") {
        const p = base.copy();
        p.setFillType(cs.fillRule === "evenodd" ? PK.FillType.EVENODD : PK.FillType.WINDING);
        add(p.transform(...toLayout));
      }
      if (stroke === "dark") {
        const width = Number.parseFloat(cs.strokeWidth);
        if (!cs.strokeWidth.endsWith("px") || cs.strokeDasharray !== "none") return null;
        if (width > 0) {
          const p = base.copy();
          temp.push(p);
          const stroked = p.stroke({
            width: width * s,
            miter_limit: Number.parseFloat(cs.strokeMiterlimit) || 4,
            join:
              { round: PK.StrokeJoin.ROUND, bevel: PK.StrokeJoin.BEVEL }[cs.strokeLinejoin] ??
              PK.StrokeJoin.MITER,
            cap:
              { round: PK.StrokeCap.ROUND, square: PK.StrokeCap.SQUARE }[cs.strokeLinecap] ??
              PK.StrokeCap.BUTT,
          });
          add(stroked?.transform(...toLayout) ?? null);
        }
      }
    }
    return acc.toSVGString();
  }
}

/** Returns the SVG as filled outline segments (y-down), or null if it has to be traced. */
export async function svgToSegments(text: string): Promise<Segment[] | null> {
  pathKit ??= PathKitInit({ locateFile: () => wasmUrl });
  const PK = await pathKit;

  const root = parseSvg(text);
  if (root.querySelector(UNSUPPORTED)) return null;
  sanitize(root);
  sizeSvg(root, LAYOUT_SIZE);

  // Computed styles (CSS classes, inheritance, currentColor) and transforms need a live layout.
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:-20000px;top:0;opacity:0;pointer-events:none;";
  const live = document.importNode(root, true);
  host.append(live);
  document.body.append(host);
  let d: string | null;
  try {
    d = outline(PK, live);
  } finally {
    host.remove();
  }
  if (!d) return null;
  const segments = fixWinding(parsePathData(d));
  return segments.length > 0 ? segments : null;
}
