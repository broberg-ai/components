// F110.22 — a privacy policy for a site run FOR a customer: the customer is the data controller, WEB HOUSE ApS the
// processor (fdaa #60034/#60042, owner's yes on Decision Board 01a23c8f). Plus a cookie table and a health-data paragraph.
// The load-bearing promise: a product that sets none of the new facts gets the SAME bytes and contentHash as 0.10.1.
import { describe, expect, it } from "vitest";
import { EXAMPLE_FACTS, getDocument, parityProblems, renderHtml, SOURCES, type ProductFacts } from "../src/index";

const LOCALES = ["da", "en"] as const;
const texts = (d: ReturnType<typeof getDocument>) =>
  d.sections.flatMap((s) => s.blocks.flatMap((b) => ("text" in b ? [b.text] : "items" in b ? b.items : [...b.head, ...b.rows.flat()])));
const section = (d: ReturnType<typeof getDocument>, id: string) => d.sections.find((s) => s.id === id)!;

/** @broberg/legal 0.10.1, measured 3/12 2026 from the published sources (git stash of src, same EXAMPLE_FACTS). */
const HASH_0_10_1 = {
  da: { plain: "59a709845b09613b07907ddf09d9a84a16dcc2fa47894aeb255afd8fa23be689", google: "b4131b577e77f2a9a84cf2df21790b8907927b19e398b110abf50c2bcdbb5d68" },
  en: { plain: "cae373de99cb0332699f8975d22ea65c751d49794ef8cb01f3a55ded6617cf1a", google: "12c9729e009668378fd95f7111d7a810c45ca1dcbc1d80852b2aa5d2fe0b6a57" },
};

const CLINIC: ProductFacts = {
  ...EXAMPLE_FACTS,
  id: "clinic-site",
  name: "klinik.example",
  conversationAnalysis: false,
  healthData: true,
  controller: {
    name: "Eksempel Fysio",
    legalName: "Eksempel Fysioterapi ApS",
    cvr: "12345678",
    address: "Testvej 1, 9000 Aalborg",
    email: "privacy@klinik.example",
    phone: "11 22 33 44",
  },
  cookies: [
    { name: "site-gate", purpose: "Husker at du har adgang til siden", duration: "30 dage", necessary: true, provider: "klinik.example" },
    { name: "broberg-consent", purpose: "Husker dit cookie-valg", duration: "12 måneder", necessary: true, provider: "klinik.example" },
    { name: "stats", purpose: "Anonym statistik over besøg", duration: "13 måneder", necessary: false, provider: "Statistik-leverandøren" },
  ],
};

describe("F110.22 — nothing moves for a product that sets none of the new facts", () => {
  for (const locale of LOCALES) {
    it(`${locale}: privacy contentHash is 0.10.1's, with and without the Google statement`, () => {
      expect(getDocument({ doc: "privacy", locale, facts: EXAMPLE_FACTS }).contentHash).toBe(HASH_0_10_1[locale].plain);
      expect(getDocument({ doc: "privacy", locale, facts: { ...EXAMPLE_FACTS, googleApiLimitedUse: true } }).contentHash).toBe(HASH_0_10_1[locale].google);
    });
    it(`${locale}: healthData:false and an empty cookie list change nothing`, () => {
      expect(getDocument({ doc: "privacy", locale, facts: { ...EXAMPLE_FACTS, healthData: false, cookies: [] } }).contentHash).toBe(HASH_0_10_1[locale].plain);
    });
  }
  it("the English translation still follows the current Danish master", () => {
    expect(parityProblems(SOURCES)).toEqual([]);
    expect(getDocument({ doc: "privacy", locale: "en", facts: CLINIC }).stale).toBe(false);
  });
});

describe("F110.22 — controller: the customer decides, WEB HOUSE ApS processes", () => {
  for (const locale of LOCALES) {
    const doc = () => getDocument({ doc: "privacy", locale, facts: CLINIC });
    it(`${locale}: «Dataansvarlig» names the customer with legal name, CVR, address and contact — and not WEB HOUSE as controller`, () => {
      const t = section(doc(), "dataansvarlig").blocks.flatMap((b) => ("text" in b ? [b.text] : []));
      expect(t[0]).toContain("Eksempel Fysioterapi ApS");
      expect(t[0]).toContain("Eksempel Fysio");
      expect(t[0]).toContain("CVR 12345678");
      expect(t[0]).toContain("Testvej 1, 9000 Aalborg");
      expect(t[0]).toContain("privacy@klinik.example");
      expect(t[0]).toContain("11 22 33 44");
      expect(t[0]).not.toContain("Riberhusvej");
      expect(t[1]).toMatch(locale === "da" ? /WEB HOUSE ApS.*databehandler/ : /WEB HOUSE ApS.*data processor/);
    });
    it(`${locale}: rights requests go to the customer, never to legal@broberg.ai`, () => {
      const all = texts(doc());
      expect(all.some((x) => x.includes("legal@broberg.ai"))).toBe(false);
      const rights = section(doc(), "rettigheder").blocks.flatMap((b) => ("text" in b ? [b.text] : []));
      expect(rights.some((x) => x.includes("privacy@klinik.example"))).toBe(true);
    });
  }
  it("da: without a legal name, only the name is used", () => {
    const d = getDocument({ doc: "privacy", locale: "da", facts: { ...CLINIC, controller: { ...CLINIC.controller!, legalName: undefined, phone: undefined } } });
    const first = section(d, "dataansvarlig").blocks[0] as { text: string };
    expect(first.text).toBe("Eksempel Fysio, Testvej 1, 9000 Aalborg, CVR 12345678. Kontakt: privacy@klinik.example.");
  });
});

describe("F110.22 — cookie table", () => {
  for (const locale of LOCALES) {
    it(`${locale}: every cookie is a row, necessary vs optional stated, and optional ones wait for consent`, () => {
      const d = getDocument({ doc: "privacy", locale, facts: CLINIC });
      const table = section(d, "cookies").blocks.find((b) => b.type === "table") as { rows: string[][] };
      expect(table.rows.map((r) => r[0])).toEqual(["site-gate", "broberg-consent", "stats"]);
      expect(table.rows.map((r) => r[4])).toEqual(locale === "da" ? ["Nødvendig", "Nødvendig", "Valgfri"] : ["Necessary", "Necessary", "Optional"]);
      const intro = section(d, "cookies").blocks[0] as { text: string };
      expect(intro.text).toMatch(locale === "da" ? /Valgfrie cookies sættes først, når du har sagt ja/ : /Optional cookies are set only after you say yes/);
      expect(intro.text).not.toContain("broberg-consent, i op til 12 måneder");
    });
    it(`${locale}: the cookie table can shrink to a phone (F110.21)`, () => {
      const html = renderHtml(getDocument({ doc: "privacy", locale, facts: CLINIC }));
      const tags = html.match(/<table[^>]*>/g) ?? [];
      expect(tags.length).toBeGreaterThanOrEqual(5);
      for (const t of tags) expect(t).toMatch(/overflow-wrap:anywhere/);
    });
  }
});

describe("F110.22 — health data (GDPR art. 9)", () => {
  for (const locale of LOCALES) {
    it(`${locale}: healthData:true adds the art. 9 paragraph with the product's name and the explicit-consent basis`, () => {
      const d = getDocument({ doc: "privacy", locale, facts: CLINIC });
      const p = section(d, "oplysninger").blocks.find((b) => b.id === "oplysninger.health") as { text: string } | undefined;
      expect(p?.text).toContain("art. 9");
      expect(p?.text).toContain("klinik.example");
      expect(p?.text).toMatch(locale === "da" ? /stk\. 2, litra a/ : /9\(2\)\(a\)/);
      expect(p?.text).toMatch(locale === "da" ? /CPR-nummer/ : /CPR number/);
    });
    it(`${locale}: healthData:false has no such paragraph`, () => {
      const d = getDocument({ doc: "privacy", locale, facts: { ...CLINIC, healthData: false } });
      expect(section(d, "oplysninger").blocks.some((b) => b.id === "oplysninger.health")).toBe(false);
    });
  }
});
