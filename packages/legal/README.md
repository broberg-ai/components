# @broberg/legal

**Status: 0.8.0. The five general documents are v1.0, approved by the owner's lawyer (2/11 2026): `draft: false`, version and «gælder fra» 2026-11-02. The sixth, `modules` (0.8.0), is the owner's own text decision of 5/11 2026 and was deliberately NOT sent to a lawyer.**

One set of legal documents for every broberg.ai product: `terms`, `privacy`, `trust`, `dpa` and
`support`. The text is the same everywhere. Danish is the master and prevails; English sits beside it.
**components writes the text; each product fills in its OWN facts and shows the documents on its OWN
site.** legal.broberg.ai is an API, not a website: anything there that is not the API sends visitors
to broberg.ai.

---

## MUST: how a product shows its legal documents

Every product with a visible service shows these documents and never writes its own (owner decision
D-7effa0). This is a fixed onboarding step for every new project (the TERMS/GDPR card). Six steps:

### 1. Write your product's facts, once, in YOUR repo

The texts have open slots (`facts` blocks) for what differs per product. You fill them with a
`ProductFacts` object kept in your own repo, for example `legal/facts.ts`:

```ts
import type { ProductFacts } from "@broberg/legal";

export const FACTS: ProductFacts = {
  id: "jam",                       // your product id: lower-case, stable
  name: "Jam",                     // the name users know
  hosting: [                       // where data is stored and processed
    { what: "Appen", where: "Stockholm, Sverige (EU)" },
    { what: "Databasen", where: "Amsterdam, Holland (EU)" },
  ],
  dataCategories: [                // what personal data you hold
    "Navn, e-mail og profilbillede fra login",
    "Dit indhold, som du selv gemmer",
  ],
  subprocessors: [                 // every vendor that touches personal data
    { name: "Fly.io", purpose: "Drift af app og database", location: "Sverige og Holland", transfer: "Databehandleraftale med EU-standardkontrakter" },
  ],
  conversationAnalysis: true,      // does the four-part conversation analysis apply?
  healthData: false,               // health data (GDPR art. 9)? physio apps: read docs/guides/health-data-physio.md
};
```

- List only facts that are TRUE today. If you are unsure, leave it out and ask; never guess.
- Facts are data, never prose. Do not type a vendor name or an exception into the text. The package
  turns your facts into tables and sentences through fixed templates.
- The facts change when your product changes (a new vendor, a new region). Update the file in the
  same change.
- **Prove your facts with a test (recommended; jam does this):** for every vendor in `subprocessors`,
  require evidence in your code, such as an import (`/mistral/i`), an env key (`R2_ACCESS_KEY_ID`) or
  `primary_region` in fly.toml. Then the facts cannot promise a vendor you do not use, and adding a new
  integration fails the test until the facts file says so too.

#### A site you run FOR a customer — the customer is the data controller (0.11.0, F110.22)

On a customer's site (for example a clinic's website) the customer decides over the data and WEB HOUSE ApS
only processes it. Say so with `controller`; the privacy policy then names the customer as controller, names
WEB HOUSE ApS as data processor, and sends rights requests to the customer's address. Add `cookies` to list the
site's cookies in a table. Applies to the privacy policy only.

```ts
export const FACTS: ProductFacts = {
  // …the fields above…
  controller: {
    name: "Klinikken",                         // the name people know
    legalName: "Klinikken ApS",                // registered name, when different
    cvr: "12345678",
    address: "Vejen 1, 9000 Aalborg",
    email: "privatliv@klinikken.dk",           // where rights requests go
    phone: "11 22 33 44",                      // optional
  },
  cookies: [
    { name: "broberg-consent", purpose: "Husker dit cookie-valg", duration: "12 måneder", necessary: true, provider: "klinikken.dk" },
    { name: "_stats", purpose: "Statistik over besøg", duration: "13 måneder", necessary: false, provider: "Statistik-leverandøren" },
  ],
  healthData: true,                            // adds the GDPR art. 9 paragraph (explicit consent by writing it)
};
```

- Without `controller` and `cookies`, and with `healthData: false`, the privacy policy is byte-identical to 0.10.1
  (same contentHash) — nobody else is affected.
- `healthData: true` adds a paragraph on health information (art. 9) under «Hvilke oplysninger vi behandler».
  Since 0.11.0 this applies to every product that sets it, not only customer sites.
- List only cookies the site really sets; optional ones must wait for a yes in `@broberg/consent-cookie`.

### 2. Get the texts: the npm package (recommended for JS/TS)

```ts
import { getDocument, renderHtml } from "@broberg/legal";   // pin an exact version
import { FACTS } from "./legal/facts";

const doc = getDocument({ doc: "privacy", locale: "da", facts: FACTS });
doc.title; doc.version; doc.effectiveFrom; doc.draft; doc.contentHash;
renderHtml(doc);   // semantic HTML with data-legal-id on every section and block; style it yourself
// (0.10.1) every <table> carries style="overflow-wrap:anywhere;hyphens:auto" so a table can shrink to a 393 px phone however
// much cell padding you add — measured: without it a 4-column table was 450 px wide and the page scrolled sideways.
// Your own CSS can override it.
```

**What every legal page MUST carry (checked daily, F110.11):** the element that holds the document
has `data-legal-doc="<terms|privacy|trust|dpa|support>"` AND `data-legal-version="<version>"`, and
every paragraph keeps its `data-legal-id` with the text verbatim. `renderHtml` does all three; if you
render the blocks yourself, keep them. Style and layout are yours. `scripts/check-legal-pages.mjs`
fetches your pages and goes red — naming you — on a missing page, a missing marker, an old version
or an edited paragraph.

The texts ship **inside** the package, so your site needs no network for them and cannot lose them
when legal.broberg.ai is down. New texts reach you as a new package version; components sends a
release report saying whether the wording changed.

**Want new texts without redeploying? (recommended for a running server; ported from jam)**

```ts
import { createLegalCache } from "@broberg/legal";
const legal = createLegalCache({ facts: FACTS });     // once, at start
const doc = legal.get("privacy", "da");                // on every page view: never waits, never fails
```

`get` answers at once from the latest good template, starting with the one bundled in the package.
At most once a day per document it checks the API in the background (`If-None-Match`). It swaps in
a newer template only if that template verifies AND resolves with your facts. Any failure keeps
the old one. The cache lives in memory, so a restart starts again from the bundled texts.

### 3. Or get them over HTTP (any stack)

```
GET https://legal.broberg.ai/v1/documents              → { documents: [{ doc, locale, version, effectiveFrom, draft, hash }] }
GET https://legal.broberg.ai/v1/{doc}.{da|en}.json     → the template: sections with facts slots open, + version, draft, stale, hash
```

Fill the slots with your facts: in JS/TS, `resolveTemplate(template, FACTS)` from this package. In
another language, render each `facts` block like this: `hosting` is a table (What | Where);
`dataCategories` is a list; `subprocessors` is a table (Vendor | Used for | Where | Transfer);
`conversationAnalysis` is one sentence saying whether your product is covered by the section on
conversation analysis. Since 0.6.0 all five documents exist in English (`locale: "en"`), block for
block the same as the Danish — same ids, same order — so a link or a diff addresses the same paragraph
in both languages. `stale: true` means the English text is older than the Danish one, so show the
Danish one or a notice. The Danish version prevails if the two differ (stated in the documents
themselves). `parityProblems(sources)` is the check that keeps every translation in step.

**Norwegian and Swedish (0.12.0, F110.23): the data processing agreement only.** `getDocument({ doc: "dpa", locale: "nb" | "sv" })`
and `GET /v1/dpa.nb.json` / `/v1/dpa.sv.json` return «Databehandleravtale» / «Personuppgiftsbiträdesavtal» — same version
id as the Danish master, block for block, the same placeholders (`{customer.cvr}` reads «org.nr.» in the prose), and their own
`contentHash`. Any other document requested in `nb` or `sv` falls back to the Danish master (`locale: "da"` in the answer) —
show it as Danish, never label it Norwegian or Swedish.

### 4. Cache: keep your own copy, and only fetch a new edition when there is one (HTTP route)

Your terms page must never go down because legal.broberg.ai is down or being updated.

1. **Keep a snapshot in your repo or build** (`legal/snapshot/{doc}.{locale}.json`, the templates as
   fetched). Your pages render from the snapshot. They never call the API on a page view.
2. **Check for a new edition at most once a day:** `GET /v1/documents` and compare each `hash` with
   your snapshot's. Same hash means there is nothing to do.
3. **Only when a hash changed:** fetch that template and check it: in JS/TS with `verifyTemplate(t)`,
   and its `hash` must equal the one in the list. Then replace the snapshot file in one step (write to
   a temp file, then rename). **Trap:** the hash covers the template WITHOUT the response's own
   `stale` and `hash` fields. Recomputing it over the whole response never matches. Without the
   package: drop those two fields, then take sha256 of the canonical JSON (keys sorted, no spaces).
4. **If anything fails** (timeout, 5xx, a check fails), keep the old snapshot, log it, and try again
   tomorrow. Never empty a page because a fetch failed.
5. Every answer carries an `ETag` and `cache-control: public, max-age=86400`. A request with
   `If-None-Match: "<hash>"` answers an empty `304` when nothing changed.

The service runs cold: the first call after a quiet spell takes a second or two. That is fine for a
daily check and one more reason never to call it on a page view.

### 5. Show the documents on YOUR site

- One page per document on your own domain, for example `/vilkaar`, `/privatliv`, `/tillid`.
  `dpa` and `support` belong in customer contracts (Contract Manager fills `{customer.name}` and the
  other placeholders); a public site shows `terms`, `privacy` and `trust`.
- Style and re-flow freely. **Never edit the text.** Drawing the blocks (`p`, `note`, `list`,
  `table`) yourself in your own design instead of using `renderHtml` is fully fine, as long as the
  text is verbatim. `renderHtml` is a convenience, not a requirement.
- Show the version and the «gælder fra» date (`version`, `effectiveFrom`). While `draft` is true, show
  the «UDKAST» marker (`renderHtml` does it for you).
- Link all of them in your footer. **Never link users to legal.broberg.ai**; it redirects to broberg.ai.
- **A site you run FOR a customer (`controller` set, e.g. a clinic's website) shows `privacy` only** —
  with the customer as controller and the `cookies` table. Not `terms`, `trust`, `dpa` or `support`:
  those are WEB HOUSE ApS's own texts to its customers («vi» is WEB HOUSE, and `trust` is not
  controller-aware), so on the clinic's site they would speak for the wrong party to the clinic's
  visitors. Footer: privacy + the cookie settings link. (Answered for fdaa, 18 Dec 2026.)

### 6. Acceptance and consent: always «Samtykke» in BID

**Every app with login stores BOTH terms acceptances AND GDPR consents in BID («Samtykke» /
«Consent» on the BID account), and nowhere else** (owner's rule, 1/11 2026; components F110.6). Withdrawing a consent
also goes through BID. Never keep your own table for either.

- **Terms** are accepted at sign-up with an **unticked** «Jeg accepterer vilkårene» checkbox. Your
  app SERVER records it in BID with the user's access token:
  `POST /api/app/terms-acceptance { doc: "terms", version, contentHash: "sha256:<hex>" }`. It reads
  the latest with `GET /api/app/terms-acceptance?doc=terms`. Ask again only when the current terms
  are `material: true` and newer than the user's latest acceptance.
- **The privacy policy is never accepted.** It is linked and shown.
- **GDPR consent** (for example the physio apps' part-4 analysis) is its own thing: voluntary, never
  a condition of use, and as easy to withdraw as to give. Record it with
  `POST /api/app/consents { purpose, granted: true|false, version, contentHash }`. Before you use
  the data, read the current state with `GET /api/app/consents?purpose=…`. The user can withdraw in
  the app AND on their BID account; a withdrawal made in BID shows up on your next GET. Purposes
  come from a fixed list in BID; ask bid to add yours.
- The app derives the product from your login client, so you can only touch your own users and your
  own product.
- **Register your document pages with bid** (for example `terms → https://jams.party/vilkaar`) when
  you start recording acceptances. BID's «Samtykke» page links «Læs vilkårene» to that address; an
  app never sends a URL itself.
- **The routes are live (BID 2/11 2026), and this package has the calls** (server-side, with the
  user's access token):

  ```ts
  import { getAcceptance, needsReaccept, recordAcceptance, recordConsent, getConsent, getTemplate } from "@broberg/legal";
  const terms = getTemplate({ doc: "terms", locale: "da" });
  const latest = await getAcceptance({ accessToken }, "terms");
  if (needsReaccept(latest, terms)) { /* show the unticked checkbox; on accept: */
    await recordAcceptance({ accessToken }, { doc: "terms", version: terms.version, contentHash: terms.hash });
  }
  const consent = await getConsent({ accessToken }, "health-text-analysis");   // read BEFORE using the data
  await recordConsent({ accessToken }, { purpose: "health-text-analysis", granted: false, version, contentHash }); // withdraw
  ```

  Each record call returns the row BID stored, and throws `BidConsentError` if that row does not
  match what you sent. Errors carry `status` and `code` (`invalid_token`, `invalid_doc`, …). BID's
  «Samtykke» page shows only the version the user accepted; whether they must accept again is your
  app's question, answered by `needsReaccept`. Rows stay (with only the user id) if the account is
  deleted (owner 2/11 2026).

---

## Reference

- `getDocument({ doc, locale, facts })`: a finished document from the bundled templates plus your facts.
- `getTemplate({ doc, locale })`: the template, as the API serves it. `listDocuments()`: what `/v1/documents` serves.
- `resolveTemplate(template, facts)`: a finished document from a template you fetched. It gives the
  same `contentHash` as `getDocument` with the same facts.
- `renderHtml(document)`: semantic HTML. `EXAMPLE_FACTS`: a filled-in example.
- `createLegalCache({ facts, fetch?, refreshMs?, baseUrl?, onKeepOld? })` → `{ get(doc, locale), settled(doc, locale) }`.
- `verifyTemplate(t)`: true when a fetched template has sections and its hash matches its authored
  content. `LEGAL_API_URL`: the API's address, in one place.
- **contentHash** = sha256 of the canonical JSON of the finished document; **hash** = the same for a template.
- **Placeholders** (`{customer.name}` and the rest) are a fixed list; an unknown one is refused.
- Zero dependencies (a built-in SHA-256, proven against FIPS vectors and node:crypto).

**0.5.0 (F110.3):** v1.0 — the owner's lawyer has reviewed and approved all five documents. `draft` is now `false` everywhere (no «UDKAST» marker), and `version`/`effectiveFrom` move to `2026-11-02`. The wording is unchanged. **Terms are `material`, so `needsReaccept` answers `true` for anyone who accepted the draft (2026-11-01):** they are asked once to accept the approved v1.0, which is the point. The version stays an ISO date on purpose — it is compared as a string, and «1.0» would sort before «2026-11-01» and silently skip that re-acceptance.

**0.4.0 (F110.6):** BID calls: `recordAcceptance`/`getAcceptance`, `recordConsent`/`getConsent`, `needsReaccept`, `BidConsentError`, `BID_URL`. Additive.

**0.3.1 (F110.16):** terms (da) «Dit indhold» no longer promises «pseudonymiseret analyse» for every product. Whether a product analyses is said only in the privacy policy, per product (facts.conversationAnalysis). The terms text and its hash changed (still a draft). Found by jam.

**0.3.0 (F110.15):** `createLegalCache` (ported from jam's F001.79), `verifyTemplate`, `LEGAL_API_URL`;
README §4 trap fixed. Additive; the texts are unchanged.

**0.2.0 (F110.14), breaking:** the fleet product registry and `library` are gone, and
`getDocument` takes `facts` instead of `product`. The per-product HTTP routes and the human pages are
gone too: legal.broberg.ai is an API.

Plan: `docs/features/F110-legal-documents.md`, `docs/features/F110.14-legal-is-an-api.md`.

## Terms for module owners and developers — `doc: "modules"` (0.8.0, F110.17)

For a platform where clinics and developers publish modules (an App Store). The text says the
platform answers for stability and may act on a module that breaks the guidelines: notice →
warning with a deadline → pause → removal, and an **immediate pause in serious cases** (data at
risk, a security hole, instability, illegal content) — always after a person has assessed it.
During a pause the data is kept and the clinics pay nothing for the module. Complaints, a log of
every step, payment and distribution, re-acceptance on material change (`AcceptedDoc` includes
`"modules"`), Danish law.

**No number is in the text.** Every figure comes from the product's own facts and appears in one
table («Tal og frister»):

```ts
getDocument({ doc: "modules", locale: "da", facts: { ...myFacts, modules: {
  revenueShare: [{ party: "platformen", percent: 30 }, { party: "modulejeren", percent: 70 }], // must add up to 100
  operationsFee: "…", paymentProvider: "Mollie", payoutCadence: "månedligt",
  guidelinesNoticeDays: 30, warningDeadlineDays: 14, guidelinesUrl: "https://…/retningslinjer",
  complaints: "…", complaintsResponse: "3 hverdage", exportDays: 30,
} } });
```

A product without `modules` facts gets an error, never a document with an empty table. BID must
accept `"modules"` as a document type before acceptances can be recorded (asked of bid, 5/11).

## Terms of sale for a webshop — `doc: "sales"` (0.13.0, F110.25)

«Handelsbetingelser» for a shop that sells to consumers in Denmark (Danish master, English translation; Danish prevails): seller, the agreement, prices incl. VAT where VAT is due, payment, delivery and pick-up, the 14-day right of withdrawal (forbrugeraftaleloven) with the model withdrawal form verbatim, the exceptions (sealed hygiene/cosmetic goods once unsealed; services fully performed on request; a gift card can be withdrawn while unused), the 2-year complaint right (købeloven), complaints to Nævnenes Hus, personal data → the privacy policy. The EU ODR platform closed on 20 July 2025 and is not mentioned.

```ts
getDocument({ doc: "sales", locale: "da", facts: { ...myFacts,
  controller: { name: "House of Wellness", cvr: "…", address: "…", email: "…" }, // the SELLER (WEB HOUSE ApS when omitted)
  sales: {
    paymentMethods: ["Betalingskort (Visa, Mastercard)", "MobilePay", "Gavekort"],
    delivery: [{ method: "Hent i huset", price: "Gratis", time: "Klar ved disken samme dag" }],
    returnAddress: "…", // optional; default the seller's address
  },
} });
```

- A product without `sales` facts gets an error, never a hollow text. `sales` changes no other document (same contentHash).
- **The text promises that a card payment for goods is reserved at order and drawn only when the goods are sent or ready for pick-up** (gift cards and services at purchase) — the Danish rule. A shop must capture its card payment that way.
- Store the document's `contentHash` + `version` on the order: the order confirmation names the version that applies.
- **Live since 0.13.1** (F110.26): the owner approved it without a lawyer on 22 Dec 2026. Version and «gælder fra» 2026-12-22; the wording is the same as in 0.13.0.
- **0.13.3** (F110.27; 0.13.2 was never published): the price sentence says «inklusive moms, hvor der skal betales moms» instead of «inklusive 25 % moms» (owner, 22 Dec 2026) — not everything a shop sells carries VAT. Version `2026-12-22.2`, still «gælder fra» 2026-12-22: a second text on the same day gets `.2`, so an order that stored `2026-12-22` can be told apart. Nothing else changed.

## Pseudonymisation — `@broberg/legal/pseudonymise` (0.7.0, F110.8)

Run every conversation through this BEFORE it enters a 6-month analysis copy. Techniques and
standards: `docs/legal/pseudonymisation-standards.md`. Pseudonymised data is still personal data.

```ts
import { createConversation, toAnalysisRecord, deleteExpired } from "@broberg/legal/pseudonymise";

const key = process.env.ANALYSIS_PSEUDONYM_KEY!;          // one domain, vault-held, never next to the copy
const convo = createConversation({ key, knownNames: [sender.name, ...parties] /*, findNames */ });
const rec = await toAnalysisRecord({ id, subjectId: user.id, text, collectedAt: new Date() }, convo, key);
// rec.subject = keyed pseudonym · rec.text = names → [PERSON-n], CPR → [CPR], e-mail/phone/IP → keyed markers,
// health sentences → [HELBRED FJERNET] · rec.keepUntil ≤ 6 months · rec.notExamined = what was NOT checked
await deleteExpired(store, new Date());                     // your store: listExpired(now) + delete(ids)
```

- **Same person, same pseudonym** under one key; another key → unrelated pseudonyms (rotation unlinks).
- **Names:** the ones you pass in `knownNames` are replaced consistently through one conversation
  (full name, first name alone, genitive «Mettes»). Names you did not pass are NOT found unless you
  give `findNames` (e.g. an EU model through `@broberg/ai-sdk`) — and until then `notExamined`
  carries `"names-not-known"`. Measured: 16/16 on the Danish known-name corpus in the tests.
- **Health (art. 9):** sentences matching a Danish health vocabulary are removed unless
  `health: "consented"` (explicit consent). It is a keyword step: `"health-beyond-keywords"` says so.
- Addresses and indirect identifiers are not examined (`notExamined`).
