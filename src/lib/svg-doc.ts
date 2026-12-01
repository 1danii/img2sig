/** Parses SVG text and returns its root `<svg>` element. */
export function parseSvg(text: string): SVGSVGElement {
  const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  if (root.nodeName !== "svg") throw new Error("Not an SVG file.");
  return root as unknown as SVGSVGElement;
}

/**
 * Gives the root explicit pixel dimensions with the longest side `size`, keeping the aspect
 * ratio of its viewBox (or width/height), so every browser lays it out at a known size.
 */
export function sizeSvg(root: Element, size: number): { width: number; height: number } {
  const vb = root
    .getAttribute("viewBox")
    ?.split(/[\s,]+/)
    .map(Number);
  let w = vb?.[2] ?? Number.parseFloat(root.getAttribute("width") ?? "");
  let h = vb?.[3] ?? Number.parseFloat(root.getAttribute("height") ?? "");
  if (!(w > 0 && h > 0)) {
    w = 300;
    h = 150;
  }
  if (!vb) root.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const k = size / Math.max(w, h);
  const width = Math.round(w * k);
  const height = Math.round(h * k);
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  return { width, height };
}
