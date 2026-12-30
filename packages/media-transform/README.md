# @broberg/media-transform

The fleet's **server-side image-transform primitive** — one `transformImage()`
that decodes iPhone **HEIC/HEIF → JPEG**, auto-orients from EXIF, strips all
metadata, and emits **responsive WebP/JPEG derivatives**. The companion to
[`@broberg/media`](../media) (storage): transform returns buffers, you pipe them
into `media.upload()`.

```bash
npm i @broberg/media-transform
```

Why it exists: iPhone photos arrive as HEIC, which **doesn't render** on
Chrome/desktop and is **rejected by vision models**. This makes every upload
universally displayable + vision-ready, and produces the small WebP sizes you
actually serve.

> **Server-side only.** Pulls native deps (`sharp` + `heic-convert`) — runs on
> **Node and Bun**, not the edge. Storage, video, and EXIF *extraction* are out
> of scope (see below).

## Usage

```ts
import { transformImage } from "@broberg/media-transform";
import { createMedia } from "@broberg/media";

const media = createMedia({ provider: "r2", /* … */ });

const { variants, orientationFixed } = await transformImage(bytes, {
  heicToJpeg: true,        // decode HEIC/HEIF → JPEG first (default true)
  keepOriginal: true,      // also emit the full-res oriented original
  variants: [
    { name: "thumb", maxEdge: 320, format: "webp", quality: 80 },
    { name: "grid",  maxEdge: 800, format: "webp", quality: 80 },
    { name: "full",  maxEdge: 1600, format: "webp", quality: 80 },
  ],
});

// store each output under its own key — transform never touches storage
for (const v of variants) {
  await media.upload(`photos/${id}/${v.name}`, v.bytes, { contentType: v.contentType });
}
```

**Input:** image bytes (`Uint8Array` / `ArrayBuffer` / `Buffer`). Accepts
HEIC/HEIF, AVIF, JPEG, PNG, WebP, GIF and TIFF (the first frame or page); PSD and SVG when you ask.

**Output:** `{ variants, orientationFixed }` where each variant is
`{ name, bytes, contentType, width, height }` — the kept original (if requested)
first, then your derivatives in order. `bytes` is ready for `media.upload()`.

## What it does

1. **HEIC→JPEG decode.** iPhone HEICs are HEVC; `sharp`'s prebuilt libheif reads
   the container but usually can't decode HEVC pixels, so HEIC is routed through
   `heic-convert` (bundles its own HEVC decoder; applies the rotation on decode).
2. **Responsive derivatives** at longest-edge (`maxEdge`) sizes — aspect
   preserved, **never enlarged**, `webp` (default) or `jpeg`, `quality` ~80.
3. **EXIF orientation + privacy strip.** Auto-rotates from the orientation tag,
   then **strips EXIF from _every_ output, including the kept original** — read
   any EXIF you need (GPS, capture time) *before* calling; no location data
   survives on a stored file. `orientationFixed` reports whether a JPEG's tag was
   applied.
4. **keep-original** — the full-resolution image, oriented + stripped (re-encoded,
   not byte-identical). HEIC → JPEG; PNG/WebP keep their format so alpha survives.
5. **`keepMetadata: true` (opt-in, 0.2.0+)** — keep the source's EXIF (camera,
   capture time, **GPS position**) in every output instead of stripping it. The
   pixels are still turned upright and the Orientation tag is reset to 1, so
   nothing turns twice — also for HEIC, where the decoder has already turned the
   pixels while the EXIF still says otherwise. `metadataKept` in the result says
   whether the EXIF actually made it through (false when the source had none).
   GPS is a person's location: turn this on only where keeping it is decided.

```ts
const r = await transformImage(heic, { keepMetadata: true, keepOriginal: true });
r.metadataKept; // true → the stored JPEG carries the source's EXIF incl. GPS
```

6. **Photoshop PSD/PSB input (0.3.0+; since 0.6.1 only with `"psd"` in `formats`)** — detected by its magic bytes (`8BPS`);
   the composite (flattened) image is read with `ag-psd` (pure JS), layers and
   thumbnail skipped, then goes through the same variants. 8- and 16-bit RGB,
   grayscale, indexed, bitmap and CMYK. A kept original becomes PNG.
   - **No composite → `PsdNoCompositeError`.** A PSD saved without «Maximize
     PSD and PSB File Compatibility» carries no real flattened image; read
     anyway it is all black. Photoshop records that (resource 1057), and we
     throw instead of returning a black picture. Re-save with the option on.
   - **`PsdUnsupportedError`** for 32-bit (HDR), Lab, Multichannel and other
     modes we cannot turn into a correct image.
   - **CMYK is approximate**: converted without the file's ICC profile — fine
     for a preview (C0 M100 Y100 K0 → about (255, 46, 23); Photoshop shows
     about (237, 28, 36)), not for colour-accurate output.
   - **Memory**: the whole file is read into memory (layer pixels are not), and
     the composite costs about 12 bytes × pixels (1.9 GB measured at 169 MP).
     `maxPixels` is checked first; over 268 MP it is always refused.
   - ag-psd's canvas factory is module-global: the first PSD sets a canvas-free
     one. An app that ALSO uses ag-psd with a real canvas (layer rendering) in
     the same process should call its own `initializeCanvas` again afterwards.
   - Tested on files from ag-psd's writer and a minimal spec-built writer —
     **not yet on a file saved by Photoshop itself.**

```ts
import { transformImage, PsdNoCompositeError } from "@broberg/media-transform";
try {
  const { variants } = await transformImage(psdBytes, { formats: ["psd"], variants: [{ name: "preview", maxEdge: 1600 }] });
} catch (e) {
  if (e instanceof PsdNoCompositeError) log("re-save with Maximize Compatibility"); else throw e;
}
```

## Uploads from others: what is read, and how big it may be (SECURITY, 0.6.1, F042.7)

A file of a few MB can unpack to gigabytes, and its name says nothing about what it is. Up to 0.5.0 there was no limit: an 8 MB
Photoshop file, also one called `.png`, took 1.9 GB (found by bid). Since 0.6.1 (0.6.0 was never published) the type and the size are read from the file's
**header**, before anything is unpacked, and a refusal is an `ImageRefusedError` with a `code`:

- **`type`** — not a picture, or a format that is not in `formats`. Default: JPEG, PNG, WebP, HEIC/AVIF, GIF, TIFF. **Photoshop and
  SVG are off**; an app that takes them says so: `formats: [...DEFAULT_FORMATS, "psd"]`.
- **`too_large`** — more than `maxPixels`, width × height. Default 50 million: a 48 MP phone photo is let through.

```ts
// A public form on a small machine
await transformImage(bytes, {
  maxPixels: 25_000_000,          // a 24 MP phone photo
  oneAtATime: true,               // the others in this process wait their turn
  heicDecoder: "heif-convert",
  variants: [{ name: "photo", maxEdge: 4096, format: "jpeg", quality: 90 }], // not keepOriginal
});
```

- **The default is for ordinary pictures, not for a small machine.** bid measured the extra memory in a container, for 24 MP with
  `keepOriginal`: JPEG 146 MB, turned by EXIF 217, progressive 214, WebP 277. With `maxEdge: 4096` and JPEG out: 94 to 161 MB.
  Writing 12 MP of noise as WebP took 447 MB and 18 s. Photoshop costs about 12 bytes for each pixel, 600 MB at the default limit.
- **An ordinary photo can stop a 512 MB machine under the default limit.** jam measured on Linux with one CPU and a hard limit of
  300 MB, with `keepOriginal`: killed by a 24 MP JPEG turned by EXIF, a 48 MP JPEG and a 24 MP WebP; a 48 MP PNG (123 MB), a 24 MP
  JPEG (186) and a 12 MP WebP (152) passed. JPEG out at 4000 px instead of `keepOriginal` brought them to 147 to 177 MB, but not a
  progressive JPEG: 256 MB at 24 MP, killed at 48. `maxPixels` is one number for all formats, so set it for the worst you accept.
- **Memory can also pile up between pictures, one at a time too.** On Debian the C library keeps it: jam saw 90 → 463 MB over six
  pictures in a row, and the sixth stopped the server. With this in the image it fell back to about 200 MB each time;
  `sharp.cache(false)` alone did not help:
  `ENV MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072`
- **Without `oneAtATime`, pictures sent at the same moment add up.** It counts per process, not per user: limit the number of
  uploads too.
- **Not covered:** the size of the file itself (stop it while you read the request), and `/pdf`, which has no pixel limit yet.

## iPhone photos on a small server: `heicDecoder: "heif-convert"` (0.5.0, F042.6)

**The built-in decoder runs on your server's own thread.** While it decodes, no other request is answered.
Measured by firstcoat on a 3024 × 4032 photo: 0.57 s and 218 MB on an M1; on a Fly machine with one shared
CPU and 256 MB, `/health` did not answer for up to 20 s. Helpdesk measured the same memory, and ~638 MB for
36 MP. On a machine with little memory or CPU, let libheif's own program do it:

```ts
const { variants } = await transformImage(bytes, { heicDecoder: "heif-convert", keepOriginal: true });
```

```dockerfile
# Debian 13 (trixie). On Debian 12, e.g. node:24-slim, leave the plugin out: it does not exist there and is built in.
RUN apt-get update && apt-get install -y --no-install-recommends libheif-examples libheif-plugin-libde265 && rm -rf /var/lib/apt/lists/*
```

It runs in a process of its own, one photo at a time, at lower priority than the server. firstcoat measured
32 MB and 0.69 s for the same photo under `--memory 256m --cpus 1`. The rest is as with the built-in decoder:
upright, EXIF gone unless you ask for `keepMetadata`.

- **Do not use the built-in decoder for uploads from strangers.** The file's size is no guide: bid measured a 36 kB HEIC (12 MP of
  one flat gradient) that held it for 1.7 s on Ubuntu and 7 s on a busy Mac, so an upload limit does not protect a public form.
- bid runs it in production on a public form (Fly, 512 MB, `oven/bun:1-slim`): 12 MP in 557 ms, the longest pause on the server's own
  thread 15 ms, every health check answered meanwhile. It also runs as the unprivileged user `bun`.
- helpdesk measured how long the server's own thread stood still, in a container with 512 MB and one CPU: 5, 10 and 20 s with the
  built-in decoder at 12, 24 and 48 MP, and 22 ms with `heif-convert`. Made-up fractal pictures, not iPhone photos.
- **It never falls back to the built-in decoder.** It throws `HeicDecoderError` with a `code`: `not-installed`,
  `failed` (the photo could not be read) or `timeout` (`heicTimeoutMs`, default 30 000 ms per photo).
- The limit «one at a time» is per process. Resizing afterwards is still `sharp`, on its own threads.
- Tested with libheif 1.15 (Debian 12) and 1.23 (Debian 13). Not tried on Alpine.

Without the option, size the machine for the largest photo you accept (helpdesk runs 1 GB).

## Non-goals

- **Storage** — that's `@broberg/media`; this composes with it.
- **Edge runtime** — native deps; Node/Bun server only.
- **Video** — stream it raw to storage; no transcoding here.
- **On-the-fly / URL resize** — this is upload-time processing, not a CDN.
- **AI / vision** — that's `@broberg/ai-sdk`.
- **EXIF extraction / geocode** — do that before calling; we orient and either strip or (with `keepMetadata`) carry the EXIF over unread.

## Runtime support

Verified end-to-end on **Node 25** and **Bun 1.3** (a real iPhone-style HEIC →
oriented JPEG original + WebP derivatives). `heic-convert` is pure-JS, so the
HEIC path works the same on glibc and musl/Alpine where `sharp`'s native HEVC
decoder is absent.

## PDF → a picture of page 1 (`@broberg/media-transform/pdf`, 0.4.0, F042.5)

A thumbnail of an uploaded PDF, made on the server — no browser, no Ghostscript/poppler on the host, no external service. PDFium (the engine in Chrome, BSD-3) compiled to WebAssembly via `@hyzyla/pdfium` (MIT) renders page 1; `sharp` scales and encodes it. Node and Bun.

```ts
import { transformPdfFirstPage, PdfEncryptedError, PdfUnreadableError, PdfNotAPdfError } from "@broberg/media-transform/pdf";

const t = await transformPdfFirstPage(pdfBytes, { width: 600, format: "webp" }); // defaults: 600, "webp"
// t: { bytes, format, width, height, pages } — store t.bytes next to the PDF
```

- **Never a blank picture.** A password-protected PDF throws `PdfEncryptedError`, a damaged one `PdfUnreadableError`, bytes that are not a PDF `PdfNotAPdfError` — show your PDF icon for those.
- `width` 16–4000 (aspect kept); `format` `"webp"` or `"png"`. Transparent page areas are flattened onto white.
- Its own sub-entry, so importing the HEIC/PSD transform does not load PDFium.
