import { afterEach, describe, expect, it, vi } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { renderReceiptPdf, formatOre, ReceiptPdfError, type ReceiptDoc } from "../src/index";

const FIXED = new Date("2026-12-21T12:00:00Z");

function doc(over: Partial<ReceiptDoc> = {}): ReceiptDoc {
  return {
    title: "Kvittering",
    issuer: { name: "Sundhedshuset Øst ApS", address: "Åboulevarden 12, 8000 Aarhus C", cvr: "12345678" },
    number: "K-2026-0042",
    // 23:30 UTC on 21 Dec = 00:30 on 22 Dec in Copenhagen
    issuedAt: "2026-12-21T23:30:00Z",
    customerName: "Søren Æblegård",
    lines: [
      { text: "Massageolie, økologisk", quantity: 2, unitOre: 1940, discountPct: 0, lineOre: 3880 },
      { text: "Gavekort", quantity: 1, unitOre: 50000, discountPct: 10, lineOre: 45000 },
    ],
    discountOre: -5000,
    totalOre: 48880,
    vatBreakdown: [{ ratePct: 25, vatOre: 9776 }],
    payments: [{ label: "Kort (Visa)", amountOre: 48880 }],
    changeOre: 0,
    refunds: [],
    footer: "Tak for dit køb. Fortrydelsesret: 14 dage.",
    locale: "da-DK",
    ...over,
  };
}

async function readPdf(bytes: Uint8Array): Promise<{ pages: string[]; fonts: string[] }> {
  const pdf = await getDocument({ data: bytes.slice() }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => ("str" in it ? it.str : "")).join(" "));
  }
  const raw = new TextDecoder("latin1").decode(bytes);
  const fonts = [...raw.matchAll(/\/FontFile2\s/g)].map((m) => m[0]);
  return { pages, fonts };
}

afterEach(() => vi.unstubAllGlobals());

describe("renderReceiptPdf — text is real, searchable and right (F121.1)", () => {
  it("A4: æøå, DKK 19,40, CVR, number and the Danish day of a late-UTC instant", async () => {
    const { pages, fonts } = await readPdf(await renderReceiptPdf(doc(), { creationDate: FIXED }));
    const t = pages.join(" ");
    expect(pages).toHaveLength(1);
    for (const s of ["Sundhedshuset Øst ApS", "Åboulevarden", "Søren Æblegård", "økologisk", "køb", "CVR 12345678", "K-2026-0042",
      "DKK 19,40", "DKK 38,80", "DKK 488,80", "DKK -50,00", "Heraf moms 25 %", "DKK 97,76", "Kort (Visa)", "10 %", "I alt"]) {
      expect(t).toContain(s);
    }
    expect(t).toContain("22. december 2026");
    expect(t).not.toContain("21. december 2026");
    // the font is embedded (TrueType FontFile2), not a viewer substitute
    expect(fonts.length).toBeGreaterThanOrEqual(2);
  });

  it("en-GB: DKK 19.40 and English labels", async () => {
    const t = (await readPdf(await renderReceiptPdf(doc({ locale: "en-GB", title: "Receipt" })))).pages.join(" ");
    expect(t).toContain("DKK 19.40");
    expect(t).toContain("Of which VAT 25%");
    expect(t).toContain("22 December 2026");
    expect(t).not.toContain("DKK 19,40");
  });

  it("prints the caller's numbers as given — never its own sum", async () => {
    const t = (await readPdf(await renderReceiptPdf(doc({ totalOre: 1, payments: [{ label: "Kort", amountOre: 2 }] })))).pages.join(" ");
    expect(t).toContain("DKK 0,01");
    expect(t).not.toContain("DKK 488,80");
  });

  it("omits an absent customer, a zero change and an empty refund list; prints refunds and change when given", async () => {
    const none = (await readPdf(await renderReceiptPdf(doc({ customerName: null })))).pages.join(" ");
    expect(none).not.toContain("Kunde");
    expect(none).not.toContain("Byttepenge");
    expect(none).not.toContain("Refunderet");
    const some = (await readPdf(await renderReceiptPdf(doc({ changeOre: 1120, refunds: [{ amountOre: -3880, reason: "Returneret olie" }] })))).pages.join(" ");
    expect(some).toContain("Byttepenge");
    expect(some).toContain("DKK 11,20");
    expect(some).toContain("Returneret olie");
    expect(some).toContain("DKK -38,80");
  });

  it("A4 with 120 lines flows onto several pages; the total is printed once, on the last page", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => ({ text: `Vare nummer ${i + 1}`, quantity: 1, unitOre: 100, discountPct: 0, lineOre: 100 }));
    const { pages } = await readPdf(await renderReceiptPdf(doc({ lines })));
    expect(pages.length).toBeGreaterThanOrEqual(2);
    const totalHits = pages.map((p) => (p.match(/I alt/g) ?? []).length);
    expect(totalHits.reduce((a, b) => a + b, 0)).toBe(1);
    expect(totalHits[totalHits.length - 1]).toBe(1);
    expect(pages[pages.length - 1]).toContain(`Side ${pages.length} af ${pages.length}`);
    expect(pages.join(" ")).toContain("Vare nummer 120");
    // every later page says which receipt it belongs to
    for (const p of pages.slice(1)) expect(p).toContain("K-2026-0042");
  });

  it("80 mm: one page, 226.77 pt wide, as tall as the content", async () => {
    const short = await getDocument({ data: (await renderReceiptPdf(doc(), { format: "80mm" })).slice() }).promise;
    const long = await getDocument({
      data: (await renderReceiptPdf(doc({ lines: Array.from({ length: 60 }, () => doc().lines[0]) }), { format: "80mm" })).slice(),
    }).promise;
    expect(short.numPages).toBe(1);
    expect(long.numPages).toBe(1);
    const [vs, vl] = [(await short.getPage(1)).view, (await long.getPage(1)).view];
    expect(vs[2]).toBeCloseTo(226.77, 1);
    expect(vl[3]).toBeGreaterThan(vs[3] * 3);
    const t = (await (await short.getPage(1)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ");
    expect(t).toContain("2 × DKK 19,40");
  });

  it("wraps a very long word instead of drawing off the page", async () => {
    const t = (await readPdf(await renderReceiptPdf(doc({ lines: [{ text: "X".repeat(400), quantity: 1, unitOre: 1, discountPct: 0, lineOre: 1 }] }), { format: "80mm" }))).pages.join("");
    expect(t.replace(/\s/g, "")).toContain("X".repeat(400));
  });
});

describe("logo", () => {
  // 1×1 PNG and a minimal baseline JPEG
  const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const JPEG = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="), (c) => c.charCodeAt(0));

  it("embeds a PNG and a JPEG", async () => {
    for (const logo of [PNG, JPEG]) {
      const raw = new TextDecoder("latin1").decode(await renderReceiptPdf(doc(), { logo }));
      expect(raw).toMatch(/\/Subtype\s*\/Image/);
    }
  });

  it("refuses a corrupt or truncated PNG by name — quickly, never a hang (pdf-lib loops on one)", async () => {
    const badCrc = PNG.slice(); badCrc[30] ^= 0xff;
    const t0 = Date.now();
    await expect(renderReceiptPdf(doc(), { logo: badCrc })).rejects.toThrow(/logo PNG is corrupt/);
    await expect(renderReceiptPdf(doc(), { logo: PNG.slice(0, PNG.length - 6) })).rejects.toThrow(/logo PNG is truncated/);
    await expect(renderReceiptPdf(doc(), { logo: PNG.slice(0, 20) })).rejects.toThrow(/truncated/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("refuses a broken JPEG as a ReceiptPdfError", async () => {
    const e = await renderReceiptPdf(doc(), { logo: JPEG.slice(0, 20) }).catch((x) => x);
    expect(e).toBeInstanceOf(ReceiptPdfError);
    expect(e.message).toMatch(/logo could not be read/);
  });

  it("refuses anything else by name", async () => {
    await expect(renderReceiptPdf(doc(), { logo: new TextEncoder().encode("GIF89a....") })).rejects.toThrow(/neither PNG nor JPEG/);
  });
});

describe("determinism and purity", () => {
  it("same doc + same producer/creationDate → byte-identical", async () => {
    const a = await renderReceiptPdf(doc(), { creationDate: FIXED, producer: "test" });
    const b = await renderReceiptPdf(doc(), { creationDate: FIXED, producer: "test" });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const c = await renderReceiptPdf(doc(), { format: "80mm" });
    const d = await renderReceiptPdf(doc(), { format: "80mm" });
    expect(Buffer.from(c).equals(Buffer.from(d))).toBe(true);
  });

  it("the creation date and producer land in the metadata", async () => {
    const pdf = await getDocument({ data: (await renderReceiptPdf(doc(), { creationDate: FIXED, producer: "clinic-admin" })).slice() }).promise;
    const { info } = (await pdf.getMetadata()) as { info: Record<string, string> };
    expect(info.Producer).toBe("clinic-admin");
    expect(info.CreationDate).toContain("20261221120000");
  });

  it("never touches the network", async () => {
    vi.stubGlobal("fetch", () => { throw new Error("network used"); });
    await expect(renderReceiptPdf(doc())).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("refusals — before anything is drawn", () => {
  const cases: [string, Partial<ReceiptDoc>, RegExp][] = [
    ["unknown locale", { locale: "de-DE" as never }, /unknown locale/],
    ["no lines", { lines: [] }, /lines must be a non-empty array/],
    ["fractional øre", { totalOre: 10.5 }, /totalOre must be whole øre/],
    ["fractional line øre", { lines: [{ text: "a", quantity: 1, unitOre: 1.2, discountPct: 0, lineOre: 1 }] }, /whole øre/],
    ["discount over 100", { lines: [{ text: "a", quantity: 1, unitOre: 1, discountPct: 120, lineOre: 1 }] }, /discountPct/],
    ["bad date", { issuedAt: "yesterday" }, /issuedAt/],
    ["no cvr", { issuer: { name: "x", address: "y", cvr: " " } }, /issuer/],
    ["vat øre", { vatBreakdown: [{ ratePct: 25, vatOre: 1.5 }] }, /vatBreakdown\[0\]/],
  ];
  it.each(cases)("%s", async (_n, over, re) => {
    const e = await renderReceiptPdf(doc(over)).catch((x) => x);
    expect(e).toBeInstanceOf(ReceiptPdfError);
    expect(String(e.message)).toMatch(re);
  });

  it("unknown format", async () => {
    await expect(renderReceiptPdf(doc(), { format: "a5" as never })).rejects.toThrow(/unknown format/);
  });
});

describe("formatOre", () => {
  it("DKK in front, separators by locale", () => {
    expect(formatOre(1940, "da-DK")).toBe("DKK 19,40");
    expect(formatOre(1940, "en-GB")).toBe("DKK 19.40");
    expect(formatOre(123456789, "da-DK")).toBe("DKK 1.234.567,89");
    expect(formatOre(-5, "da-DK")).toBe("DKK -0,05");
  });
});
