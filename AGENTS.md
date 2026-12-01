## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)

## Project

Web tool that turns an SVG/PNG/JPG signature into one Terminal command that imports it into macOS Preview's signature list. Everything runs in the browser, with no API or backend. The reverse-engineered format and the Swift CLI live in `cli/` (see `cli/README.md`).

- `src/lib/vector.ts` — SVG → outlines with Skia PathKit (WASM): strokes to outlines, union, then `fixWinding` for Preview's non-zero fill. Returns null for text, images, gradients, masks or dashes, and the SVG is traced instead.
- `src/lib/trace.ts` — PNG/JPG (and SVG fallback): rasterize → optional lighting flattening → threshold (Otsu by default) → potrace (WASM, GPL-2.0). The UI exposes only the threshold and speck size; lighting flattening is on for photos and off for SVGs that fell back to tracing, and smoothness is fixed at 1.
- Both WASM modules are browser-only and loaded with `import()` when a file is picked, so SSR never touches them.
- `src/lib/path-data.ts` — SVG path data → absolute segments.
- `src/lib/preview-signature.ts` — segments → NSBezierPath `NSSegments` → keyed archives → SHA-256 + AES-128-CBC → legacy plist → install command. All plists are binary (`bplist00`, written by `src/lib/bplist.ts`), so the command carries one base64 layer.
- Check generated stores against AnnotationKit itself: `cli/tools/verify <plist> <keyHex> [out.png]`.

## Deployment

Cloudflare Workers static assets: `wrangler.jsonc` serves `dist/` with no adapter (the site has no server code). Build with `bun run build`, deploy with `npx wrangler deploy`.

## Styling

- Tailwind CSS v4 through `@tailwindcss/vite`, configured in `src/styles/global.css`.
- The color palette is Radix only: `@theme` maps the loaded scales (gray, blackA, red) to utilities like `bg-gray-2`, `text-red-11`, `bg-black-a3`. To add a scale, import its light and `-dark` CSS from `@radix-ui/colors` and add its 12 steps to `@theme`.
- Dark mode: the dark scales apply under `.dark` on `<html>`, which an inline script in `base.astro` toggles from `prefers-color-scheme`. There is no white in the theme; use `gray-1` / `gray-12` so both modes work. The signature preview is the exception: always `#000` on `#fff`.

## React Compiler

Enabled through `react({ compiler: true })` (Oxc, `oxc-transform-react`). The compiler skips any component containing `try { … } finally { … }`, so avoid `finally` in components and hooks. To confirm a component is compiled, check its chunk in `dist/_astro` for `memo_cache_sentinel`.

## Before finishing

Run `bun run typecheck` (`astro check` needs TypeScript 6, not 7) and `bun run build`.
