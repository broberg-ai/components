// F110.25 — Handelsbetingelser for webshops. Requested by house-of-wellness #98931.
import { describe, expect, it } from "vitest";
import { DOC_IDS, EXAMPLE_FACTS, SOURCES, getDocument, parityProblems, renderHtml, type LegalDocument, type ProductFacts } from "../src/index";

const text = (d: LegalDocument) =>
  d.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => ("text" in b ? [b.text] : "items" in b ? b.items : [...b.head, ...b.rows.flat()]))]).join("\n");

// House of Wellness' real facts from #98938 (seller as in its privacy facts).
const HOW: ProductFacts = {
  ...EXAMPLE_FACTS,
  id: "house-of-wellness",
  name: "House of Wellness",
  controller: { name: "House of Wellness", legalName: "House of Wellness ApS", cvr: "12345678", address: "Algade 1, 9000 Aalborg", email: "hej@houseofwellness.test", phone: "+45 12 34 56 78" },
  sales: { paymentMethods: ["Gavekort"], delivery: [{ method: "Hent i huset", price: "Gratis", time: "Klar ved disken samme dag" }] },
};

describe("sales (Handelsbetingelser)", () => {
  it("is a document, Danish master with an English translation in parity", () => {
    expect(DOC_IDS).toContain("sales");
    expect(SOURCES.filter((s) => s.doc === "sales").map((s) => s.locale).sort()).toEqual(["da", "en"]);
    expect(parityProblems(SOURCES.filter((s) => s.doc === "sales"))).toEqual([]);
    expect(getDocument({ doc: "sales", locale: "en", facts: HOW }).stale).toBe(false);
  });

  it("names the shop as seller and states its own payment methods and delivery", () => {
    const d = getDocument({ doc: "sales", locale: "da", facts: HOW });
    const t = text(d);
    expect(t).toContain("House of Wellness ApS (drevet som House of Wellness), Algade 1, 9000 Aalborg, CVR 12345678. Kontakt: hej@houseofwellness.test, tlf. +45 12 34 56 78.");
    expect(t).toContain("Gavekort");
    expect(t).toContain("Hent i huset");
    expect(t).toContain("Klar ved disken samme dag");
    expect(t).toContain("Varen sendes retur til: Algade 1, 9000 Aalborg.");
    expect(t).not.toContain("WEB HOUSE ApS");
  });

  it("carries the law: 14-day withdrawal, the model form verbatim, exceptions, 2-year complaints, where to complain — and no ODR link", () => {
    const t = text(getDocument({ doc: "sales", locale: "da", facts: HOW }));
    expect(t).toContain("Du har 14 dages fortrydelsesret efter forbrugeraftaleloven.");
    expect(t).toContain("Jeg/vi (*) meddeler herved, at jeg/vi (*) ønsker at gøre fortrydelsesretten gældende i forbindelse med min/vores (*) købsaftale om følgende varer (*)/levering af følgende tjenesteydelser (*):");
    expect(t).toContain("(*) Det ikke-relevante udstreges.");
    expect(t).toContain("forseglingen er brudt");
    expect(t).toContain("Et gavekort kan fortrydes inden for 14 dage, så længe det ikke er brugt.");
    expect(t).toContain("Du har 2 års reklamationsret efter købeloven.");
    expect(t).toContain("Nævnenes Hus");
    expect(t).toContain("trækkes først, når varen sendes eller er klar til afhentning");
    expect(t).not.toMatch(/ODR|ec\.europa\.eu\/consumers\/odr/i);
  });

  it("without a controller the seller is WEB HOUSE ApS (the fallback), never an empty line", () => {
    const t = text(getDocument({ doc: "sales", locale: "da", facts: EXAMPLE_FACTS }));
    expect(t).toContain("WEB HOUSE ApS, Riberhusvej 9, 9492 Blokhus, CVR 21221198.");
    expect(t).toContain("Varen sendes retur til sælgerens adresse.");
  });

  it("refuses to render without the shop's sales facts — never a hollow text", () => {
    const { sales: _drop, ...noSales } = HOW;
    expect(() => getDocument({ doc: "sales", locale: "da", facts: noSales })).toThrow(/sales facts/);
    expect(() => getDocument({ doc: "sales", locale: "da", facts: { ...HOW, sales: { paymentMethods: [], delivery: HOW.sales!.delivery } } })).toThrow(/paymentMethods/);
    expect(() => getDocument({ doc: "sales", locale: "da", facts: { ...HOW, sales: { paymentMethods: ["Kort"], delivery: [{ method: "", price: "Gratis" }] } } })).toThrow(/delivery/);
  });

  it("every OTHER document is byte-identical whether or not a product sets sales facts", () => {
    const { sales: _drop, ...without } = HOW;
    for (const doc of DOC_IDS.filter((d) => d !== "sales")) for (const locale of ["da", "en"] as const) {
      expect([doc, locale, getDocument({ doc, locale, facts: HOW }).contentHash]).toEqual([doc, locale, getDocument({ doc, locale, facts: without }).contentHash]);
    }
  });

  it("is a DRAFT until the owner decides (F110.25 Board question) — rendered with the marker", () => {
    const d = getDocument({ doc: "sales", locale: "da", facts: HOW });
    expect(d.draft).toBe(true);
    expect(renderHtml(d)).toMatch(/UDKAST|legal-draft/);
  });
});
