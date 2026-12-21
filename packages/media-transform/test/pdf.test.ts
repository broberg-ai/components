// F042.5 — a picture of a PDF's first page. Owner 21 Dec 2026 via firstcoat #98852.
// Fixtures (test/fixtures): two-pages.pdf (macOS cupsfilter from a 2-page text), encrypted.pdf
// (the same file written by PDFKit with a user password), corrupt.pdf (its first 1200 bytes).
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { PdfEncryptedError, PdfNotAPdfError, PdfUnreadableError, transformPdfFirstPage } from "../src/pdf";

const fx = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

afterEach(() => vi.unstubAllGlobals());

describe("transformPdfFirstPage", () => {
  it("renders page 1 of a 2-page PDF to a WebP of the asked width, with the page count, and it is not blank", async () => {
    const t = await transformPdfFirstPage(fx("two-pages.pdf"), { width: 300 });
    expect(t).toMatchObject({ format: "webp", width: 300, pages: 2 });
    expect(t.height).toBe(Math.round((300 * 792) / 612)); // US Letter aspect kept
    const meta = await sharp(t.bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(300);
    const stats = await sharp(t.bytes).stats();
    // A page with text has dark pixels: the min of some channel is well below white.
    expect(Math.min(...stats.channels.slice(0, 3).map((c) => c.min))).toBeLessThan(128);
    expect(stats.channels[0]!.stdev).toBeGreaterThan(0);
  });

  it("PNG on request; default width 600", async () => {
    const t = await transformPdfFirstPage(fx("two-pages.pdf"), { format: "png" });
    expect(t.format).toBe("png");
    expect(t.width).toBe(600);
    expect((await sharp(t.bytes).metadata()).format).toBe("png");
  });

  it("a password-protected PDF is PdfEncryptedError, a damaged one PdfUnreadableError, other bytes PdfNotAPdfError — never a blank picture", async () => {
    await expect(transformPdfFirstPage(fx("encrypted.pdf"))).rejects.toBeInstanceOf(PdfEncryptedError);
    await expect(transformPdfFirstPage(fx("corrupt.pdf"))).rejects.toBeInstanceOf(PdfUnreadableError);
    await expect(transformPdfFirstPage(fx("sample.heic"))).rejects.toBeInstanceOf(PdfNotAPdfError);
    await expect(transformPdfFirstPage(new Uint8Array())).rejects.toBeInstanceOf(PdfNotAPdfError);
  });

  it("refuses a width outside 16–4000 and an unknown format before reading the PDF", async () => {
    for (const width of [0, 15, 4001, 12.5]) await expect(transformPdfFirstPage(fx("two-pages.pdf"), { width })).rejects.toThrow(/width/);
    await expect(transformPdfFirstPage(fx("two-pages.pdf"), { format: "gif" as never })).rejects.toThrow(/format/);
  });

  it("makes no network call", async () => {
    const fetchSpy = vi.fn(() => { throw new Error("network is forbidden here"); });
    vi.stubGlobal("fetch", fetchSpy);
    await transformPdfFirstPage(fx("two-pages.pdf"), { width: 100 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
