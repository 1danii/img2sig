import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  Button,
  DropZone,
  type DropZoneProps,
  FileTrigger,
  isFileDropItem,
  Label,
  Slider,
  SliderOutput,
  SliderThumb,
  SliderTrack,
  Text,
} from "react-aria-components";

import type { Segment } from "../lib/path-data";
import type { Gray, TraceSettings } from "../lib/trace";

/** `command` is null when nothing was traced (e.g. the threshold is too low); the preview is then empty. */
type Result = { pathData: string; viewBox: string; command: string | null };

/**
 * An upload ready to convert. SVGs become outlines directly; PNG/JPG (and SVGs using features
 * the vector path can't reproduce) stay rasterized so settings changes can re-trace them.
 */
type Source =
  | { kind: "vector"; name: string; segments: Segment[] }
  | {
      kind: "raster";
      name: string;
      raw: Gray;
      flat: Gray;
      /** Otsu cutoffs for `raw` and `flat`. */
      autoRaw: number;
      autoFlat: number;
    };

const ACCEPTED_TYPES = ["image/svg+xml", "image/png", "image/jpeg"];

// Everything below is loaded on demand when a file is picked: PathKit (SVG) and potrace (PNG/JPG)
// are browser-only WASM modules and the heaviest part of the page.
const loadTrace = () => import("../lib/trace");

async function loadSource(file: File): Promise<{ source: Source; settings: TraceSettings | null }> {
  const isSvg = file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
  if (isSvg) {
    const { svgToSegments } = await import("../lib/vector");
    const segments = await svgToSegments(await file.text());
    if (segments) return { source: { kind: "vector", name: file.name, segments }, settings: null };
  }

  const { rasterize, toGray, flattenLighting, autoCutoff, DEFAULT_SETTINGS } = await loadTrace();
  const raw = toGray(await rasterize(file));
  const flat = flattenLighting(raw);
  const autoRaw = autoCutoff(raw);
  const autoFlat = autoCutoff(flat);
  // Photos usually have shadows or tinted paper; a rendered SVG is already clean.
  return {
    source: { kind: "raster", name: file.name, raw, flat, autoRaw, autoFlat },
    settings: { ...DEFAULT_SETTINGS, flattenLighting: !isSvg, cutoff: isSvg ? autoRaw : autoFlat },
  };
}

async function convert(source: Source, settings: TraceSettings | null): Promise<Result> {
  let segments: Segment[];
  if (source.kind === "vector") {
    segments = source.segments;
  } else {
    if (!settings) throw new Error("Missing trace settings.");
    const { binarize, traceBitmap } = await loadTrace();
    const gray = settings.flattenLighting ? source.flat : source.raw;
    segments = await traceBitmap(binarize(gray, settings.cutoff), settings);
    // Keep the preview's place with the image's own size instead of failing.
    if (segments.length === 0) return { pathData: "", viewBox: `0 0 ${gray.width} ${gray.height}`, command: null };
  }
  const [{ boundsOf, toPathData }, { buildSignatureStore, installCommand }] = await Promise.all([
    import("../lib/path-data"),
    import("../lib/preview-signature"),
  ]);
  const b = boundsOf(segments);
  const { plist, keyHex } = await buildSignatureStore([{ segments }]);
  return {
    pathData: toPathData(segments),
    viewBox: `${b.minX} ${b.minY} ${b.width} ${b.height}`,
    command: installCommand(plist, keyHex),
  };
}

type SettingSliderProps = {
  label: string;
  value: number;
  minValue: number;
  maxValue: number;
  onChange: (value: number) => void;
  /** Appended to the shown value; Intl.NumberFormat has no pixel unit. */
  suffix?: string;
  /** Rendered at the end of the label row. */
  action?: ReactNode;
  description: string;
};

function SettingSlider({ label, suffix = "", action, description, ...props }: SettingSliderProps) {
  return (
    <Slider {...props} className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2">
        <Label>{label}</Label>
        <SliderOutput className="tabular-nums">{({ state }) => `${state.getThumbValueLabel(0)}${suffix}`}</SliderOutput>
        {action}
      </div>
      <SliderTrack className="relative h-6 w-full">
        {({ state }) => (
          <>
            <div className="absolute top-1/2 h-1 w-full -translate-y-1/2 rounded-full bg-gray-4" />
            <div
              className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-gray-12"
              style={{ width: `${state.getThumbPercent(0) * 100}%` }}
            />
            {/* useSliderThumb already sets `translate(-50%, -50%)`, so `top-1/2` alone centers it. */}
            <SliderThumb className="top-1/2 size-5 cursor-grab rounded-full border-2 border-gray-12 bg-gray-1 transition-[scale] data-dragging:scale-110 data-dragging:cursor-grabbing data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-gray-8" />
          </>
        )}
      </SliderTrack>
      <Text slot="description" className="text-[13px] text-gray-11">
        {description}
      </Text>
    </Slider>
  );
}

export function SignatureImporter() {
  const [source, setSource] = useState<Source | null>(null);
  const [settings, setSettings] = useState<TraceSettings | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  // Re-trace whenever the source or a setting changes; the short delay coalesces slider drags.
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      convert(source, settings).then(
        (next) => {
          if (cancelled) return;
          setResult(next);
          setError(null);
          setCopied(false);
        },
        (e: unknown) => {
          if (cancelled) return;
          setResult(null);
          setError(e instanceof Error ? e.message : String(e));
        }
      );
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, settings]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setSource(null);
    setSettings(null);
    setCopied(false);
    try {
      const loaded = await loadSource(file);
      setSource(loaded.source);
      setSettings(loaded.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  function update(patch: Partial<TraceSettings>) {
    setSettings((s) => (s ? { ...s, ...patch } : s));
  }

  function resetCutoff() {
    if (source?.kind !== "raster" || !settings) return;
    update({ cutoff: settings.flattenLighting ? source.autoFlat : source.autoRaw });
  }

  /** Drops the current signature and brings the drop zone back. */
  function clear() {
    setSource(null);
    setSettings(null);
    setResult(null);
    setError(null);
    setCopied(false);
  }

  async function copy() {
    if (!result?.command) return;
    await navigator.clipboard.writeText(result.command);
    setCopied(true);
  }

  // Shown while the file is read and until its first conversion lands; later re-traces keep the old result.
  const loading = busy || (source !== null && result === null && error === null);

  const getDropOperation: DropZoneProps["getDropOperation"] = (types) =>
    ACCEPTED_TYPES.some((t) => types.has(t)) ? "copy" : "cancel";

  const onDrop: DropZoneProps["onDrop"] = async (e) => {
    const item = e.items.filter(isFileDropItem).find((i) => ACCEPTED_TYPES.includes(i.type));
    if (item) handleFile(await item.getFile());
  };

  const hint = "text-[13px] text-gray-11";
  const kbd =
    "rounded border border-gray-6 bg-gray-2 px-1.5 py-0.5 font-sans text-[13px]";
  const panel = "w-full rounded-md border border-gray-6";

  return (
    <main className="mx-auto flex max-w-180 flex-col items-center gap-4 px-4 py-12 text-center">
      <h1 className="text-2xl font-semibold">Image → Preview signature</h1>
      <p className="text-gray-11">
        Upload a signature (SVG, PNG or JPG). Everything runs in your browser and nothing is uploaded.
        Paste the resulting command into Terminal on your Mac.
      </p>

      {/* Until there is a result, the drop zone is the whole UI; afterwards the preview takes drops. */}
      {!result && (
        <DropZone
          aria-label="Signature file"
          isDisabled={loading}
          getDropOperation={getDropOperation}
          onDrop={onDrop}
          className={({ isDropTarget, isFocusVisible }) =>
            `w-full rounded-lg border-2 border-dashed transition-colors ${
              isDropTarget ? "border-gray-9 bg-gray-3" : "border-gray-7 bg-gray-2"
            } ${isFocusVisible ? "outline-2 outline-offset-2 outline-gray-8" : "outline-none"}`
          }
        >
          <FileTrigger acceptedFileTypes={ACCEPTED_TYPES} onSelect={(files) => handleFile(files?.[0])}>
            <Button
              isDisabled={loading}
              className="flex min-h-40 w-full flex-col items-center justify-center gap-1 p-6 outline-none hover:bg-gray-3 disabled:cursor-progress"
            >
              {loading ? (
                <>
                  <span
                    aria-hidden
                    className="size-6 animate-spin rounded-full border-2 border-gray-6 border-t-gray-12"
                  />
                  <span className="mt-2 text-gray-11">Processing…</span>
                </>
              ) : (
                <>
                  <span className="font-medium">Drop a file or click to select</span>
                  <span className={hint}>SVG, PNG or JPG</span>
                </>
              )}
            </Button>
          </FileTrigger>
        </DropZone>
      )}

      {error && <p className="text-red-11">{error}</p>}

      {source && result && (
        <>
          <DropZone
            aria-label="Replace signature file"
            getDropOperation={getDropOperation}
            onDrop={onDrop}
            // Always black on white, like the signature will look on paper in Preview, in both modes.
            className={({ isDropTarget }) =>
              `${panel} relative bg-[#fff] p-6 transition-colors ${isDropTarget ? "border-gray-9" : ""}`
            }
          >
            <svg viewBox={result.viewBox} className="max-h-50 w-full" role="img" aria-label={source.name}>
              <path d={result.pathData} className="fill-[#000]" />
            </svg>
            {!result.command && (
              <p className="absolute inset-0 flex items-center justify-center p-6 text-sm text-[#646464]">
                Nothing traced at this threshold. Try a higher one.
              </p>
            )}
          </DropZone>

          {source.kind === "raster" && settings && (
            <fieldset className={`${panel} flex flex-col gap-5 p-4 text-left`}>
              <legend className="px-1 font-semibold">Recognition</legend>

              <SettingSlider
                label="Threshold"
                minValue={1}
                maxValue={254}
                value={settings.cutoff}
                onChange={(cutoff) => update({ cutoff })}
                action={
                  <button type="button" onClick={resetCutoff} className="ms-auto text-[13px] text-gray-11 underline">
                    Auto
                  </button>
                }
                description="Higher picks up fainter ink, lower drops paper shading."
              />

              <SettingSlider
                label="Ignore specks up to"
                minValue={0}
                maxValue={100}
                value={settings.specks}
                onChange={(specks) => update({ specks })}
                suffix=" px"
                description="Removes dust and paper texture smaller than this."
              />
            </fieldset>
          )}


          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={copy}
              disabled={!result.command}
              className="rounded-md bg-gray-12 px-4 py-2 text-gray-1 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {copied ? "Copied" : "Copy command"}
            </button>
            <button
              type="button"
              onClick={clear}
              className="rounded-md border border-gray-7 px-4 py-2 text-gray-12 hover:bg-gray-3"
            >
              Use another file
            </button>
          </div>
          <section className="w-full rounded-md border border-gray-6 p-4 text-left">
            <h2 className="font-semibold">How to add it to Preview</h2>
            <ol className="mt-3 flex list-decimal flex-col gap-2 ps-5 text-gray-11 marker:text-gray-12">
              <li>
                Click <strong className="text-gray-12">Copy command</strong> above.
              </li>
              <li>
                Open the Terminal app: press <kbd className={kbd}>⌘ Space</kbd>, type{" "}
                <strong className="text-gray-12">Terminal</strong> and press <kbd className={kbd}>Return</kbd>.
              </li>
              <li>
                Click into the Terminal window, press <kbd className={kbd}>⌘ V</kbd> to paste, then press{" "}
                <kbd className={kbd}>Return</kbd>.
              </li>
              <li>
                Preview closes and opens again by itself. Your signature is now in Preview: open a PDF,
                click the pen icon (Markup) and then the signature button.
              </li>
            </ol>
            <div className="mt-4 rounded-md bg-gray-2 p-3 text-sm text-gray-11">
              <p className="font-medium text-gray-12">The first time, System Settings may open instead</p>
              <p className="mt-1">
                macOS asks you to allow Terminal to change Preview’s files. Turn on the switch next to{" "}
                <strong className="text-gray-12">Terminal</strong> under Full Disk Access and confirm with
                your Mac password. Then quit Terminal (<kbd className={kbd}>⌘ Q</kbd>), open it again and
                paste the command again (step 3). You only need to do this once.
              </p>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
