// F079.16 / F079.17 — Office files to text: .docx, .xlsx and .pptx are zips with XML in them.
// Internal to ./attachments. No dependency: no unzip library and no XML parser, so no entity expansion.
import type { AttachmentReason, AttachmentSheet } from "./attachments";

export class Refused extends Error {
  constructor(readonly reason: AttachmentReason, message: string) { super(message); }
}

/** What a reader gives. `cut`: something was left out, and the text says what. */
export interface OfficeText { text: string; cut: boolean; sheets?: AttachmentSheet[] }

/** The most one file may unpack to, all its parts together. A long document is a few MB; a zip bomb is not. */
export const MAX_UNPACKED = 64 * 1024 * 1024;
/**
 * The most cells one Excel file may become, empty ones included. A full sheet is under it by the cap above;
 * a few cells spread over 16 000 columns are not, and 50 KB of those took all the server's memory.
 */
const MAX_CELLS = 2_000_000;

// ---- zip --------------------------------------------------------------------------------------------

interface Zip { has(name: string): boolean; read(name: string): Promise<string | null> }

function openZip(b: Uint8Array, what: string): Zip {
  // A password-protected Office file is not a zip but an OLE container, and lands here too.
  if (b[0] !== 0x50 || b[1] !== 0x4b) throw new Refused("unreadable", `not a ${what}: the file is not a zip (password-protected?)`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.byteLength - 22;
  const stop = Math.max(0, end - 0xffff); // a zip comment is at most 64 KB
  while (end >= stop && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop || end < 0) throw new Refused("unreadable", "damaged zip: no central directory");
  const entries = new Map<string, { method: number; packed: number; local: number }>();
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Refused("unreadable", "damaged zip: bad directory entry");
    const nameLength = v.getUint16(at + 28, true);
    entries.set(new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLength)), { method: v.getUint16(at + 10, true), packed: v.getUint32(at + 20, true), local: v.getUint32(at + 42, true) });
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  let left = MAX_UNPACKED;
  return {
    has: (name) => entries.has(name),
    async read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
      const data = b.subarray(start, start + e.packed);
      if (e.method !== 0 && e.method !== 8) throw new Refused("unreadable", `zip method ${e.method} is not supported`);
      const bytes = e.method === 0 ? data : await inflate(data, left);
      left -= bytes.byteLength;
      return new TextDecoder().decode(bytes);
    },
  };
}

/** Unpacks in pieces and stops at the cap. The size a zip states about itself is not trusted. */
async function inflate(data: Uint8Array, max: number): Promise<Uint8Array> {
  const source = new Response(data as unknown as BodyInit).body!;
  const reader = source.pipeThrough(new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Refused("too_large", `the file unpacks to more than ${MAX_UNPACKED} bytes`);
    }
    pieces.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of pieces) { all.set(p, at); at += p.byteLength; }
  return all;
}

/** The part a .rels file points at, by its id. Targets are relative to the part, or absolute from the root. */
async function relations(zip: Zip, part: string): Promise<Map<string, { type: string; target: string }>> {
  const dir = part.slice(0, part.lastIndexOf("/") + 1);
  const out = new Map<string, { type: string; target: string }>();
  scan((await zip.read(`${dir}_rels/${part.slice(dir.length)}.rels`)) ?? "", (name, ending, _self, tag) => {
    if (name !== "Relationship" || ending) return;
    const target = attr(tag, "Target") ?? "";
    const path: string[] = [];
    for (const step of (target[0] === "/" ? target : `/${dir}${target}`).split("/")) if (step === "..") path.pop(); else if (step && step !== ".") path.push(step);
    out.set(attr(tag, "Id") ?? "", { type: (attr(tag, "Type") ?? "").split("/").pop()!, target: path.join("/") });
  });
  return out;
}

// ---- tags -------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) => !s.includes("&") ? s : s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, e: string) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
});

/** One pass over the tags. `onText` gets the raw text before each tag; unescape what you keep. */
function scan(xml: string, onTag: (name: string, ending: boolean, selfClosing: boolean, tag: string) => void, onText?: (raw: string) => void): void {
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    if (open < 0) break;
    if (onText && open > at) onText(xml.slice(at, open));
    const close = xml.indexOf(">", open);
    if (close < 0) break;
    at = close + 1;
    const ending = xml[open + 1] === "/", from = ending ? open + 2 : open + 1;
    let to = from;
    while (to < close) { const c = xml.charCodeAt(to); if (c <= 32 || c === 47) break; to++; }
    onTag(xml.slice(from, to), ending, xml[close - 1] === "/", xml.slice(open + 1, close));
  }
}

const ATTR: Record<string, RegExp> = {};
function attr(tag: string, name: string): string | undefined {
  const m = (ATTR[name] ??= new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)).exec(tag);
  return m ? unescapeXml(m[1] ?? m[2] ?? "") : undefined;
}

// ---- .docx ------------------------------------------------------------------------------------------

/** Left out: text moved away, a paragraph's former style, and Word's fallback copy of a text box (it would come twice). Deleted text is w:delText, never read. */
const SKIPPED = new Set(["w:moveFrom", "w:pPrChange", "mc:Fallback"]);

/** Plain text with a little structure: «# » for headings, «- » for list items, « | » between table cells. */
export async function readDocx(b: Uint8Array): Promise<OfficeText> {
  const xml = await openZip(b, ".docx").read("word/document.xml");
  if (xml === null) throw new Refused("unreadable", "not a .docx: there is no word/document.xml in it");
  let out = "", paragraph = "", prefix = "", inText = false, skip = 0;
  const cells: string[][] = []; // one open row per nested table
  scan(xml, (name, ending, selfClosing, tag) => {
    if (SKIPPED.has(name)) { if (!selfClosing) skip = Math.max(0, skip + (ending ? -1 : 1)); return; }
    if (skip) return;
    if (name === "w:t") inText = !ending && !selfClosing;
    else if (name === "w:tab" && !ending && paragraph) paragraph += "\t"; // a tab STOP sits in w:pPr, before any text
    else if ((name === "w:br" || name === "w:cr") && !ending) paragraph += "\n";
    else if (name === "w:pStyle") {
      const level = /^(?:Heading|Overskrift)\s?([1-6])$/i.exec(attr(tag, "w:val") ?? "")?.[1];
      if (level) prefix = `${"#".repeat(Number(level))} `;
    } else if (name === "w:numPr" && !ending && !prefix) prefix = "- ";
    else if (name === "w:numId" && prefix === "- " && attr(tag, "w:val") === "0") prefix = ""; // 0 = «no list» on this paragraph
    else if (name === "w:tr" && !selfClosing) {
      if (!ending) cells.push([]);
      else {
        const row = (cells.pop() ?? []).map((c) => c.trim()).join(" | ");
        if (cells.length) addToCell(cells, row); else out += `${row}\n`;
      }
    } else if (name === "w:tc" && !ending && !selfClosing) cells.at(-1)?.push("");
    else if (name === "w:tbl" && ending && !cells.length) out += "\n";
    else if (name === "w:p" && (ending || selfClosing)) {
      const line = paragraph.trim() ? prefix + paragraph.trim() : "";
      if (cells.length) addToCell(cells, line.replace(/\n/g, " ")); else out += `${line}\n${prefix === "- " ? "" : "\n"}`;
      paragraph = ""; prefix = "";
    }
  }, (raw) => { if (inText && !skip) paragraph += unescapeXml(raw); });
  return { text: out.replace(/\n{3,}/g, "\n\n"), cut: false };
}

function addToCell(rows: string[][], text: string) {
  const row = rows.at(-1);
  if (row?.length && text) row[row.length - 1] += ` ${text}`; // trimmed when the row ends, not once per paragraph
}

// ---- .xlsx ------------------------------------------------------------------------------------------

/** Some writers put a namespace prefix on every tag (<x:row>). */
const local = (name: string) => name.slice(name.indexOf(":") + 1);

type Format = "number" | "percent" | "date" | "datetime" | "time" | "duration";

/** What a number format makes of a number. The codes are the same in every language's Excel. */
function formatOf(id: number, code: string | undefined): Format {
  if (code === undefined) {
    if (id === 9 || id === 10) return "percent";
    if (id === 22) return "datetime";
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 54) || id === 57 || id === 58) return "date";
    if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || id === 45 || id === 47 || id === 55 || id === 56) return "time";
    return id === 46 ? "duration" : "number";
  }
  if (/\[(?:h+|m+|s+)\]/i.test(code)) return "duration";
  // Only the first section, without quoted text, escaped characters, and [colour], [condition] or [$currency].
  const c = code.slice(0, 255).replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g, "").split(";")[0]!.toLowerCase();
  if (c.includes("%")) return "percent";
  const day = /[yd]|mmm/.test(c), clock = /[hs]/.test(c);
  return day ? (clock ? "datetime" : "date") : clock ? "time" : "number";
}

const two = (n: number) => String(n).padStart(2, "0");

/** The saved value of a number cell as text. */
function numberText(raw: string, format: Format, from1904: boolean): string {
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n)) return raw;
  // Excel shows 15 digits. The file can hold 0.30000000000000004.
  if (format === "number") return String(Number(n.toPrecision(15)));
  if (format === "percent") return `${Number((n * 100).toPrecision(15))}%`;
  const seconds = Math.round(n * 86400);
  if (format === "duration") return `${seconds < 0 ? "-" : ""}${Math.floor(Math.abs(seconds) / 3600)}:${two(Math.floor(Math.abs(seconds) / 60) % 60)}:${two(Math.abs(seconds) % 60)}`;
  if (n < 0 || (n === 0 && format !== "time")) return String(n); // no such date; Excel shows #### or 00-01-1900
  // Excel counts from 1 January 1900 and believes that year had a 29 February.
  const days = Math.floor(seconds / 86400) + (from1904 ? 1462 : n < 60 ? 1 : 0);
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86400_000);
  if (Number.isNaN(d.getTime())) return raw;
  const s = seconds % 86400;
  const clock = `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}${s % 60 ? `:${two(s % 60)}` : ""}`;
  if (n < 1) return clock;
  const date = d.toISOString().slice(0, 10);
  // A date format can hide a time that is there. It is shown: two rows that look equal may not be.
  return s || format === "datetime" ? `${date} ${clock}` : date;
}

const csv = (s: string) => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;

/** Excel writes a character XML does not allow as _x000D_, and a real «_x000D_» as _x005F_x000D_. */
const unescapeCell = (s: string) => !s.includes("_x") ? s : s.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** One line, whatever is in the cell. Split and joined: a pattern for it is slow on a long run of spaces. */
const oneLine = (s: string) => (/[\r\n]/.test(s) ? s.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).join(" ") : s.trim());

/** "BC12" → 54 (from 0). */
function columnOf(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n - 1;
}

interface Sheet { title: string; rows: string[]; cells: string[][]; total: number; hiddenRows: number; notes: string[] }

/**
 * Every sheet as CSV under its name. The budget is shared, so one long sheet does not hide the others.
 * `withSheets`: also every row as data, whatever the budget.
 */
export async function readXlsx(b: Uint8Array, maxChars: number, withSheets = false): Promise<OfficeText> {
  const zip = openZip(b, ".xlsx");
  const book = await zip.read("xl/workbook.xml");
  if (book === null) throw new Refused("unreadable", "not an .xlsx: there is no xl/workbook.xml in it");
  const tabs: Array<{ name: string; hidden: boolean; id: string }> = [];
  let from1904 = false;
  scan(book, (name, ending, _self, tag) => {
    if (ending) return;
    if (local(name) === "workbookPr") from1904 = /^(1|true)$/.test(attr(tag, "date1904") ?? "");
    else if (local(name) === "sheet") tabs.push({ name: attr(tag, "name") ?? "", hidden: /hidden/i.test(attr(tag, "state") ?? ""), id: attr(tag, "[\\w]+:id") ?? "" });
  });
  const parts = await relations(zip, "xl/workbook.xml");
  const pathOf = (type: string) => [...parts.values()].find((p) => p.type === type)?.target;
  const strings = sharedStrings((await zip.read(pathOf("sharedStrings") ?? "")) ?? "");
  const formats = cellFormats((await zip.read(pathOf("styles") ?? "")) ?? "");

  const sheets: Sheet[] = [];
  const room: Room = { cells: MAX_CELLS, chars: MAX_UNPACKED };
  for (const tab of tabs) {
    const part = parts.get(tab.id);
    const xml = part?.type === "worksheet" ? await zip.read(part.target) : null;
    const title = `## Sheet «${tab.name}»${tab.hidden ? " (hidden in Excel)" : ""}`;
    sheets.push(xml === null ? { title, rows: [], cells: [], total: 0, hiddenRows: 0, notes: ["[Not a sheet with cells, e.g. a chart. It is not read.]"] } : { title, ...readSheet(xml, strings, formats, from1904, maxChars, withSheets, room) });
  }
  if (!sheets.some((s) => s.total)) return { text: "", cut: false };

  const head = "Numbers have a point as decimal separator. Dates are YYYY-MM-DD. Formulas show their saved result.";
  // Headings and notes come first out of the budget; what is left is shared, and a short sheet passes its rest on.
  const notice = 220;
  let left = maxChars - head.length - sheets.reduce((n, s) => n + s.title.length + notice + s.notes.join("").length, 0);
  const share = new Map<Sheet, number>();
  const size = (s: Sheet) => (s.rows.length < s.total ? Infinity : s.rows.reduce((n, r) => n + r.length + 1, 0));
  [...sheets].sort((x, y) => size(x) - size(y)).forEach((s, i) => {
    const mine = Math.max(0, Math.min(size(s), Math.floor(left / (sheets.length - i))));
    share.set(s, mine); left -= mine;
  });

  let cut = false;
  const out = sheets.map((s) => {
    let room = share.get(s)!, shown = 0;
    while (shown < s.rows.length && s.rows[shown]!.length + 1 <= room) room -= s.rows[shown++]!.length + 1;
    const missing = s.total - shown;
    if (missing) cut = true;
    return [
      `${s.title}: ${s.total} ${s.total === 1 ? "row" : "rows"}`,
      ...s.rows.slice(0, shown),
      ...(missing ? [`[CUT: only the first ${shown} of ${s.total} rows are shown, ${missing} are missing. A sum, count, highest or lowest from this sheet does NOT cover all of it: say so.]`] : []),
      ...(s.hiddenRows ? [`[${s.hiddenRows} of the rows are hidden in Excel, e.g. by a filter. They are included above.]`] : []),
      ...s.notes,
    ].join("\n");
  });
  return {
    text: [head, ...out].join("\n\n"), cut,
    ...(withSheets ? { sheets: sheets.map((s, i) => ({ name: tabs[i]!.name, hidden: tabs[i]!.hidden, rows: s.cells })) } : {}),
  };
}

/** What is left for the whole file. One shared string can stand in a million cells, so characters are counted per cell. */
interface Room { cells: number; chars: number }

/** Rows with something in them. `all`: every row, not only what the text has room for. Only columns that are used, so a lone cell far to the right costs nothing. */
function readSheet(xml: string, strings: string[], formats: Format[], from1904: boolean, maxChars: number, all: boolean, room: Room): Omit<Sheet, "title"> {
  const kept: Array<Map<number, string>> = [];
  const used = new Set<number>();
  const merged: string[] = [];
  let total = 0, hiddenRows = 0, size = 0, rowSize = 0;
  let row = new Map<number, string>(), rowHidden = false, column = -1, type = "", style = 0;
  let open = false, value = "", formula: string | null = null, into: "v" | "f" | "t" | null = null, phonetic = false, hasValue = false;
  const endCell = () => {
    // A cell ends once. A closing tag with no open cell would work on the same value again, as often as the file says.
    if (!open) return;
    open = false;
    let text = "";
    if (type === "s") text = strings[Number(value)] ?? "";
    else if (type === "b") text = value === "1" ? "TRUE" : value === "0" ? "FALSE" : "";
    else if (type === "" || type === "n") text = hasValue ? numberText(value, formats[style] ?? "number", from1904) : "";
    else text = oneLine(unescapeCell(value)); // inlineStr, str (a formula's text), e (an error), d (an ISO date)
    // A formula whose result is empty text is saved as t="str" with nothing in it. That is a result.
    if (formula !== null && !hasValue && type !== "str") text = `[no saved result${formula ? `: =${oneLine(formula)}` : ""}]`;
    if (!text) return;
    row.set(column, text);
    rowSize += text.length + 1;
    if (rowSize > room.chars) throw new Refused("too_large", `the cells hold more than ${MAX_UNPACKED} characters`);
  };
  scan(xml, (full, ending, selfClosing, tag) => {
    const name = local(full);
    if (name === "c") {
      if (!ending) {
        const ref = attr(tag, "r");
        column = ref ? columnOf(ref) : column + 1;
        type = attr(tag, "t") ?? ""; style = Number(attr(tag, "s") ?? 0);
        value = ""; formula = null; hasValue = false; open = !selfClosing;
      } else endCell();
    } else if (name === "v") into = ending || selfClosing ? null : "v";
    else if (name === "f") { if (!ending) formula ??= ""; into = ending || selfClosing ? null : "f"; }
    else if (name === "rPh") phonetic = !ending && !selfClosing;
    else if (name === "t") into = ending || selfClosing || phonetic ? null : "t";
    else if (name === "row") {
      if (!ending) { row = new Map(); rowSize = 0; column = -1; rowHidden = /^(1|true)$/.test(attr(tag, "hidden") ?? ""); }
      else if (row.size) {
        total++;
        if (rowHidden) hiddenRows++;
        // Past the budget rows are only counted. A sheet of 100 000 rows is not kept in memory for 200 of them.
        if (all || size <= maxChars) {
          kept.push(row); size += rowSize; room.chars -= rowSize;
          for (const c of row.keys()) used.add(c);
          if (kept.length * used.size > room.cells) throw new Refused("too_large", `the sheets have more than ${MAX_CELLS} cells, empty ones included`);
        }
      }
    } else if (name === "mergeCell" && !ending) merged.push(attr(tag, "ref") ?? "");
  }, (raw) => {
    if (into === "f") formula += unescapeXml(raw);
    else if (into) { value += unescapeXml(raw); hasValue = true; }
  });
  const columns = [...used].sort((x, y) => x - y);
  const cells = kept.map((r) => columns.map((c) => r.get(c) ?? ""));
  room.cells -= kept.length * used.size;
  const rows: string[] = [];
  for (let i = 0, length = 0; i < cells.length && length <= maxChars; i++) length += rows[rows.push(cells[i]!.map(csv).join(",")) - 1]!.length + 1;
  const notes = merged.length ? [`[Merged cells, where the value stands in the first: ${merged.slice(0, 15).join(", ")}${merged.length > 15 ? ` and ${merged.length - 15} more` : ""}]`] : [];
  return { rows, cells, total, hiddenRows, notes };
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  let text = "", inText = false, phonetic = false;
  scan(xml, (full, ending, selfClosing) => {
    const name = local(full);
    if (name === "si") { if (ending || selfClosing) out.push(oneLine(unescapeCell(text))); text = ""; }
    else if (name === "rPh") phonetic = !ending && !selfClosing;
    else if (name === "t") inText = !ending && !selfClosing && !phonetic;
  }, (raw) => { if (inText) text += unescapeXml(raw); });
  return out;
}

/** The format of each cell style, by the number a cell carries in `s`. */
function cellFormats(xml: string): Format[] {
  const codes = new Map<number, string>(), out: Format[] = [];
  let inCells = false;
  scan(xml, (full, ending, selfClosing, tag) => {
    const name = local(full);
    if (name === "numFmt" && !ending) codes.set(Number(attr(tag, "numFmtId")), attr(tag, "formatCode") ?? "");
    else if (name === "cellXfs") inCells = !ending && !selfClosing;
    else if (name === "xf" && inCells && !ending) { const id = Number(attr(tag, "numFmtId") ?? 0); out.push(formatOf(id, codes.get(id))); }
  });
  return out;
}

// ---- .pptx ------------------------------------------------------------------------------------------

/** Slide for slide in the order they are shown, with notes. */
export async function readPptx(b: Uint8Array, maxChars: number): Promise<OfficeText> {
  const zip = openZip(b, ".pptx");
  const deck = await zip.read("ppt/presentation.xml");
  if (deck === null) throw new Refused("unreadable", "not a .pptx: there is no ppt/presentation.xml in it");
  const order: string[] = [];
  scan(deck, (name, ending, _self, tag) => { if (name === "p:sldId" && !ending) order.push(attr(tag, "r:id") ?? ""); });
  const parts = await relations(zip, "ppt/presentation.xml");
  let text = "", shown = 0;
  for (const id of order) {
    const path = parts.get(id)?.target;
    const xml = path ? await zip.read(path) : null;
    if (!path || xml === null) throw new Refused("unreadable", "damaged .pptx: a slide is missing");
    const slide = slideText(xml);
    const notesPath = [...(await relations(zip, path)).values()].find((r) => r.type === "notesSlide")?.target;
    const notes = notesPath ? slideText((await zip.read(notesPath)) ?? "", true).body : "";
    const seen = [[slide.pictures, "picture"], [slide.charts, "chart or diagram"]] as const;
    const unread = seen.filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? "" : "s"}`).join(" and ");
    const block = [
      `## Slide ${shown + 1}${slide.title ? `: ${slide.title}` : ""}${slide.hidden ? " (hidden)" : ""}`,
      slide.body,
      unread && `[${unread} on this slide: not read]`,
      notes && `Notes: ${notes}`,
    ].filter(Boolean).join("\n");
    // 120: room for the line that says what is missing.
    if (text.length + block.length + 120 > maxChars && shown > 0) {
      return { text: `${text}[CUT: slides ${shown + 1} to ${order.length} are not shown. Say so if the answer may be there.]`, cut: true };
    }
    text += `${block}\n\n`;
    shown++;
  }
  return { text, cut: false };
}

/** Placeholders that repeat on every slide and say nothing about it. */
const FURNITURE = new Set(["sldNum", "dt", "ftr", "hdr", "sldImg"]);

/** `onlyBody`: a notes page, where just the notes themselves count. */
function slideText(xml: string, onlyBody = false): { title: string; body: string; hidden: boolean; pictures: number; charts: number } {
  const lines: string[] = [];
  let title = "", hidden = false, pictures = 0, charts = 0;
  let kind = "", shape: string[] = [], line = "", inText = false, skip = 0, cells: string[] | null = null;
  scan(xml, (name, ending, selfClosing, tag) => {
    if (name === "mc:Fallback") { if (!selfClosing) skip = Math.max(0, skip + (ending ? -1 : 1)); return; }
    if (skip) return;
    if (name === "a:t") inText = !ending && !selfClosing;
    else if (name === "p:sld") hidden ||= !ending && /^(0|false)$/.test(attr(tag, "show") ?? "");
    else if (name === "p:sp") {
      if (!ending) { kind = ""; shape = []; }
      else if ((kind === "title" || kind === "ctrTitle") && !title) title = shape.join(" ");
      else if (onlyBody ? kind === "body" : !FURNITURE.has(kind)) lines.push(...shape);
      if (ending) shape = [];
    } else if (name === "p:ph") kind = attr(tag, "type") ?? "content";
    else if (name === "p:pic" && !ending) pictures++;
    else if ((name === "c:chart" || name === "cx:chart" || name === "dgm:relIds") && !ending) charts++;
    else if (name === "a:br" && !ending) line += " ";
    else if (name === "a:tr") { if (!ending) cells = []; else { lines.push((cells ?? []).map((c) => c.trim()).join(" | ")); cells = null; } }
    else if (name === "a:tc" && !ending) cells?.push("");
    else if (name === "a:p" && (ending || selfClosing)) {
      const t = line.trim();
      line = "";
      if (cells?.length) cells[cells.length - 1] += ` ${t}`; else if (t) shape.push(t);
    }
  }, (raw) => { if (inText && !skip) line += unescapeXml(raw); });
  return { title, body: lines.join("\n"), hidden, pictures, charts };
}
