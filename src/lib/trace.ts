import { init, potrace } from "esm-potrace-wasm";

import { mapSegments, parsePathData, type Segment } from "./path-data";
import { parseSvg, sizeSvg } from "./svg-doc";

/** Longest side of the raster that gets traced, in pixels. */
const RASTER_SIZE = 1200;
const PADDING = 12;

type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** Grayscale image: one luminance value (0 = black, 255 = white) per pixel. */
export type Gray = { lum: Float32Array; width: number; height: number };

export type TraceSettings = {
  /** Luminance below which a pixel counts as ink (0–255). */
  cutoff: number;
  /** Divide out uneven lighting and paper shading before thresholding (for photos). */
  flattenLighting: boolean;
  /** Drop ink blobs smaller than this many pixels. */
  specks: number;
  /**
   * Corner smoothing, potrace `alphamax` (0 = sharp corners, 1.33 = very round). Fixed at 1: on a
   * photographed signature 0 gives ~4× the segments and a ~30% longer command, while above 1 the
   * output stops shrinking and corners just get rounder.
   */
  smoothness: number;
};

export const DEFAULT_SETTINGS = { specks: 4, smoothness: 1 } satisfies Partial<TraceSettings>;

let ready: Promise<void> | undefined;

/** Traces dark pixels into filled outlines (y-down pixel coordinates); empty when nothing is dark enough. */
export async function traceBitmap(
  pixels: Pixels,
  options: Pick<TraceSettings, "specks" | "smoothness"> = DEFAULT_SETTINGS
): Promise<Segment[]> {
  ready ??= init();
  await ready;
  const paths = await potrace(pixels as ImageData, {
    turdsize: options.specks,
    turnpolicy: 4,
    alphamax: options.smoothness,
    opticurve: 1,
    opttolerance: 0.4,
    pathonly: true,
    extractcolors: false,
  });
  // potrace emits its SVG-backend coordinates: 10 units per pixel, y pointing up.
  const segments = mapSegments(
    paths.flatMap((d) => parsePathData(d)),
    ([x, y]) => [x / 10, pixels.height - y / 10]
  );
  return segments;
}

/** Composites onto white and converts to luminance. */
export function toGray(pixels: Pixels): Gray {
  const d = pixels.data;
  const lum = new Float32Array(pixels.width * pixels.height);
  for (let i = 0; i < lum.length; i++) {
    const a = d[i * 4 + 3] / 255;
    lum[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) * a + 255 * (1 - a);
  }
  return { lum, width: pixels.width, height: pixels.height };
}

/**
 * Evens out lighting: estimates the paper brightness around each pixel with a large box blur
 * and divides it out, so shadows and gradients in a photo end up white like the rest of the paper.
 */
export function flattenLighting(gray: Gray): Gray {
  const { lum, width: w, height: h } = gray;
  const r = Math.max(8, Math.round(Math.max(w, h) / 24));
  // Summed-area table for O(1) box sums.
  const sat = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += lum[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(lum.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
      const background = sum / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = Math.min(255, (lum[y * w + x] / Math.max(background, 1)) * 255);
    }
  }
  return { lum: out, width: w, height: h };
}

/** Otsu's method: the cutoff that best separates ink from paper. */
export function autoCutoff(gray: Gray): number {
  const hist = new Float64Array(256);
  for (const v of gray.lum) hist[Math.round(v)]++;
  const total = gray.lum.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let best = 128;
  let bestVar = -1;
  let wB = 0;
  let sumB = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const diff = sumB / wB - (sumAll - sumB) / wF;
    const between = wB * wF * diff * diff;
    if (between > bestVar) {
      bestVar = between;
      best = t + 1;
    }
  }
  return best;
}

/** Thresholds to pure black/white, so the tracer sees one color. */
export function binarize(gray: Gray, cutoff: number): Pixels {
  const data = new Uint8ClampedArray(gray.lum.length * 4);
  for (let i = 0; i < gray.lum.length; i++) {
    const v = gray.lum[i] < cutoff ? 0 : 255;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  return { data, width: gray.width, height: gray.height };
}

/** Rasterizes the SVG at `RASTER_SIZE` on its longest side. */
function sizedSvgText(text: string): { svg: string; width: number; height: number } {
  const root = parseSvg(text);
  const { width, height } = sizeSvg(root, RASTER_SIZE);
  return { svg: new XMLSerializer().serializeToString(root), width, height };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The browser could not render this file."));
    img.src = src;
  });
}

/** Rasterizes an SVG (or PNG/JPEG) file onto a white canvas. */
export async function rasterize(file: File): Promise<Pixels> {
  let url: string;
  let width: number;
  let height: number;
  let img: HTMLImageElement;

  if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
    const sized = sizedSvgText(await file.text());
    url = URL.createObjectURL(new Blob([sized.svg], { type: "image/svg+xml" }));
    img = await loadImage(url).finally(() => URL.revokeObjectURL(url));
    ({ width, height } = sized);
  } else {
    url = URL.createObjectURL(file);
    img = await loadImage(url).finally(() => URL.revokeObjectURL(url));
    const k = Math.min(1, RASTER_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    width = Math.round(img.naturalWidth * k);
    height = Math.round(img.naturalHeight * k);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width + 2 * PADDING;
  canvas.height = height + 2 * PADDING;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is not supported.");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, PADDING, PADDING, width, height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
