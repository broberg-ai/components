// F110.24 — reported by house-of-wellness (intercom 65899) on 0.11.0, privacy/da with controller set (F110.22).
import { describe, expect, it } from "vitest";
import { daGenitive, getDocument, renderText, type ProductFacts } from "../src/index";

// The reporter's exact facts.
const HOW: ProductFacts = {
  id: "x", name: "x.dk", hosting: [{ what: "a", where: "b" }], dataCategories: ["c"], subprocessors: [],
  conversationAnalysis: false, healthData: true,
  controller: { name: "House of Wellness", legalName: "House of Wellness ApS", cvr: "40448012", address: "C.W. Obels Plads 6, 1. sal, 9000 Aalborg", email: "info@house-of-wellness.dk" },
};
const privacyDa = (f: ProductFacts) => renderText(getDocument({ doc: "privacy", locale: "da", facts: f }));

describe("Danish genitive", () => {
  it.each([
    ["House of Wellness", "House of Wellness'"],
    ["Fox", "Fox'"],
    ["Kranz", "Kranz'"],
    ["Klinikken", "Klinikkens"],
    ["Jam", "Jams"],
  ])("%s → %s", (name, want) => expect(daGenitive(name)).toBe(want));
  it("RED on 0.11.0: the controller's genitive is «House of Wellness'», never «Wellnesss»", () => {
    const t = privacyDa(HOW);
    expect(t).toContain("kun efter House of Wellness' instruks");
    expect(t).not.toContain("Wellnesss");
  });
});

describe("an empty subprocessor list", () => {
  it("RED on 0.11.0: renders one sentence, not a header-only table", () => {
    const doc = getDocument({ doc: "privacy", locale: "da", facts: HOW });
    const blocks = doc.sections.flatMap((s) => s.blocks);
    expect(blocks.some((b) => b.type === "table" && b.head?.[0] === "Leverandør" && (b.rows?.length ?? 0) === 0)).toBe(false);
    expect(privacyDa(HOW)).toContain("Der er ingen databehandlere tilknyttet i øjeblikket.");
  });
  it.each([["en", "There are no data processors at the moment."], ["nb", "Det er ingen underleverandører knyttet til for øyeblikket."], ["sv", "Det finns inga underbiträden för närvarande."]] as const)(
    "%s: the same sentence in the dpa's own language",
    (locale, sentence) => {
      expect(renderText(getDocument({ doc: "dpa", locale, facts: HOW }))).toContain(sentence);
    },
  );
  it("a non-empty list still renders the table", () => {
    const withOne = { ...HOW, subprocessors: [{ name: "Fly.io", purpose: "Drift", location: "Stockholm", transfer: "Nej" }] };
    const blocks = getDocument({ doc: "privacy", locale: "da", facts: withOne }).sections.flatMap((s) => s.blocks);
    expect(blocks.some((b) => b.type === "table" && b.head?.[0] === "Leverandør" && b.rows?.length === 1)).toBe(true);
  });
});
