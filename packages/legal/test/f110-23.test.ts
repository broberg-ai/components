// F110.23 — the DPA in Norwegian (nb) and Swedish (sv) for VN Leker's /no and /se shops (owner's order 10 Dec 2026).
import { describe, expect, it } from "vitest";
import { EXAMPLE_FACTS, PLACEHOLDERS, SOURCES, fillPlaceholders, getDocument, parityProblems, renderText, textHash, type Placeholder } from "../src/index";
import type { DocumentSource } from "../src/types";

const VALUES = Object.fromEntries(PLACEHOLDERS.map((p) => [p, `«${p}» Ålesund Ørebro`])) as Record<Placeholder, string>;
const dpa = (locale: "da" | "en" | "nb" | "sv") => getDocument({ doc: "dpa", locale, facts: EXAMPLE_FACTS });

describe("the dpa in nb and sv", () => {
  it.each(["nb", "sv"] as const)("%s: served in its own language, not stale, with its own contentHash", (locale) => {
    const d = dpa(locale);
    expect(d.locale).toBe(locale);
    expect(d.version).toBe(dpa("da").version);
    expect(d.stale).toBe(false);
    expect(new Set([d.contentHash, dpa("da").contentHash, dpa("en").contentHash]).size).toBe(3);
  });
  it("nb and sv are different texts (not one copied into the other)", () => {
    expect(dpa("nb").contentHash).not.toBe(dpa("sv").contentHash);
    expect(dpa("nb").title).toBe("Databehandleravtale");
    expect(dpa("sv").title).toBe("Personuppgiftsbiträdesavtal");
  });
  it.each(["nb", "sv"] as const)("%s: the same placeholders as the Danish master, in the same order", (locale) => {
    expect(dpa(locale).placeholders).toEqual(dpa("da").placeholders);
  });
  it.each(["nb", "sv"] as const)("%s: says the Danish version prevails, like en", (locale) => {
    const t = renderText(dpa(locale));
    expect(t).toMatch(locale === "nb" ? /Den danske utgaven gjelder ved avvik/ : /Den danska versionen gäller vid avvikelse/);
  });
  it.each(["nb", "sv"] as const)("%s: the filled text and its hash for BID work like da (F110.20)", (locale) => {
    const filled = fillPlaceholders(dpa(locale), VALUES);
    const text = renderText(filled);
    expect(text).not.toMatch(/\{[a-zA-Z.]+\}/);
    for (const p of dpa(locale).placeholders) expect(text).toContain(VALUES[p]);
    expect(textHash(text)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(textHash(text)).not.toBe(textHash(renderText(fillPlaceholders(dpa("da"), VALUES))));
  });
  it.each(["nb", "sv"] as const)("%s: the subprocessor table has its own headings", (locale) => {
    const t = renderText(dpa(locale));
    expect(t).toContain(locale === "nb" ? "Leverandør" : "Leverantör");
  });
});

describe("only the dpa is translated", () => {
  it("terms requested in nb falls back to the Danish master, exactly as before (no Danish passed off as Norwegian)", () => {
    const d = getDocument({ doc: "terms", locale: "nb", facts: EXAMPLE_FACTS });
    expect(d.locale).toBe("da");
    expect(d.contentHash).toBe(getDocument({ doc: "terms", locale: "da", facts: EXAMPLE_FACTS }).contentHash);
  });
});

describe("guards", () => {
  it("parity holds for every translation, nb and sv included", () => {
    expect(parityProblems(SOURCES)).toEqual([]);
  });
  it("RED: an nb dpa missing one block is named by the parity check", () => {
    const nb = SOURCES.find((s) => s.doc === "dpa" && s.locale === "nb")!;
    const broken: DocumentSource = { ...nb, sections: nb.sections.map((s, i) => (i === 3 ? { ...s, blocks: [] } : s)) };
    const problems = parityProblems(SOURCES.map((s) => (s === nb ? broken : s)));
    expect(problems.join("\n")).toMatch(/dpa\.nb/);
  });
  it("every fact an nb or sv document uses has an nb/sv template (else getDocument throws by name)", () => {
    for (const s of SOURCES.filter((x) => x.locale === "nb" || x.locale === "sv")) {
      expect(() => getDocument({ doc: s.doc, locale: s.locale, facts: EXAMPLE_FACTS })).not.toThrow();
    }
  });
});
