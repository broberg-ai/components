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

  it("is live on the owner's yes of 22 Dec 2026 (Board 01a298a8, F110.26): not a draft, no UDKAST mark, da + en", () => {
    for (const locale of ["da", "en"] as const) {
      const d = getDocument({ doc: "sales", locale, facts: HOW });
      expect([locale, d.draft, d.version, d.effectiveFrom, d.stale]).toEqual([locale, false, "2026-12-22.2", "2026-12-22", false]);
      expect(renderHtml(d)).not.toMatch(/UDKAST|DRAFT|legal-draft/);
    }
  });

  it("promises VAT only where VAT is due (owner's sentence, Board 01a29cfa, F110.27) — a new version, so an order with the old text can be told apart", () => {
    const da = getDocument({ doc: "sales", locale: "da", facts: HOW });
    const en = getDocument({ doc: "sales", locale: "en", facts: HOW });
    expect(text(da)).toContain("Alle priser er i danske kroner og inklusive moms, hvor der skal betales moms. Fragt og eventuelle gebyrer vises, før du betaler");
    expect(text(en)).toContain("All prices are in Danish kroner and include VAT where VAT is due. Shipping and any fees are shown before you pay");
    for (const d of [da, en]) expect(text(d)).not.toMatch(/25\s*%/);
    expect(da.version > "2026-12-22" && da.version < "2026-12-23").toBe(true); // versions are compared as strings
  });
});
