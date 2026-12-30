// Public contract for @broberg/media-transform. A single pure function —
// transformImage(bytes, opts) — no config, no state. Outputs are buffers you
// hand straight to @broberg/media's upload(); this package never stores anything.

import type { ImageFormat } from "./limits";

/** A binary image payload. Anything we can wrap in a Buffer for the native engine. */
export type ImageInput = Uint8Array | ArrayBuffer | Buffer;

/** Output encoding for a derivative or the kept original. */
export type OutputFormat = "webp" | "jpeg";

/** One responsive derivative to produce. */
export interface VariantSpec {
  /** Stable name you key the output by (e.g. "thumb", "grid", "full"). */
  name: string;
  /** Longest-edge target in px. Aspect ratio is preserved; images are never enlarged. */
  maxEdge: number;
  /** Output format. Default "webp". */
  format?: OutputFormat;
  /** Encoder quality 1–100. Default 80. */
  quality?: number;
}

export interface TransformOptions {
  /**
   * The formats this app takes, read from the file's content, never its name. Default: jpeg, png, webp, heif (HEIC and
   * AVIF), gif, tiff. `"psd"` and `"svg"` must be asked for. Anything else: `ImageRefusedError`, code `type`.
   */
  formats?: readonly ImageFormat[];
  /**
   * The most pixels (width × height), read from the header before anything is unpacked. Default 50 million, which lets a
   * 48 MP phone photo through. Over it: `ImageRefusedError`, code `too_large`. Set it lower on a small machine.
   */
  maxPixels?: number;
  /** One picture at a time in this process; the rest wait their turn. Default `false`: each call adds its memory to the others'. */
  oneAtATime?: boolean;
  /** Responsive derivatives to emit. */
  variants?: VariantSpec[];
  /**
   * Decode HEIC/HEIF input (iPhone photos) so the output is universally
   * displayable and vision-model-readable. Default `true`. When `false`, a HEIC
   * input is only processed if the engine can already read it.
   */
  heicToJpeg?: boolean;
  /**
   * What decodes a HEIC. `"builtin"` (default) needs nothing installed, but runs on YOUR thread: a 12 MP
   * photo blocks the process and takes about 220 MB. `"heif-convert"` runs libheif's program in its own
   * process, one photo at a time; it must be installed. It never falls back: see `HeicDecoderError`.
   */
  heicDecoder?: "builtin" | "heif-convert";
  /** How long `heif-convert` may take for one photo. Default 30 000 ms; the wait for its turn is not counted. */
  heicTimeoutMs?: number;
  /**
   * Also emit the full-resolution image — oriented and EXIF-stripped (re-encoded,
   * not byte-identical). HEIC originals become JPEG; PNG/WebP keep their format
   * so alpha survives. Default `false`.
   */
  keepOriginal?: boolean;
  /** Name for the kept-original variant. Default "original". */
  originalName?: string;
  /**
   * Keep the source's EXIF (camera, time, GPS position …) in every output.
   * Default `false` — every output is metadata-stripped, as before. Orientation
   * is still baked into the pixels and the tag reset to 1, so nothing turns
   * twice. Note: GPS is a person's location; keep it only where that is wanted.
   */
  keepMetadata?: boolean;
}

/** One produced image. `bytes` is ready to hand to @broberg/media's upload(). */
export interface OutputVariant {
  name: string;
  bytes: Uint8Array;
  /** "image/webp" | "image/jpeg" | "image/png" (kept-original only). */
  contentType: string;
  width: number;
  height: number;
}

export interface TransformResult {
  /** The kept original (if requested) followed by the requested derivatives. */
  variants: OutputVariant[];
  /** True if an EXIF orientation tag was present and baked into the pixels. */
  orientationFixed: boolean;
  /**
   * True when `keepMetadata` was asked for AND the source's EXIF is in the
   * outputs. False when it was not asked for, the source had no EXIF, or it
   * could not be carried over — so «kept» is never claimed without it.
   */
  metadataKept: boolean;
}
