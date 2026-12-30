import sharp, { type Sharp } from "sharp";
import convert from "heic-convert";
import { jpegWithExif, withUprightOrientation } from "./exif";
import { HeicDecoderError, heifConvert } from "./heif-convert";
import { checkHeader, checkSize, DEFAULT_FORMATS, DEFAULT_MAX_PIXELS, ImageRefusedError, inTurn } from "./limits";
import { isPsd, psdComposite } from "./psd";
import type {
  ImageInput,
  OutputFormat,
  OutputVariant,
  TransformOptions,
  TransformResult,
} from "./types";

// HEIF/HEIC ISO-BMFF brands seen on iPhone exports + generic HEIF containers.
const HEIF_BRANDS = new Set([
  "heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "heif",
]);

function toBuffer(input: ImageInput): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(new Uint8Array(input));
  return Buffer.from(input);
}

/** Cheap magic-byte sniff: is this an ISO-BMFF HEIF/HEIC container? */
function isHeif(b: Buffer): boolean {
  if (b.length < 12) return false;
  // bytes 4..8 == "ftyp"
  if (b[4] !== 0x66 || b[5] !== 0x74 || b[6] !== 0x79 || b[7] !== 0x70) return false;
  return HEIF_BRANDS.has(b.toString("latin1", 8, 12));
}

/**
 * Return a buffer sharp can decode. sharp's bundled libvips reads the HEIF
 * *container* but its prebuilt libheif typically ships only the AVIF (AV1)
 * decoder, not HEVC — and iPhone HEICs are HEVC. So `sharp(heic).metadata()`
 * succeeds yet `.toBuffer()` fails ("Decoder plugin error"). heic-convert
 * bundles its own HEVC decoder (pure-JS libheif; Node + Bun) and applies the
 * EXIF rotation during decode, so we route every HEIC through it → JPEG, then
 * hand sharp the JPEG. The q0.92 intermediate is well above the final encode.
 */
async function ensureDecodable(buf: Buffer, opts: TransformOptions): Promise<Buffer> {
  const { heicToJpeg = true, keepMetadata = false, heicDecoder = "builtin", heicTimeoutMs = 30_000 } = opts;
  if (!heicToJpeg || !isHeif(buf)) return buf;
  const jpeg = heicDecoder === "heif-convert"
    ? await heifConvert(buf, heicTimeoutMs)
    : Buffer.from(await convert({ buffer: buf, format: "JPEG", quality: 0.92 }));
  if (!keepMetadata) return jpeg;
  // Neither decoder gives EXIF; carry the container's block over, upright (see exif.ts).
  const exif = (await sharp(buf).metadata()).exif;
  const upright = exif ? withUprightOrientation(exif) : null;
  return upright ? jpegWithExif(jpeg, upright) : jpeg;
}

function encode(pipeline: Sharp, format: OutputFormat, quality: number): Sharp {
  return format === "jpeg" ? pipeline.jpeg({ quality }) : pipeline.webp({ quality });
}

const contentTypeFor = (format: OutputFormat): string =>
  format === "jpeg" ? "image/jpeg" : "image/webp";

/**
 * Decode an image (incl. iPhone HEIC), auto-orient it from EXIF, strip all
 * metadata, and emit responsive WebP/JPEG derivatives. Storage-agnostic: it
 * returns buffers + dimensions — pipe each `variant.bytes` into
 * `@broberg/media`'s `upload()`. Server-side only (native deps); Node + Bun.
 */
export function transformImage(input: ImageInput, opts: TransformOptions = {}): Promise<TransformResult> {
  return opts.oneAtATime ? inTurn(() => transform(input, opts)) : transform(input, opts);
}

async function transform(input: ImageInput, opts: TransformOptions): Promise<TransformResult> {
  const {
    variants = [],
    keepOriginal = false,
    originalName = "original",
    keepMetadata = false,
    formats = DEFAULT_FORMATS,
    maxPixels = DEFAULT_MAX_PIXELS,
  } = opts;

  if (variants.length === 0 && !keepOriginal) {
    throw new Error(
      "transformImage: nothing to produce — pass variants and/or keepOriginal:true",
    );
  }

  const buf = toBuffer(input);
  try {
    await checkHeader(buf, formats, maxPixels);
  } catch (e) {
    // A damaged HEIC is «failed», as it was when only the decoder could tell.
    if (e instanceof ImageRefusedError && e.code === "type" && isHeif(buf) && formats.includes("heif")) throw new HeicDecoderError("failed", e.message);
    throw e;
  }
  // PSD (F042.4): sharp cannot read it; its composite comes in as raw RGBA.
  // No EXIF, no orientation; a kept original becomes PNG so alpha survives.
  const psd = isPsd(buf) ? psdComposite(buf) : null;
  const decodable = psd ? null : await ensureDecodable(buf, opts);
  const open = () =>
    psd
      ? sharp(psd.data, { raw: { width: psd.width, height: psd.height, channels: 4 } })
      : sharp(decodable!, { failOn: "none" });
  const meta = psd ? { format: "png" as const, orientation: 1, exif: undefined } : await sharp(decodable!).metadata();
  // A HEIC was unpacked by another decoder, which does not have to give what the header said.
  if ("width" in meta) checkSize(meta.width, meta.height, maxPixels);
  const orientationFixed = (meta.orientation ?? 1) > 1;

  // One decode, cloned per output. .rotate() (no args) bakes the EXIF
  // orientation into the pixels and removes the tag; sharp drops all other
  // metadata by default, so every output is EXIF-stripped.
  // keepMetadata: .keepExif() carries the EXIF over; sharp still resets
  // Orientation to 1 after .rotate() (measured on 0.35.5, JPEG and WebP).
  const rotated = open().rotate();
  const base = keepMetadata ? rotated.keepExif() : rotated;
  const metadataKept = keepMetadata && Boolean(meta.exif);

  const outputs: OutputVariant[] = [];

  if (keepOriginal) {
    // Full-resolution, oriented, stripped. HEIF → JPEG (displayable); keep
    // PNG/WebP so alpha survives; everything else → JPEG.
    let pipeline = base.clone();
    let contentType: string;
    if (meta.format === "png") {
      pipeline = pipeline.png();
      contentType = "image/png";
    } else if (meta.format === "webp") {
      pipeline = pipeline.webp({ quality: 90 });
      contentType = "image/webp";
    } else {
      pipeline = pipeline.jpeg({ quality: 90 });
      contentType = "image/jpeg";
    }
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    outputs.push({
      name: originalName,
      bytes: data,
      contentType,
      width: info.width,
      height: info.height,
    });
  }

  for (const v of variants) {
    const format = v.format ?? "webp";
    const quality = v.quality ?? 80;
    const { data, info } = await encode(
      base.clone().resize(v.maxEdge, v.maxEdge, { fit: "inside", withoutEnlargement: true }),
      format,
      quality,
    ).toBuffer({ resolveWithObject: true });
    outputs.push({
      name: v.name,
      bytes: data,
      contentType: contentTypeFor(format),
      width: info.width,
      height: info.height,
    });
  }

  return { variants: outputs, orientationFixed, metadataKept };
}
