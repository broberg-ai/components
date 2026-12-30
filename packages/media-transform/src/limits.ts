// F042.7 — what a picture is and how big it is, read from its header. A file of a few MB can unpack to gigabytes, and
// its name says nothing: a Photoshop file called .png was read as Photoshop (bid #102458).
import sharp, { type Metadata } from "sharp";
import { isPsd } from "./psd";

/** `heif` is HEIC and AVIF. */
export type ImageFormat = "jpeg" | "png" | "webp" | "heif" | "gif" | "tiff" | "psd" | "svg";

/** What people upload. Photoshop costs 12 bytes of memory for each pixel, and an SVG is a program that draws: both only when the app asks. */
export const DEFAULT_FORMATS: readonly ImageFormat[] = ["jpeg", "png", "webp", "heif", "gif", "tiff"];

/** A 48 MP phone photo (8064 × 6048) is under it. */
export const DEFAULT_MAX_PIXELS = 50_000_000;

/** `type`: not a picture, or a format the app does not take. `too_large`: more pixels than `maxPixels`. Nothing was unpacked. */
export class ImageRefusedError extends Error {
  override readonly name = "ImageRefusedError";
  constructor(readonly code: "type" | "too_large", message: string) { super(message); }
}

export function checkSize(width: number, height: number, maxPixels: number): void {
  if (!(width * height <= maxPixels)) throw new ImageRefusedError("too_large", `the picture is ${width} × ${height} pixels, over the limit of ${maxPixels}`);
}

/** Refuses from the header alone. */
export async function checkHeader(buf: Buffer, formats: readonly ImageFormat[], maxPixels: number): Promise<void> {
  if (!(maxPixels > 0)) throw new Error(`transformImage: maxPixels must be a number above 0, got ${maxPixels}`);
  const allow = (format: string) => {
    if (!(formats as readonly string[]).includes(format)) throw new ImageRefusedError("type", `the file is ${format}, and only ${formats.join(", ")} is accepted`);
  };
  if (isPsd(buf)) {
    allow("psd");
    if (buf.length >= 22) checkSize(buf.readUInt32BE(18), buf.readUInt32BE(14), maxPixels);
    return; // sharp cannot read it
  }
  // Reading an SVG's header parses all of it, so it is refused by its first character. No other format here starts with «<».
  if (/^(?:\xef\xbb\xbf)?\s*</.test(buf.toString("latin1", 0, 256))) allow("svg");
  let meta: Metadata;
  try {
    meta = await sharp(buf, { limitInputPixels: false }).metadata();
  } catch (e) {
    throw new ImageRefusedError("type", `not a picture that can be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  allow(meta.format);
  checkSize(meta.width, meta.height, maxPixels);
}

let queue: Promise<unknown> = Promise.resolve();
/** One picture at a time in the whole process: two at once take the memory twice. */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = queue.then(job);
  queue = mine.catch(() => undefined); // the caller gets the error; the next one must still run
  return mine;
}
