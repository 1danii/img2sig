export type Point = readonly [x: number, y: number];

export type Segment =
  | { type: "move"; to: Point }
  | { type: "line"; to: Point }
  | { type: "curve"; c1: Point; c2: Point; to: Point }
  | { type: "close"; to: Point };

const TOKEN = /([MmLlHhVvCcSsQqTtZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;

/**
 * Parses SVG path data into absolute move/line/cubic/close segments.
 * Quadratic curves become cubics. Arcs are not supported (potrace never emits them).
 */
export function parsePathData(d: string): Segment[] {
  const tokens = [...d.matchAll(TOKEN)].map((m) => m[1] ?? Number(m[2]));
  const out: Segment[] = [];
  let i = 0;
  let cmd = "";
  let cur: Point = [0, 0];
  let start: Point = [0, 0];
  let lastCubic: Point | null = null;
  let lastQuad: Point | null = null;

  const num = () => {
    const t = tokens[i++];
    if (typeof t !== "number") throw new Error(`Bad path data near token ${i}`);
    return t;
  };
  const pt = (rel: boolean): Point => {
    const x = num();
    const y = num();
    return rel ? [cur[0] + x, cur[1] + y] : [x, y];
  };
  const reflect = (p: Point | null): Point => (p ? [2 * cur[0] - p[0], 2 * cur[1] - p[1]] : cur);

  while (i < tokens.length) {
    const t = tokens[i];
    if (typeof t === "string") {
      cmd = t;
      i++;
    } else if (!cmd || cmd === "Z" || cmd === "z") {
      throw new Error("Path data: number without a command");
    }
    const rel = cmd === cmd.toLowerCase();
    let cubic: Point | null = null;
    let quad: Point | null = null;

    switch (cmd.toUpperCase()) {
      case "M": {
        cur = start = pt(rel);
        out.push({ type: "move", to: cur });
        cmd = rel ? "l" : "L"; // further pairs are implicit lineto
        break;
      }
      case "L":
        cur = pt(rel);
        out.push({ type: "line", to: cur });
        break;
      case "H":
        cur = [rel ? cur[0] + num() : num(), cur[1]];
        out.push({ type: "line", to: cur });
        break;
      case "V":
        cur = [cur[0], rel ? cur[1] + num() : num()];
        out.push({ type: "line", to: cur });
        break;
      case "C":
      case "S": {
        const c1 = cmd.toUpperCase() === "C" ? pt(rel) : reflect(lastCubic);
        const c2 = pt(rel);
        const to = pt(rel);
        out.push({ type: "curve", c1, c2, to });
        cubic = c2;
        cur = to;
        break;
      }
      case "Q":
      case "T": {
        const q: Point = cmd.toUpperCase() === "Q" ? pt(rel) : reflect(lastQuad);
        const to = pt(rel);
        const from = cur;
        out.push({
          type: "curve",
          c1: [from[0] + (2 / 3) * (q[0] - from[0]), from[1] + (2 / 3) * (q[1] - from[1])],
          c2: [to[0] + (2 / 3) * (q[0] - to[0]), to[1] + (2 / 3) * (q[1] - to[1])],
          to,
        });
        quad = q;
        cur = to;
        break;
      }
      case "Z":
        out.push({ type: "close", to: start });
        cur = start;
        break;
      default:
        throw new Error(`Unsupported path command "${cmd}"`);
    }
    lastCubic = cubic;
    lastQuad = quad;
  }
  return out;
}

export function boundsOf(segments: Segment[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of segments) {
    for (const [x, y] of s.type === "curve" ? [s.c1, s.c2, s.to] : [s.to]) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Maps every point of every segment through `f`. */
export function mapSegments(segments: Segment[], f: (p: Point) => Point): Segment[] {
  return segments.map((s) =>
    s.type === "curve" ? { ...s, c1: f(s.c1), c2: f(s.c2), to: f(s.to) } : { ...s, to: f(s.to) }
  );
}

export function toPathData(segments: Segment[]): string {
  const n = (v: number) => Math.round(v * 100) / 100;
  return segments
    .map((s) => {
      switch (s.type) {
        case "move":
          return `M${n(s.to[0])} ${n(s.to[1])}`;
        case "line":
          return `L${n(s.to[0])} ${n(s.to[1])}`;
        case "curve":
          return `C${n(s.c1[0])} ${n(s.c1[1])} ${n(s.c2[0])} ${n(s.c2[1])} ${n(s.to[0])} ${n(s.to[1])}`;
        case "close":
          return "Z";
      }
    })
    .join("");
}

/** Splits segments into contours, each starting with a move. */
function contoursOf(segments: Segment[]): Segment[][] {
  const out: Segment[][] = [];
  for (const s of segments) {
    if (s.type === "move" || out.length === 0) out.push([]);
    out[out.length - 1].push(s);
  }
  return out;
}

/** Polyline approximation of a contour (curves sampled at 8 points). */
function flatten(contour: Segment[]): Point[] {
  const pts: Point[] = [];
  let cur: Point = [0, 0];
  for (const s of contour) {
    if (s.type === "curve") {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const u = 1 - t;
        const a = u * u * u;
        const b = 3 * u * u * t;
        const c = 3 * u * t * t;
        const d = t * t * t;
        pts.push([
          a * cur[0] + b * s.c1[0] + c * s.c2[0] + d * s.to[0],
          a * cur[1] + b * s.c1[1] + c * s.c2[1] + d * s.to[1],
        ]);
      }
    } else if (s.type !== "close") {
      pts.push(s.to);
    }
    cur = s.to;
  }
  return pts;
}

function signedArea(poly: Point[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

function contains(poly: Point[], [x, y]: Point): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Reverses a closed contour's direction. */
function reverseContour(contour: Segment[]): Segment[] {
  const start = contour[0].to;
  // Edges as [from, segment]; an unclosed gap back to the start becomes an explicit line.
  const edges: [Point, Segment][] = [];
  let cur = start;
  for (const s of contour.slice(1)) {
    if (s.type === "close") break;
    edges.push([cur, s]);
    cur = s.to;
  }
  if (cur[0] !== start[0] || cur[1] !== start[1]) edges.push([cur, { type: "line", to: start }]);
  const out: Segment[] = [{ type: "move", to: start }];
  for (const [from, s] of edges.reverse()) {
    out.push(
      s.type === "curve" ? { type: "curve", c1: s.c2, c2: s.c1, to: from } : { type: "line", to: from }
    );
  }
  out.push({ type: "close", to: start });
  return out;
}

/**
 * Orients non-crossing closed contours so the non-zero fill rule gives the even-odd result:
 * outlines one way, holes the other, islands inside holes the first way again.
 */
export function fixWinding(segments: Segment[]): Segment[] {
  const contours = contoursOf(segments);
  const polys = contours.map(flatten);
  return contours.flatMap((contour, i) => {
    const poly = polys[i];
    if (poly.length < 3) return contour;
    // Probe the midpoint of the longest edge: contours may touch at vertices but never cross.
    let best = 0;
    let probe: Point = poly[0];
    for (let k = 0; k < poly.length; k++) {
      const [ax, ay] = poly[k];
      const [bx, by] = poly[(k + 1) % poly.length];
      const len = Math.hypot(bx - ax, by - ay);
      if (len > best) {
        best = len;
        probe = [(ax + bx) / 2, (ay + by) / 2];
      }
    }
    let depth = 0;
    for (let j = 0; j < polys.length; j++)
      if (j !== i && polys[j].length >= 3 && contains(polys[j], probe)) depth++;
    const wantPositive = depth % 2 === 0;
    return signedArea(poly) > 0 === wantPositive ? contour : reverseContour(contour);
  });
}
