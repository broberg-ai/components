// F079.17 — Excel and PowerPoint (firstcoat #101206; the owner's words: «Ja, tilføj Excel og PowerPoint»).
// salg.xlsx is written by openpyxl and oplaeg.pptx by python-pptx: other people's writers, not our own zip.
import { deflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { attachmentKind, attachmentsBlock, readAttachment, ATTACHMENT_ACCEPT } from "../src/attachments";

const enc = (s: string) => new TextEncoder().encode(s);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url)));
const read = (name: string, bytes: Uint8Array, opts = {}) => readAttachment({ name, mime: "", bytes }, opts);
const ok = async (p: ReturnType<typeof readAttachment>) => { const r = await p; if (!r.ok) throw new Error(`${r.reason}: ${String(r.error)}`); return r; };

function zip(entries: Record<string, string | Uint8Array>): Uint8Array {
  const files: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(entries)) {
    const raw = Buffer.from(typeof body === "string" ? enc(body) : body), data = deflateRawSync(raw), n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    files.push(local, n, data); directory.push(central, n); offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...files, dir, end]));
}
const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** A workbook as Excel writes one: relative targets, shared strings, styles by number. */
function book(sheets: Array<{ name: string; rows: string; state?: string; after?: string }>, o: { strings?: string; formats?: string[]; pr?: string } = {}) {
  const f = o.formats ?? [];
  return zip({
    "xl/workbook.xml": `<workbook xmlns:r="${T}"><workbookPr ${o.pr ?? ""}/><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" ${s.state ? `state="${s.state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${T}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="s" Type="${T}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="t" Type="${T}/styles" Target="styles.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst>${o.strings ?? ""}</sst>`,
    "xl/styles.xml": `<styleSheet><numFmts>${f.map((c, i) => `<numFmt numFmtId="${170 + i}" formatCode="${c.replace(/"/g, "&quot;")}"/>`).join("")}</numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/>${f.map((_, i) => `<xf numFmtId="${170 + i}"/>`).join("")}<xf numFmtId="14"/></cellXfs></styleSheet>`,
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${s.rows}</sheetData>${s.after ?? ""}</worksheet>`])),
  });
}
const row = (n: number, ...cells: string[]) => `<row r="${n}">${cells.join("")}</row>`;
const num = (ref: string, v: number | string, s = 0) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
const str = (ref: string, v: string) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const body = (text: string) => text.split("\n\n").slice(1).join("\n\n"); // without the line about decimals and dates

describe("Excel", () => {
  it("a real file: names, æøå, dates, amounts, percent, booleans, quoting, a hidden sheet, an empty one, merged cells", async () => {
    const r = await ok(read("salg.xlsx", fixture("salg.xlsx")));
    expect([r.kind, r.truncated]).toEqual(["xlsx", false]);
    expect(r.text).toBe([
      "Numbers have a point as decimal separator. Dates are YYYY-MM-DD. Formulas show their saved result.", "",
      "## Sheet «Salg & køb»: 5 rows", "Værk,Dato,Pris,Rabat,Solgt,Note",
      'Høst på Ærø,2026-12-03,1200.5,25%,TRUE,"olie, 40×50"', 'Vinter,2026-12-24 17:30,1234567.89,12.5%,FALSE,"sagde ""ja"" to linjer"', "Forår,2027-01-01,0.3,0%,TRUE,",
      "I alt,,[no saved result: =SUM(C2:C4)],,,", "[Merged cells, where the value stands in the first: A6:B6]", "",
      "## Sheet «Kladde» (hidden in Excel): 1 row", "hemmelig,7", "", "## Sheet «Tom»: 0 rows",
    ].join("\n"));
  });

  it("formulas show the saved result, also when it is text, nothing, or an error", async () => {
    const r = await ok(read("a.xlsx", book([{ name: "A", rows: row(1, `<c r="A1"><f>SUM(B1:B9)</f><v>1851.2</v></c>`, `<c r="B1" t="str"><f>T(1)</f><v>ja &amp; nej</v></c>`, `<c r="C1" t="str"><f>""</f><v></v></c>`, `<c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c>`, `<c r="E1"><f t="shared" si="0"/></c>`) }])));
    expect(body(r.text)).toBe("## Sheet «A»: 1 row\n1851.2,ja & nej,#DIV/0!,[no saved result]");
  });

  it("shared strings, with formatting inside the cell and without the phonetic reading", async () => {
    const strings = "<si><t>Værk</t></si><si><r><t>Hø</t></r><r><rPr><b/></rPr><t>st</t></r></si><si><t>東京</t><rPh sb=\"0\" eb=\"2\"><t>トウキョウ</t></rPh></si><si/><si><t>sidst</t></si>";
    const s = (ref: string, i: number) => `<c r="${ref}" t="s"><v>${i}</v></c>`;
    expect(body((await ok(read("a.xlsx", book([{ name: "A", rows: row(1, s("A1", 0), s("B1", 1), s("C1", 2), s("D1", 4)) }], { strings })))).text)).toBe("## Sheet «A»: 1 row\nVærk,Høst,東京,sidst");
  });

  it("Excel's own escapes for control characters are read, and an escaped underscore stays", async () => {
    const r = await ok(read("a.xlsx", book([{ name: "A", rows: row(1, str("A1", "linje 1_x000D_\nlinje 2_x000D_"), str("B1", "kode_x005F_x000D_"), str("C1", "a_x0009_b")) }])));
    expect(body(r.text).split("\n")[1]).toBe("linje 1 linje 2,kode_x000D_,a\tb");
  });

  it("dates in the formats Excel writes, and amounts that only look like dates", async () => {
    const formats = ["dd\\-mm\\-yyyy", "[$-406]d. mmmm yyyy;@", "hh:mm", "[h]:mm", "#,##0.00\\ \"kr.\"", "[Red]#,##0.00", "\"dags dato\" 0", "d/m/yy\\ h:mm", "mmm\\-yy", "0.00%"];
    const values: Array<[number, string]> = [[46359, "2026-12-03"], [46359, "2026-12-03"], [0.75, "18:00"], [1.0625, "25:30:00"], [1200.5, "1200.5"], [46359, "46359"], [46359, "46359"], [46359.5, "2026-12-03 12:00"], [46359, "2026-12-03"], [0.1234, "12.34%"]];
    const rows = values.map(([v], i) => row(i + 1, num(`A${i + 1}`, v, i + 1))).join("");
    const lines = body((await ok(read("a.xlsx", book([{ name: "A", rows }], { formats })))).text).split("\n").slice(1);
    expect(lines).toEqual(values.map(([, want]) => want));
  });

  it("the first days of 1900, the 1904 system, a time without a date, zero, and an ISO date cell", async () => {
    const at = async (v: string, pr?: string) => body((await ok(read("a.xlsx", book([{ name: "A", rows: row(1, v) }], { pr })))).text).split("\n")[1];
    expect([await at(num("A1", 1, 1)), await at(num("A1", 59, 1)), await at(num("A1", 61, 1))]).toEqual(["1900-01-01", "1900-02-28", "1900-03-01"]);
    expect(await at(num("A1", 44897, 1), 'date1904="1"')).toBe("2026-12-03");
    expect([await at(num("A1", 0.5, 1)), await at(num("A1", 0, 1)), await at(num("A1", -3, 1))]).toEqual(["12:00", "0", "-3"]);
    expect(await at(`<c r="A1" t="d"><v>2026-12-03</v></c>`)).toBe("2026-12-03");
    // Half a second before midnight is midnight, not 24:00 on the day before.
    expect(await at(num("A1", 46358.999999, 1))).toBe("2026-12-03");
  });

  it("numbers keep their decimals and lose floating-point noise", async () => {
    const v = ["0.30000000000000004", "1234567.89", "19.4", "1E-3", "12345678901", "-0.5"];
    expect(body((await ok(read("a.xlsx", book([{ name: "A", rows: row(1, ...v.map((x, i) => num(`${"ABCDEF"[i]}1`, x))) }])))).text).split("\n")[1]).toBe("0.3,1234567.89,19.4,0.001,12345678901,-0.5");
  });

  it("empty rows and columns cost nothing; cells without a reference follow each other", async () => {
    const r = await ok(read("a.xlsx", book([{ name: "A", rows: row(1, str("B1", "x"), str("XFD1", "langt ude")) + `<row r="2"/>` + row(3, `<c r="A3" s="1"/>`) + row(900, str("B900", "y")) }, { name: "B", rows: "<row><c><v>1</v></c><c><v>2</v></c></row>" }])));
    expect(body(r.text)).toBe("## Sheet «A»: 2 rows\nx,langt ude\ny,\n\n## Sheet «B»: 1 row\n1,2");
  });

  it("a prefixed file (<x:row>), hidden rows, a very hidden sheet and a chart sheet", async () => {
    const files = zip({
      "xl/workbook.xml": `<x:workbook><x:sheets><x:sheet name="P" state="veryHidden" r:id="a"/><x:sheet name="Graf" r:id="b"/></x:sheets></x:workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="a" Type="${T}/worksheet" Target="/xl/worksheets/s.xml"/><Relationship Id="b" Type="${T}/chartsheet" Target="chartsheets/c.xml"/></Relationships>`,
      "xl/worksheets/s.xml": `<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1"><x:v>1</x:v></x:c></x:row><x:row r="2" hidden="1"><x:c r="A2"><x:v>2</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      "xl/chartsheets/c.xml": "<chartsheet/>",
    });
    expect(body((await ok(read("a.xlsx", files))).text)).toBe("## Sheet «P» (hidden in Excel): 2 rows\n1\n2\n[1 of the rows are hidden in Excel, e.g. by a filter. They are included above.]\n\n## Sheet «Graf»: 0 rows\n[Not a sheet with cells, e.g. a chart. It is not read.]");
  });

  const long = (n: number) => Array.from({ length: n }, (_, i) => row(i + 1, str(`A${i + 1}`, `linje ${i + 1}`), num(`B${i + 1}`, i))).join("");
  it("a long sheet is cut at a whole row and says how many are missing", async () => {
    const r = await ok(read("a.xlsx", book([{ name: "Lang", rows: long(1000) }]), { maxChars: 2000 }));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(2000);
    const [, lang] = r.text.split("\n\n");
    const shown = lang!.split("\n").filter((l) => l.startsWith("linje"));
    expect(shown.length).toBeGreaterThan(50);
    expect(shown.at(-1)).toBe(`linje ${shown.length},${shown.length - 1}`);
    expect(lang).toContain(`Lang»: 1000 rows`);
    expect(lang).toContain(`only the first ${shown.length} of 1000 rows are shown, ${1000 - shown.length} are missing`);
    expect(lang).toContain("does NOT cover all of it");
  });

  it("a long sheet leaves room for the ones after it, and the budget is kept", async () => {
    const r = await ok(read("a.xlsx", book([{ name: "Lang", rows: long(1000) }, { name: "Kort", rows: long(3) }, { name: "Også lang", rows: long(900) }]), { maxChars: 3000 }));
    expect(r.text.length).toBeLessThanOrEqual(3000);
    const [, lang, kort, last] = r.text.split("\n\n");
    expect(kort).toBe("## Sheet «Kort»: 3 rows\nlinje 1,0\nlinje 2,1\nlinje 3,2");
    const lines = (s: string) => s.split("\n").filter((l) => l.startsWith("linje")).length;
    expect(Math.abs(lines(lang!) - lines(last!))).toBeLessThanOrEqual(2); // two long sheets share evenly
  });

  it("a sheet of 50 000 rows is counted in full and read in a moment", async () => {
    const bytes = book([{ name: "Stor", rows: long(50_000) }]);
    const t0 = performance.now();
    const r = await ok(read("a.xlsx", bytes));
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(r.text).toContain("Stor»: 50000 rows");
    expect(r.text.length).toBeLessThanOrEqual(20_000);
  });

  it("sheets: true gives the rows as data, spelled as in the text, and nothing without it", async () => {
    const r = await ok(read("salg.xlsx", fixture("salg.xlsx"), { sheets: true }));
    expect(r.sheets).toEqual([
      { name: "Salg & køb", hidden: false, rows: [
        ["Værk", "Dato", "Pris", "Rabat", "Solgt", "Note"], ["Høst på Ærø", "2026-12-03", "1200.5", "25%", "TRUE", "olie, 40×50"],
        ["Vinter", "2026-12-24 17:30", "1234567.89", "12.5%", "FALSE", 'sagde "ja" to linjer'], ["Forår", "2027-01-01", "0.3", "0%", "TRUE", ""],
        ["I alt", "", "[no saved result: =SUM(C2:C4)]", "", "", ""],
      ] },
      { name: "Kladde", hidden: true, rows: [["hemmelig", "7"]] }, { name: "Tom", hidden: false, rows: [] },
    ]);
    const plain = await ok(read("salg.xlsx", fixture("salg.xlsx")));
    expect(r.text).toBe(plain.text);
    expect("sheets" in plain).toBe(false);
    expect("sheets" in (await ok(read("oplaeg.pptx", fixture("oplaeg.pptx"), { sheets: true })))).toBe(false);
  });

  it("sheets: true has every row when the text is cut, in the columns the text has", async () => {
    // Column C is used for the first time long after the text has stopped.
    const r = await ok(read("a.xlsx", book([{ name: "Lang", rows: long(1000) + row(1001, str("A1001", "sidst"), num("C1001", 7)) }, { name: "Kort", rows: long(3) }]), { maxChars: 2000, sheets: true }));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(2000);
    const [lang, kort] = r.sheets!;
    expect([lang!.rows.length, kort!.rows.length]).toEqual([1001, 3]);
    expect([lang!.rows[0], lang!.rows[999], lang!.rows[1000]]).toEqual([["linje 1", "0", ""], ["linje 1000", "999", ""], ["sidst", "", "7"]]);
    expect(r.text).toContain("Lang»: 1001 rows\nlinje 1,0,\n");
    expect(r.text).toContain("Kort»: 3 rows\nlinje 1,0\nlinje 2,1\nlinje 3,2");
  });

  it("nothing in any sheet: empty", async () => {
    expect(await read("a.xlsx", book([{ name: "A", rows: "" }]))).toEqual({ ok: false, kind: "xlsx", reason: "empty" });
  });
});

describe("PowerPoint", () => {
  it("a real file: the order it is shown in, titles, text, tables, notes, a hidden slide, what is not read", async () => {
    const r = await ok(read("oplaeg.pptx", fixture("oplaeg.pptx")));
    expect([r.kind, r.truncated]).toEqual(["pptx", false]);
    expect(r.text).toBe([
      "## Slide 1 (hidden)", "Gemt slide", "", "## Slide 2: Åbning på Østerbro", "Den 3. januar", "Smørrebrød & øl", "Notes: Husk nøglen til porten", "",
      "## Slide 3: Priser", "Værk | Pris", "Høst | DKK 1.200,00", "[1 picture and 1 chart or diagram on this slide: not read]",
    ].join("\n"));
  });

  const deck = (slides: string[]) => zip({
    "ppt/presentation.xml": `<p:presentation><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="r${i}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${slides.map((_, i) => `<Relationship Id="r${i}" Type="${T}/slide" Target="slides/slide${i}.xml"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(slides.map((s, i) => [`ppt/slides/slide${i}.xml`, `<p:sld><p:cSld><p:spTree>${s}</p:spTree></p:cSld></p:sld>`])),
  });
  const box = (text: string, ph = "") => `<p:sp>${ph && `<p:nvSpPr><p:nvPr><p:ph type="${ph}"/></p:nvPr></p:nvSpPr>`}<p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

  it("slide numbers, dates and footers are left out; a line break and split text stay together", async () => {
    const r = await ok(read("a.pptx", deck([box("Titel", "ctrTitle") + box("7", "sldNum") + box("fod", "ftr") + `<p:sp><p:txBody><a:p><a:r><a:t>Hø</a:t></a:r><a:r><a:t>st</a:t></a:r><a:br/><a:r><a:t>2026</a:t></a:r></a:p></p:txBody></p:sp>`])));
    expect(r.text).toBe("## Slide 1: Titel\nHøst 2026");
  });

  it("slides that do not fit are named by number", async () => {
    const r = await ok(read("a.pptx", deck(Array.from({ length: 40 }, (_, i) => box(`Slide nummer ${i + 1} ${"x".repeat(80)}`))), { maxChars: 1000 }));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(1000);
    const shown = r.text.match(/^## Slide/gm)!.length;
    expect(shown).toBeGreaterThan(4);
    expect(r.text).toContain(`[CUT: slides ${shown + 1} to 40 are not shown.`);
  });

  it("a deck of pictures only says so instead of answering empty", async () => {
    expect((await ok(read("a.pptx", deck(["<p:pic/><p:pic/>"])))).text).toBe("## Slide 1\n[2 pictures on this slide: not read]");
  });
});

describe("both", () => {
  it("damaged, password-protected or something else: unreadable, never a throw", async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(600).fill(0)]);
    const cut = (f: string) => fixture(f).slice(0, 3000);
    for (const [name, bytes] of [["a.xlsx", ole], ["a.xlsx", cut("salg.xlsx")], ["a.xlsx", fixture("oplaeg.pptx")], ["a.pptx", ole], ["a.pptx", cut("oplaeg.pptx")], ["a.pptx", fixture("salg.xlsx")], ["a.docx", fixture("salg.xlsx")]] as const)
      expect([name, await read(name, bytes)]).toEqual([name, expect.objectContaining({ ok: false, reason: "unreadable" })]);
  });

  it("the cap on unpacking holds for all parts of a file together", async () => {
    // Four sheets of 20 MB each: every one is under the cap, together they are over it.
    const big = `<worksheet><sheetData>${" ".repeat(20 * 1024 * 1024)}</sheetData></worksheet>`;
    const names = ["1", "2", "3", "4"];
    const files = zip({
      "xl/workbook.xml": `<workbook><sheets>${names.map((n) => `<sheet name="${n}" r:id="r${n}"/>`).join("")}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships>${names.map((n) => `<Relationship Id="r${n}" Type="${T}/worksheet" Target="worksheets/${n}.xml"/>`).join("")}</Relationships>`,
      ...Object.fromEntries(names.map((n) => [`xl/worksheets/${n}.xml`, big])),
    });
    expect(await read("a.xlsx", files)).toMatchObject({ ok: false, kind: "xlsx", reason: "too_large" });
  });

  // A small file must not be able to stop the server. Each of these took minutes or all the memory in 0.11.0.
  const quick = async (p: Promise<unknown>) => { const t0 = performance.now(); const r = await p; expect(performance.now() - t0).toBeLessThan(3000); return r; };
  const column = (n: number): string => (n < 26 ? "" : column(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));

  it("few cells spread over many columns: too_large, not a grid of millions of empty cells", async () => {
    const bytes = book([{ name: "A", rows: Array.from({ length: 5000 }, (_, i) => row(i + 1, num(`${column(i)}${i + 1}`, 1))).join("") }]);
    expect(bytes.byteLength).toBeLessThan(100_000);
    for (const sheets of [false, true]) expect(await quick(read("a.xlsx", bytes, { sheets }))).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("one long shared string used again and again: too_large", async () => {
    const strings = `<si><t>${"x".repeat(2_000_000)}</t></si>`, cell = (ref: string) => `<c r="${ref}" t="s"><v>0</v></c>`;
    const down = book([{ name: "A", rows: Array.from({ length: 500 }, (_, i) => row(i + 1, cell(`A${i + 1}`))).join("") }], { strings });
    expect(await quick(read("a.xlsx", down, { sheets: true }))).toMatchObject({ ok: false, reason: "too_large" });
    expect(await quick(read("a.xlsx", down))).toMatchObject({ ok: true, truncated: true });
    const across = book([{ name: "A", rows: row(1, ...Array.from({ length: 500 }, (_, i) => cell(`${column(i)}1`))) }], { strings });
    expect(await quick(read("a.xlsx", across))).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("a cell of spaces, a number format of brackets, and a Word cell of many paragraphs are read at once", async () => {
    expect(await quick(read("a.xlsx", book([{ name: "A", rows: row(1, str("A1", `a${" ".repeat(400_000)}b`)) }])))).toMatchObject({ ok: true });
    expect(await quick(read("a.xlsx", book([{ name: "A", rows: row(1, num("A1", 7, 1)) }], { formats: ["[".repeat(400_000)] })))).toMatchObject({ ok: true });
    const paragraphs = "<w:p><w:r><w:t>ord</w:t></w:r></w:p>".repeat(150_000);
    expect(await quick(read("a.docx", zip({ "word/document.xml": `<w:document><w:body><w:tbl><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl></w:body></w:document>` })))).toMatchObject({ ok: true, truncated: true });
  });

  it("a closing cell tag with no open cell does nothing: the value is neither read nor counted again", async () => {
    const stray = (value: string, n: number) => book([{ name: "A", rows: row(1, str("A1", value) + "</c>".repeat(n), num("B1", 7)) }]);
    expect(body((await ok(quick(read("a.xlsx", stray("x".repeat(1000), 70_000))) as ReturnType<typeof readAttachment>)).text).split("\n")[1]).toBe(`${"x".repeat(1000)},7`);
    expect(body((await ok(quick(read("a.xlsx", stray(" ".repeat(4_000_000), 3000))) as ReturnType<typeof readAttachment>)).text).split("\n")[1]).toBe("7");
    // A self-closed cell is not open either.
    expect(body((await ok(read("a.xlsx", book([{ name: "A", rows: row(1, num("A1", 1), `<c r="B1"/></c>`, num("C1", 3)) }])))).text).split("\n")[1]).toBe("1,3");
  });

  it("types: by MIME type and by name; the old formats stay unsupported", () => {
    const k = (name: string, mime: string) => attachmentKind({ name, mime });
    const X = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", P = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    expect([k("a.xlsx", X), k("a.xlsx", ""), k("a.xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12"), k("a.xlsx", "application/zip"), k("a.xlsx", "application/vnd.ms-excel")]).toEqual(["xlsx", "xlsx", "xlsx", "xlsx", "xlsx"]);
    expect([k("a.pptx", P), k("a.PPTX", "application/octet-stream"), k("a.pptx", "application/zip")]).toEqual(["pptx", "pptx", "pptx"]);
    expect([k("a.xls", "application/vnd.ms-excel"), k("a.ppt", "application/vnd.ms-powerpoint"), k("a.doc", "application/msword"), k("a.xls", ""), k("a.ods", "application/vnd.oasis.opendocument.spreadsheet")]).toEqual([null, null, null, null, null]);
    for (const e of [".xlsx", ".pptx", X, P]) expect(ATTACHMENT_ACCEPT).toContain(e);
  });

  it("the model is told that parts are left out, in the words that fit the file", () => {
    const block = (kind: "xlsx" | "docx") => attachmentsBlock([{ name: `a.${kind}`, result: { ok: true, kind, text: "x", truncated: true } }]);
    expect(block("xlsx")).toContain("a line marked CUT says which");
    expect(block("docx")).toContain("Only the beginning is shown");
  });
});
