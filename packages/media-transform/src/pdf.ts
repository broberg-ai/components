/**
 * F042.5 — a picture of a PDF's first page, made on the server (owner 21 Dec 2026 via firstcoat:
 * «den skal også have auto thumbnail som et preview»).
 *
 * PDFium (the engine in Chrome, BSD-3) compiled to WebAssembly via @hyzyla/pdfium (MIT) renders
 * page 1 to raw RGBA in this process; sharp scales and encodes it. No browser, no system binary
 * (Ghostscript/poppler), no external service — Node and Bun alike.
 *
 * A PDF that cannot be pictured is REFUSED with a named error, never answered with a blank image:
 * a blank thumbnail reads as «this document is empty», which is a different claim.
 */
import sharp from "sharp";
import { PDFiumLibrary } from "@hyzyla/pdfium";

export type PdfThumbnailFormat = "webp" | "png";

export interface PdfThumbnailOptions {
  /** Output width in px; height follows the page's aspect. Default 600. 16–4000. */
  width?: number;
  /** Default "webp". */
  format?: PdfThumbnailFormat;
}

export interface PdfThumbnail {
  bytes: Buffer;
  format: PdfThumbnailFormat;
  width: number;
  height: number;
  /** How many pages the document has. */
  pages: number;
}

/** The bytes are not a PDF at all (no `%PDF-` header). */
export class PdfNotAPdfError extends Error {
  readonly code = "not_a_pdf";
  constructor() { super("transformPdfFirstPage: the bytes are not a PDF (no %PDF- header)"); this.name = "PdfNotAPdfError"; }
}
/** The PDF needs a password (or uses a security scheme PDFium cannot open). */
export class PdfEncryptedError extends Error {
  readonly code = "encrypted";
  constructor() { super("transformPdfFirstPage: the PDF is password-protected — it cannot be pictured without the password"); this.name = "PdfEncryptedError"; }
}
/** The PDF is damaged, truncated, or has no page that can be rendered. */
export class PdfUnreadableError extends Error {
  readonly code = "unreadable";
  constructor(detail: string) { super(`transformPdfFirstPage: the PDF cannot be read (${detail})`); this.name = "PdfUnreadableError"; }
}

const DEFAULT_WIDTH = 600;
const MIN_WIDTH = 16;
const MAX_WIDTH = 4000;
/** @hyzyla/pdfium's load-error texts (pinned 3.0.1; a test holds them in place). */
const ENCRYPTED_MESSAGES = new Set(["Password required or incorrect password", "Unsupported security scheme"]);

let library: Promise<PDFiumLibrary> | null = null;
function getLibrary(): Promise<PDFiumLibrary> {
  if (!library) {
    library = PDFiumLibrary.init().catch((e) => {
      library = null; // a failed start is not remembered
      throw e;
    });
  }
  return library;
}

function isPdf(bytes: Uint8Array): boolean {
  // %PDF- within the first 1024 bytes (the spec allows leading junk).
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  return head.includes("%PDF-");
}

/** Render page 1 of a PDF to a WebP (default) or PNG of the given width. */
export async function transformPdfFirstPage(bytes: Uint8Array, options: PdfThumbnailOptions = {}): Promise<PdfThumbnail> {
  const width = options.width ?? DEFAULT_WIDTH;
  const format = options.format ?? "webp";
  if (!Number.isInteger(width) || width < MIN_WIDTH || width > MAX_WIDTH) {
    throw new RangeError(`transformPdfFirstPage: width must be a whole number from ${MIN_WIDTH} to ${MAX_WIDTH}`);
  }
  if (format !== "webp" && format !== "png") throw new RangeError('transformPdfFirstPage: format must be "webp" or "png"');
  if (!(bytes instanceof Uint8Array) || !isPdf(bytes)) throw new PdfNotAPdfError();

  const lib = await getLibrary();
  let doc;
  try {
    doc = await lib.loadDocument(bytes);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (ENCRYPTED_MESSAGES.has(msg)) throw new PdfEncryptedError();
    throw new PdfUnreadableError(msg);
  }
  try {
    const pages = doc.getPageCount();
    if (pages < 1) throw new PdfUnreadableError("no pages");
    const page = doc.getPage(0);
    const { originalWidth, originalHeight } = page.getOriginalSize();
    if (!(originalWidth > 0 && originalHeight > 0)) throw new PdfUnreadableError("page 1 has no size");
    // Render close to the target size (never a huge bitmap for an A0 page), then let sharp hit it exactly.
    const scale = Math.max(0.05, width / originalWidth);
    let raw;
    try {
      raw = await page.render({ scale, render: "bitmap" });
    } catch (e) {
      throw new PdfUnreadableError(e instanceof Error ? e.message : String(e));
    }
    const img = sharp(Buffer.from(raw.data), { raw: { width: raw.width, height: raw.height, channels: 4 } })
      .flatten({ background: "#ffffff" })
      .resize({ width });
    const out = format === "webp" ? await img.webp({ quality: 82 }).toBuffer({ resolveWithObject: true }) : await img.png().toBuffer({ resolveWithObject: true });
    return { bytes: out.data, format, width: out.info.width, height: out.info.height, pages };
  } finally {
    doc.destroy();
  }
}
