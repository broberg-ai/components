// @broberg/media-transform — the fleet's server-side image-transform primitive (F042).
// HEIC/HEIF → JPEG decode, PSD composite (F042.4), EXIF auto-orient + strip, responsive WebP/JPEG derivatives.
// Companion to @broberg/media (storage): transform returns buffers, you upload() them.
export { transformImage } from "./transform";
export { DEFAULT_FORMATS, DEFAULT_MAX_PIXELS, ImageRefusedError, type ImageFormat } from "./limits";
export { HeicDecoderError, type HeicDecoderErrorCode } from "./heif-convert";
export { PsdNoCompositeError, PsdUnsupportedError } from "./psd";
export type {
  ImageInput,
  OutputFormat,
  OutputVariant,
  TransformOptions,
  TransformResult,
  VariantSpec,
} from "./types";
