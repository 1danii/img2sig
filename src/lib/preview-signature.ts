/**
 * Builds a legacy Preview signature store that AnnotationKit migrates into the
 * iCloud Keychain (see cli/README.md for the reverse-engineered format).
 *
 * plist  { "items-1": [ archive(PVSignature { data: AES128(SHA256(p) ‖ p) }) ] }
 * p    = archive(PVSignaturePayload { path: NSBezierPath, baselineHeight, creationDate, lastUsedDate })
 *
 * Everything is a binary property list, so the command carries the bytes in a single base64 layer.
 */
import { keyedArchive, real, uid, bplist } from "./bplist";
import { boundsOf, mapSegments, type Segment } from "./path-data";

const PLIST_PATH =
  "~/Library/Containers/com.apple.Preview/Data/Library/Preferences/com.apple.Preview.signatures.plist";
const FLAG_DOMAIN =
  "~/Library/Group\\ Containers/com.apple.PreviewLegacySignaturesConversion/Library/Preferences/com.apple.PreviewLegacySignaturesConversion";

/** Seconds between 1970 and 2001-01-01 (NSDate reference date). */
const NSDATE_EPOCH = 978307200;

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/**
 * NSBezierPath's keyed encoding: "NSSegments" is a run of 9-byte records,
 * 1 byte element type (0 move, 1 line, 2 curve point, 3 close) + x, y as big-endian float32.
 * A curve takes three records (c1, c2, end), each typed 2. Close carries the subpath start.
 */
export function encodeNSSegments(segments: Segment[]): Uint8Array {
  const records = segments.reduce((n, s) => n + (s.type === "curve" ? 3 : 1), 0);
  const buf = new Uint8Array(records * 9);
  const view = new DataView(buf.buffer);
  let o = 0;
  const put = (type: number, [x, y]: readonly [number, number]) => {
    view.setUint8(o, type);
    view.setFloat32(o + 1, x, false);
    view.setFloat32(o + 5, y, false);
    o += 9;
  };
  for (const s of segments) {
    if (s.type === "curve") {
      put(2, s.c1);
      put(2, s.c2);
      put(2, s.to);
    } else {
      put({ move: 0, line: 1, close: 3 }[s.type], s.to);
    }
  }
  return buf;
}

function payloadArchive(segments: Segment[], baselineHeight: number, date: Date) {
  return keyedArchive([
    // 1: PVSignaturePayload
    {
      $class: uid(6),
      baselineHeight: real(baselineHeight),
      creationDate: uid(4),
      lastUsedDate: uid(4),
      path: uid(2),
    },
    // 2: NSBezierPath
    { $class: uid(3), NSSegments: encodeNSSegments(segments) },
    { $classes: ["NSBezierPath", "NSObject"], $classname: "NSBezierPath" },
    // 4: NSDate
    { $class: uid(5), "NS.time": real(date.getTime() / 1000 - NSDATE_EPOCH) },
    { $classes: ["NSDate", "NSObject"], $classname: "NSDate" },
    { $classname: "PVSignaturePayload" },
  ]);
}

function signatureArchive(encrypted: Uint8Array) {
  return keyedArchive([
    { $class: uid(3), data: uid(2) },
    encrypted,
    { $classname: "PVSignature" },
  ]);
}

async function encrypt(plain: Uint8Array<ArrayBuffer>, key: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", plain));
  const data = new Uint8Array(digest.length + plain.length);
  data.set(digest);
  data.set(plain, digest.length);
  const k = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["encrypt"]);
  // WebCrypto AES-CBC always applies PKCS#7 padding, matching kCCOptionPKCS7Padding.
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: new Uint8Array(16) }, k, data));
}

export type SignatureInput = {
  /** Outline in any y-down coordinate space (SVG / image pixels). Filled with the non-zero rule. */
  segments: Segment[];
};

export type BuildOptions = {
  /** Output height in points. */
  height?: number;
  /** Baseline as a fraction of the height, from the bottom. */
  baseline?: number;
  /** 16-byte AES key; random when omitted. */
  key?: Uint8Array<ArrayBuffer>;
};

/** Normalizes to the origin, scales to `height` and flips into Cocoa's y-up space. */
export function normalize(segments: Segment[], height: number): Segment[] {
  const b = boundsOf(segments);
  const k = height / Math.max(b.height, 1e-6);
  return mapSegments(segments, ([x, y]) => [(x - b.minX) * k, (b.maxY - y) * k]);
}

export async function buildSignatureStore(signatures: SignatureInput[], options: BuildOptions = {}) {
  const height = options.height ?? 100;
  const baseline = options.baseline ?? 0.25;
  const key = options.key ?? crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();

  const items: Uint8Array[] = [];
  for (const [i, sig] of signatures.entries()) {
    const segs = normalize(sig.segments, height);
    const payload = payloadArchive(segs, boundsOf(segs).height * baseline, new Date(now + i * 1000));
    items.push(signatureArchive(await encrypt(payload, key)));
  }
  const plist = bplist({ "items-1": items });

  const keyHex = [...key].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("");
  return { plist, keyHex };
}

/** One Terminal command that installs the store and lets Preview migrate it on next launch. */
export function installCommand(plist: Uint8Array, keyHex: string): string {
  const b64 = base64(plist);
  return [
    "(",
    "set -e",
    `store=${PLIST_PATH}`,
    'if ! staged=$(mktemp "${store%/*}/.img2sig.XXXXXX" 2>/dev/null); then',
    `  open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"`,
    `  printf '%s\\n' 'Turn on Full Disk Access for Terminal, reopen Terminal and paste the command again.' >&2`,
    "  exit 1",
    "fi",
    `trap 'rm -f -- "$staged"' EXIT`,
    `printf '%s' '${b64}' | base64 -D > "$staged"`,
    `osascript -e 'quit app "Preview"'`,
    `security add-generic-password -U -s 'Preview Signature Privacy' -a Preview -l 'Preview Signature Privacy' -w ${keyHex} -T /System/Applications/Preview.app -T /usr/bin/security`,
    'mv -f -- "$staged" "$store"',
    `defaults write ${FLAG_DOMAIN} AKSignatureMigrationCompleted -bool false`,
    "open -a Preview",
    ")",
  ].join("\n");
}
