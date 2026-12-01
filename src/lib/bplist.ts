/**
 * Minimal binary property list (bplist00) writer: just enough for NSKeyedArchiver
 * archives and a top-level dictionary.
 *
 * Plain numbers are written as integers; wrap doubles with `real()` and archive
 * object references with `uid()`.
 */

export type PlistValue =
  | string
  | number
  | boolean
  | Uint8Array
  | Real
  | Uid
  | PlistValue[]
  | { [key: string]: PlistValue };

export class Real {
  constructor(readonly value: number) {}
}
export class Uid {
  constructor(readonly value: number) {}
}
export const real = (n: number) => new Real(Number.isFinite(n) ? n : 0);
export const uid = (n: number) => new Uid(n);

const isDict = (v: PlistValue): v is { [key: string]: PlistValue } =>
  typeof v === "object" && !(v instanceof Uint8Array) && !(v instanceof Real) && !(v instanceof Uid) && !Array.isArray(v);

function intBytes(n: number, size: number): number[] {
  const out: number[] = [];
  for (let i = size - 1; i >= 0; i--) out.push(Math.floor(n / 2 ** (8 * i)) & 0xff);
  return out;
}

const byteWidth = (n: number) => (n < 0x100 ? 1 : n < 0x10000 ? 2 : 4);

export function bplist(root: PlistValue): Uint8Array<ArrayBuffer> {
  // 1. Flatten into an object table (index 0 = root). Keys are objects too.
  const table: PlistValue[] = [];
  const children: number[][] = [];
  const add = (v: PlistValue): number => {
    const index = table.length;
    table.push(v);
    children.push([]);
    if (Array.isArray(v)) {
      children[index] = v.map(add);
    } else if (isDict(v)) {
      const keys = Object.keys(v);
      children[index] = [...keys.map((k) => add(k)), ...keys.map((k) => add(v[k]))];
    }
    return index;
  };
  add(root);

  const refSize = byteWidth(table.length);
  const out: number[] = [...new TextEncoder().encode("bplist00")];
  const offsets: number[] = [];

  const marker = (type: number, count: number) => {
    if (count < 15) {
      out.push(type | count);
    } else {
      out.push(type | 0xf);
      const w = byteWidth(count);
      out.push(0x10 | Math.log2(w), ...intBytes(count, w));
    }
  };

  // 2. Serialize every object.
  for (const [i, v] of table.entries()) {
    offsets.push(out.length);
    if (typeof v === "boolean") {
      out.push(v ? 0x09 : 0x08);
    } else if (typeof v === "number") {
      if (!Number.isInteger(v) || v < 0) throw new Error("bplist: only non-negative integers; use real()");
      const w = v < 0x100 ? 1 : v < 0x10000 ? 2 : v < 0x100000000 ? 4 : 8;
      out.push(0x10 | Math.log2(w), ...intBytes(v, w));
    } else if (v instanceof Real) {
      const b = new DataView(new ArrayBuffer(8));
      b.setFloat64(0, v.value, false);
      out.push(0x23, ...new Uint8Array(b.buffer));
    } else if (v instanceof Uid) {
      const w = byteWidth(v.value);
      out.push(0x80 | (w - 1), ...intBytes(v.value, w));
    } else if (v instanceof Uint8Array) {
      marker(0x40, v.length);
      for (const b of v) out.push(b);
    } else if (typeof v === "string") {
      if (/^[\x00-\x7f]*$/.test(v)) {
        marker(0x50, v.length);
        for (let k = 0; k < v.length; k++) out.push(v.charCodeAt(k));
      } else {
        marker(0x60, v.length);
        for (let k = 0; k < v.length; k++) out.push(...intBytes(v.charCodeAt(k), 2));
      }
    } else {
      const refs = children[i];
      marker(Array.isArray(v) ? 0xa0 : 0xd0, Array.isArray(v) ? refs.length : refs.length / 2);
      for (const r of refs) out.push(...intBytes(r, refSize));
    }
  }

  // 3. Offset table + trailer.
  const tableOffset = out.length;
  const offsetSize = byteWidth(tableOffset);
  for (const o of offsets) out.push(...intBytes(o, offsetSize));
  out.push(0, 0, 0, 0, 0, 0, offsetSize, refSize);
  out.push(...intBytes(table.length, 8), ...intBytes(0, 8), ...intBytes(tableOffset, 8));
  return new Uint8Array(out);
}

/** An NSKeyedArchiver archive whose root object is `$objects[1]`. */
export function keyedArchive(objects: PlistValue[]): Uint8Array<ArrayBuffer> {
  return bplist({
    $archiver: "NSKeyedArchiver",
    $objects: ["$null", ...objects],
    $top: { root: uid(1) },
    $version: 100000,
  });
}
