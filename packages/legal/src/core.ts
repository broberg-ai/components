import { sha256Hex } from "./sha256.js";
import {
  MASTER_LOCALE,
  PLACEHOLDERS,
  type Block,
  type DocId,
  type DocumentSource,
  type FactKey,
  type LegalDocument,
  type Locale,
  type Placeholder,
  type ControllerFacts,
  type ProductFacts,
  type ResolvedBlock,
} from "./types.js";

/** Canonical JSON (sorted keys, no whitespace) — the input to every hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** F110.14 — the hash of a whole template as the API serves it (its ETag). */
export function templateHash(src: DocumentSource): string {
  return sha256Hex(canonicalJson(src));
}

/** The hash a translation records: the master's AUTHORED content, product-independent. */
export function sourceHash(src: DocumentSource): string {
  return sha256Hex(canonicalJson({ doc: src.doc, version: src.version, sections: src.sections }));
}

const PLACEHOLDER_RE = /\{([a-zA-Z.]+)\}/g;
const KNOWN = new Set<string>(PLACEHOLDERS);

/** Every `{…}` in a text — and a refusal of any name that is not a known merge field. */
export function placeholdersIn(text: string): Placeholder[] {
  const out: Placeholder[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (!KNOWN.has(m[1]!)) throw new Error(`unknown placeholder {${m[1]}} — add it to PLACEHOLDERS deliberately, never ad hoc`);
    out.push(m[1] as Placeholder);
  }
  return out;
}

/** F110.17 — the "modules" document is meaningless without the product's own numbers: refuse, never render a hollow table. */
function moduleFacts(p: ProductFacts) {
  const m = p.modules;
  if (!m) throw new Error(`product "${p.id}" has no module terms facts (ProductFacts.modules) — the "modules" document needs them`);
  const missing = (["operationsFee", "paymentProvider", "payoutCadence", "guidelinesUrl", "complaints", "complaintsResponse"] as const).filter((k) => !m[k]);
  for (const k of ["guidelinesNoticeDays", "warningDeadlineDays", "exportDays"] as const) if (!Number.isInteger(m[k]) || m[k] < 0) missing.push(k as never);
  if (missing.length) throw new Error(`product "${p.id}": module terms facts missing or invalid: ${missing.join(", ")}`);
  const total = m.revenueShare.reduce((s, r) => s + r.percent, 0);
  if (!m.revenueShare.length || Math.abs(total - 100) > 1e-9) throw new Error(`product "${p.id}": revenueShare must add up to 100 %, got ${total}`);
  return m;
}

/** F110.25 — terms of sale without the shop's own payment and delivery facts would be a hollow promise: refuse. */
function salesFacts(p: ProductFacts) {
  const f = p.sales;
  if (!f) throw new Error(`product "${p.id}" has no sales facts (ProductFacts.sales) — the "sales" document needs them`);
  const missing: string[] = [];
  if (!Array.isArray(f.paymentMethods) || !f.paymentMethods.length || f.paymentMethods.some((m) => typeof m !== "string" || !m.trim())) missing.push("paymentMethods");
  if (!Array.isArray(f.delivery) || !f.delivery.length || f.delivery.some((d) => !d || typeof d.method !== "string" || !d.method.trim() || typeof d.price !== "string" || !d.price.trim())) missing.push("delivery");
  if (missing.length) throw new Error(`product "${p.id}": sales facts missing or invalid: ${missing.join(", ")}`);
  return f;
}

/** F110.18 — Google's Limited Use statement. Google's wording, so it stays English in every locale. */
const GOOGLE_USER_DATA_POLICY = "https://developers.google.com/terms/api-services-user-data-policy";
const googleLimitedUse = (name: string) =>
  `${name}'s use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy (${GOOGLE_USER_DATA_POLICY}), including the Limited Use requirements.`;

/** F110.24 — Danish genitive of a name: an apostrophe after s, x or z («House of Wellness'»), otherwise -s («Jams»). */
export const daGenitive = (name: string): string => (/[sxz]$/i.test(name.trim()) ? `${name.trim()}'` : `${name.trim()}s`);

/** F110.24 — one sentence instead of a header-only table when a product lists no subprocessors (yet). */
const NO_SUBPROCESSORS: Record<Locale, string> = {
  da: "Der er ingen databehandlere tilknyttet i øjeblikket.",
  en: "There are no data processors at the moment.",
  nb: "Det er ingen underleverandører knyttet til for øyeblikket.",
  sv: "Det finns inga underbiträden för närvarande.",
};
const subprocessorTable = (locale: Locale, head: string[]) => (p: ProductFacts, id: string): ResolvedBlock[] =>
  p.subprocessors.length === 0
    ? [{ id, type: "p", text: NO_SUBPROCESSORS[locale] }]
    : [{ id, type: "table", head, rows: p.subprocessors.map((s) => [s.name, s.purpose, s.location, s.transfer]) }];

/** Fixed per-locale templates that turn a product fact into blocks. The only route from data to text. */
/** The block's own default paragraph — what a product that does not set the fact gets (F110.22). */
const fallback = (id: string, text: string | undefined): ResolvedBlock[] => (text === undefined ? [] : [{ id, type: "p", text }]);
const contact = (c: ControllerFacts, phoneWord: string) => `${c.email}${c.phone ? `, ${phoneWord} ${c.phone}` : ""}`;
const controllerLine = (c: ControllerFacts, runAs: string) =>
  `${c.legalName && c.legalName !== c.name ? `${c.legalName} (${runAs} ${c.name})` : c.name}, ${c.address}, CVR ${c.cvr}.`;

type FactTemplate = (p: ProductFacts, id: string, text?: string) => ResolvedBlock[];
/** da and en carry every fact; nb and sv (F110.23) only the facts their documents use — a missing one throws, never renders Danish as Norwegian. */
const FACT_TEMPLATES: Record<"da" | "en", Record<FactKey, FactTemplate>> & Record<"nb" | "sv", Partial<Record<FactKey, FactTemplate>>> = {
  da: {
    hosting: (p, id) => [{ id, type: "table", head: ["Hvad", "Hvor"], rows: p.hosting.map((h) => [h.what, h.where]) }],
    dataCategories: (p, id) => [{ id, type: "list", items: p.dataCategories }],
    subprocessors: subprocessorTable("da", ["Leverandør", "Bruges til", "Hvor", "Overførsel"]),
    conversationAnalysis: (p, id) => [
      {
        id,
        type: "p",
        text: p.conversationAnalysis
          ? `${p.name} er omfattet af afsnittet om analyse af samtaler.`
          : `${p.name} er ikke omfattet af afsnittet om analyse af samtaler.`,
      },
    ],
    googleApiLimitedUse: (p, id) =>
      p.googleApiLimitedUse
        ? [
            { id, type: "p", text: `${p.name} henter oplysninger fra Googles API'er. Googles egen erklæring om brugen gælder og står her ordret:` },
            { id: `${id}.statement`, type: "p", text: googleLimitedUse(p.name) },
          ]
        : [],
    controller: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [
            { id, type: "p", text: `${controllerLine(p.controller, "drevet som")} Kontakt: ${contact(p.controller, "tlf.")}.` },
            { id: `${id}.processor`, type: "p", text: `WEB HOUSE ApS, CVR 21221198, driver ${p.name} for ${p.controller.name} og behandler oplysningerne som databehandler — kun efter ${daGenitive(p.controller.name)} instruks. «Vi» i denne politik er ${p.controller.name}.` },
          ],
    rightsContact: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [{ id, type: "p", text: `Du har ret til at gøre indsigelse mod behandling, der sker på grundlag af legitim interesse (GDPR art. 21). Skriv til ${p.controller.email} — også hvis du vil bruge en af de andre rettigheder.` }],
    cookies: (p, id, text) =>
      !p.cookies?.length
        ? fallback(id, text)
        : [
            { id, type: "p", text: "Nødvendige cookies sættes uden samtykke, fordi siden ikke virker uden dem. Valgfrie cookies sættes først, når du har sagt ja i cookie-boksen, og du kan altid ændre dit valg dér." },
            { id: `${id}.table`, type: "table", head: ["Cookie", "Formål", "Sættes af", "Varighed", "Type"], rows: p.cookies.map((c) => [c.name, c.purpose, c.provider, c.duration, c.necessary ? "Nødvendig" : "Valgfri"]) },
          ],
    healthData: (p, id) =>
      !p.healthData
        ? []
        : [{ id, type: "p", text: `Helbredsoplysninger er en særlig kategori af personoplysninger (GDPR art. 9). Skriver du om dit helbred på ${p.name}, fx om symptomer, behandles det kun for at kunne svare dig, på grundlag af dit udtrykkelige samtykke (art. 9, stk. 2, litra a), som du giver ved selv at skrive det. Skriv ikke mere end nødvendigt, og aldrig dit CPR-nummer. Hvad der gemmes, og hvor længe, står i denne politik.` }],
    seller: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [{ id, type: "p", text: `${controllerLine(p.controller, "drevet som")} Kontakt: ${contact(p.controller, "tlf.")}.` }],
    salesPayment: (p, id) => [{ id, type: "list", items: [...salesFacts(p).paymentMethods] }],
    salesDelivery: (p, id) => {
      const f = salesFacts(p);
      return [{ id, type: "table", head: ["Leveringsmåde", "Pris", "Leveringstid"], rows: f.delivery.map((d) => [d.method, d.price, d.time ?? "Oplyses ved bestilling"]) }];
    },
    returnAddress: (p, id, text) => {
      const f = salesFacts(p);
      const line = f.returnAddress ?? p.controller?.address;
      return line ? [{ id, type: "p", text: `Varen sendes retur til: ${line}.` }] : fallback(id, text);
    },
    moduleTerms: (p, id) => {
      const m = moduleFacts(p);
      return [{
        id, type: "table", head: ["Hvad", "Gælder"],
        rows: [
          ...m.revenueShare.map((r) => [`Andel til ${r.party}`, `${r.percent} %`]),
          ["Driftstillæg", m.operationsFee],
          ["Betalingsudbyder", m.paymentProvider],
          ["Udbetaling", m.payoutCadence],
          ["Varsel ved ændrede retningslinjer", `${m.guidelinesNoticeDays} dage`],
          ["Frist ved advarsel", `${m.warningDeadlineDays} dage`],
          ["Retningslinjer", m.guidelinesUrl],
          ["Klage", m.complaints],
          ["Svarfrist på klage", m.complaintsResponse],
          ["Eksport efter fjernelse", `${m.exportDays} dage`],
        ],
      }];
    },
  },
  en: {
    hosting: (p, id) => [{ id, type: "table", head: ["What", "Where"], rows: p.hosting.map((h) => [h.what, h.where]) }],
    dataCategories: (p, id) => [{ id, type: "list", items: p.dataCategories }],
    subprocessors: subprocessorTable("en", ["Vendor", "Used for", "Where", "Transfer"]),
    conversationAnalysis: (p, id) => [
      {
        id,
        type: "p",
        text: p.conversationAnalysis
          ? `${p.name} is covered by the section on conversation analysis.`
          : `${p.name} is not covered by the section on conversation analysis.`,
      },
    ],
    googleApiLimitedUse: (p, id) =>
      p.googleApiLimitedUse
        ? [
            { id, type: "p", text: `${p.name} receives information from Google APIs. Google's own statement on that use applies, verbatim:` },
            { id: `${id}.statement`, type: "p", text: googleLimitedUse(p.name) },
          ]
        : [],
    controller: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [
            { id, type: "p", text: `${controllerLine(p.controller, "operating as")} Contact: ${contact(p.controller, "phone")}.` },
            { id: `${id}.processor`, type: "p", text: `WEB HOUSE ApS, CVR 21221198, runs ${p.name} for ${p.controller.name} and processes the information as a data processor — only on ${p.controller.name}'s instructions. «We» in this policy means ${p.controller.name}.` },
          ],
    rightsContact: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [{ id, type: "p", text: `You have the right to object to processing based on legitimate interest (GDPR art. 21). Write to ${p.controller.email} — also to use any of your other rights.` }],
    cookies: (p, id, text) =>
      !p.cookies?.length
        ? fallback(id, text)
        : [
            { id, type: "p", text: "Necessary cookies are set without consent, because the site does not work without them. Optional cookies are set only after you say yes in the cookie box, and you can change your choice there at any time." },
            { id: `${id}.table`, type: "table", head: ["Cookie", "Purpose", "Set by", "Duration", "Type"], rows: p.cookies.map((c) => [c.name, c.purpose, c.provider, c.duration, c.necessary ? "Necessary" : "Optional"]) },
          ],
    healthData: (p, id) =>
      !p.healthData
        ? []
        : [{ id, type: "p", text: `Health information is a special category of personal data (GDPR art. 9). If you write about your health on ${p.name}, for example symptoms, it is processed only to answer you, based on your explicit consent (art. 9(2)(a)), which you give by writing it yourself. Write no more than needed, and never your CPR number. What is stored, and for how long, is stated in this policy.` }],
    seller: (p, id, text) =>
      !p.controller
        ? fallback(id, text)
        : [{ id, type: "p", text: `${controllerLine(p.controller, "operating as")} Contact: ${contact(p.controller, "phone")}.` }],
    salesPayment: (p, id) => [{ id, type: "list", items: [...salesFacts(p).paymentMethods] }],
    salesDelivery: (p, id) => {
      const f = salesFacts(p);
      return [{ id, type: "table", head: ["Delivery", "Price", "Delivery time"], rows: f.delivery.map((d) => [d.method, d.price, d.time ?? "Stated when you order"]) }];
    },
    returnAddress: (p, id, text) => {
      const f = salesFacts(p);
      const line = f.returnAddress ?? p.controller?.address;
      return line ? [{ id, type: "p", text: `Return the goods to: ${line}.` }] : fallback(id, text);
    },
    moduleTerms: (p, id) => {
      const m = moduleFacts(p);
      return [{
        id, type: "table", head: ["What", "Applies"],
        rows: [
          ...m.revenueShare.map((r) => [`Share to ${r.party}`, `${r.percent} %`]),
          ["Operations surcharge", m.operationsFee],
          ["Payment provider", m.paymentProvider],
          ["Payout", m.payoutCadence],
          ["Notice of changed guidelines", `${m.guidelinesNoticeDays} days`],
          ["Deadline after a warning", `${m.warningDeadlineDays} days`],
          ["Guidelines", m.guidelinesUrl],
          ["Complaints", m.complaints],
          ["Response time on complaints", m.complaintsResponse],
          ["Export after removal", `${m.exportDays} days`],
        ],
      }];
    },
  },
  nb: {
    subprocessors: subprocessorTable("nb", ["Leverandør", "Brukes til", "Hvor", "Overføring"]),
  },
  sv: {
    subprocessors: subprocessorTable("sv", ["Leverantör", "Används till", "Var", "Överföring"]),
  },
};

function resolveBlock(b: Block, locale: Locale, product: ProductFacts): ResolvedBlock[] {
  if (b.type === "facts") {
    const t = FACT_TEMPLATES[locale][b.fact];
    if (!t) throw new Error(`@broberg/legal: no «${b.fact}» template for locale ${locale} — add it before a ${locale} document uses that fact`);
    return t(product, b.id, b.text);
  }
  return [b];
}

/** One line per block: id, type and shape — what a translation must mirror exactly, in order. */
function shape(src: DocumentSource): string[] {
  return src.sections.flatMap((sec) => [
    `section ${sec.id}`,
    ...sec.blocks.map((b) =>
      b.type === "facts" ? `${b.id} facts:${b.fact}`
      : b.type === "list" ? `${b.id} list:${b.items.length} items`
      : b.type === "table" ? `${b.id} table:${b.head.length}x${b.rows.length}`
      : `${b.id} ${b.type}`,
    ),
  ]);
}

/**
 * F110.4 — every translation must have exactly its master's sections and blocks:
 * same ids, same order, same block types, same list/table size. Returns one line per
 * translation that does not (empty = all in parity). A missing, extra or reordered
 * paragraph is a different document, not a translation of this one.
 */
export function parityProblems(sources: DocumentSource[]): string[] {
  const problems: string[] = [];
  for (const t of sources) {
    if (t.locale === MASTER_LOCALE) continue;
    const m = sources.find((s) => s.doc === t.doc && s.locale === MASTER_LOCALE);
    if (!m) { problems.push(`${t.doc}.${t.locale}: no ${MASTER_LOCALE} master`); continue; }
    const want = shape(m), got = shape(t);
    for (let i = 0; i < Math.max(want.length, got.length); i++) {
      if (want[i] !== got[i]) {
        problems.push(`${t.doc}.${t.locale}: at position ${i} the master has «${want[i] ?? "(end)"}», the translation «${got[i] ?? "(end)"}»`);
        break;
      }
    }
  }
  return problems;
}

/**
 * The library a getDocument reads from: every authored document and every product.
 * Built once; the bundled content and tests construct their own.
 */
export function createLibrary(sources: DocumentSource[], products: ProductFacts[]) {
  const byKey = new Map(sources.map((s) => [`${s.doc}:${s.locale}`, s]));
  const byProduct = new Map(products.map((p) => [p.id, p]));
  if (byKey.size !== sources.length) throw new Error("two sources share a doc + locale");

  /** `stale` overrides the computed value — for a template whose master is not in this library (F110.19). */
  function getDocument(opts: { doc: DocId; locale: Locale; product: string; stale?: boolean }): LegalDocument {
    const product = byProduct.get(opts.product);
    if (!product) throw new Error(`unknown product "${opts.product}" — add it to the product registry`);
    const src = byKey.get(`${opts.doc}:${opts.locale}`) ?? byKey.get(`${opts.doc}:${MASTER_LOCALE}`);
    if (!src) throw new Error(`no document "${opts.doc}"`);
    const master = byKey.get(`${opts.doc}:${MASTER_LOCALE}`);
    const stale = opts.stale ?? (src.locale !== MASTER_LOCALE && (!src.translationOf || !master || src.translationOf.sourceHash !== sourceHash(master)));

    const sections = src.sections.map((s) => ({
      id: s.id,
      heading: s.heading,
      blocks: s.blocks.flatMap((b) => resolveBlock(b, src.locale, product)),
    }));
    const texts = sections.flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => ("text" in b ? [b.text] : "items" in b ? b.items : [...b.head, ...b.rows.flat()]))]);
    const placeholders = [...new Set(texts.flatMap(placeholdersIn))].sort();

    const body: Omit<LegalDocument, "contentHash"> = {
      doc: src.doc,
      locale: src.locale,
      product: product.id,
      title: src.title,
      version: src.version,
      effectiveFrom: src.effectiveFrom,
      material: src.material,
      draft: src.draft,
      stale,
      sections,
      placeholders,
    };
    return { ...body, contentHash: sha256Hex(canonicalJson(body)) };
  }

  return { getDocument, products: () => [...byProduct.keys()], sources: () => [...sources] };
}
