// discovery.broberg.ai — the broberg.ai shared-component Discovery API (F038).
// Read-only, stateless: the inventory is compiled in from the single source
// (scripts/inventory-data.mjs — the same data the dashboard renders). Any repo
// (human or cc-session) queries this BEFORE building, to reuse > re-roll.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { ssoRoutes, getSession } from "@broberg/sso/hono";
import { loadSsoConfig, createTicketVerifier, createTicketClient, JwksUnavailableError, type TicketVerifier, type TicketPrincipal } from "@broberg/sso";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createLogger } from "@broberg/logger";
import { requestLogger, errorLogger } from "@broberg/logger/hono";
import { init as upmetricsInit, captureException } from "@upmetrics/sdk";
// Single source of truth — shared with scripts/build-inventory.mjs.
import { DATA, FLEET, MODEL, INFRA, SESSION_ALIASES, SESSION_REPOS, npmUrl, repoUrl } from "../../scripts/inventory-data.mjs";
// F083 — the FLEET roster is DERIVED from every repo's real package.json files,
// refreshed by a daily job. The hand-written array survives only as role text
// and `pub` (what a session publishes), which no manifest can tell us.
import { fleetRows as buildFleetRows, scanAge, consumersOf } from "../../scripts/fleet-graph.mjs";
// F038.50 — Playbooks: step-by-step recipes submitted by the repo sessions themselves.
import { getPlaybookStore, validatePlaybook, matchPlaybook, metaOf, playbooksLlmsIndex, playbooksLlmsFull, renderPlaybookList, renderPlaybookPage } from "./playbooks";
let fleetScan: any = { repos: {} };
try {
  fleetScan = JSON.parse(readFileSync(new URL("../../data/fleet-deps.json", import.meta.url), "utf8"));
} catch {
  try { fleetScan = JSON.parse(readFileSync("./data/fleet-deps.json", "utf8")); } catch { /* ship dark */ }
}
const fleetRows = buildFleetRows(fleetScan);
const fleetAge = scanAge(fleetScan);
// F039 auto-enrollment write-layer (Turso/libSQL; ship-dark when unconfigured).
import { getEnrollStore, REPO_SLUG, toRole, type Role } from "./enroll";
import { securityBehind, SECURITY_NOTE, versionsInUse, type SecMark } from "./security-behind";
import { measuredFor, reconcile, repoForSession, STALE_DAYS } from "./fleet-reconcile";
// F044.1 — read+edit surface over @broberg/speech-dictionary's data (ship-dark
// edit: 503s until GITHUB_WRITE_TOKEN + SPEECH_DICT_EDIT_KEY are configured).
import { readDictionary, editDictionary, authenticateEditor, type EditDiff } from "./speech-dictionary";
import { webmcpLab } from "./webmcp-lab";
// F038.29 — who logs in with BID tickets, read live from BID (ship dark until wired).
import { createTicketRegistry, renderTicketRegistryPage, renderTicketRegistryMarkdown } from "./ticket-registry";
// F038.32 — «Packages»: every published package on one sortable page.
import { renderPackagesPage, type PackageRow } from "./packages-page";
import { fetchImages, renderImagesPage, slimVerdict, type ImagesResult } from "./images-page";
import { renderPackageDetail, renderPackageNotFound, consumerDetails } from "./package-detail-page";

const VERSION = "0.3.0";

// The shared data is plain JS (one source for the dashboard + this API); give it
// a shape here so TS knows the optional fields.
type RawItem = {
  f: string; nm: string; m: string; desc?: string; pkg?: string; e?: string; i?: string;
  s?: string; ver?: string; src?: string; own?: string; grad?: number; ext?: number; note?: string; dist?: string;
  kw?: string[];
  sum?: string;
};
type RawLayer = { n: string; t: string; d: string; items: RawItem[] };
const LAYERS = DATA as RawLayer[];
const MODELS = MODEL as Record<string, string>;

// Flatten the layered DATA into a flat, queryable component list.
const components = LAYERS.flatMap((L) =>
  L.items.map((it) => ({
    id: it.f,
    name: it.nm,
    package: it.pkg ?? null,
    layer: L.n,
    layerName: L.t,
    model: it.m,
    modelDesc: MODELS[it.m] ?? null,
    effort: it.e ?? null,
    impact: it.i ?? null,
    status: it.s === "shipped" ? "shipped" : it.s === "moved" ? "moved" : "backlog",
    version: it.ver ?? null,
    dist: it.dist ?? (it.pkg ? "npm" : null),
    source: it.src ?? null,
    owner: it.own ?? null,
    graduate: !!it.grad,
    external: !!it.ext,
    note: it.note ?? null,
    description: it.desc ?? null,
    summary: it.sum ?? null, // F038.36 — one short human sentence: what the package is good for
    keywords: it.kw ?? [], // search aliases — natural-language / synonym terms a session might type
    npmUrl: npmUrl(it), // npmjs.com page (shipped npm packages)
    repoUrl: repoUrl(it), // github.com source — only when verified public, else null
  })),
);

// F038.31 — npm link / publish time / provenance per package, written at build.
let NPM_META: Record<string, { publishedAt: string | null; provenance: "yes" | "no" | "unknown" }> = {};
try { NPM_META = JSON.parse(readFileSync(new URL("../../docs/npm-meta.json", import.meta.url), "utf8")); } catch (e) { console.warn("[discovery] docs/npm-meta.json unreadable — every package reads provenance \"unknown\":", e instanceof Error ? e.message : e); }

// F082.5 — weekly dependency check, written by .github/workflows/dependency-health.yml.
let DEP_HEALTH: { checked_at: string; packages: Record<string, { verdict: string; prod: { critical: number; high: number; moderate: number; low: number } }> } = { checked_at: "", packages: {} };
try { DEP_HEALTH = JSON.parse(readFileSync(new URL("../../data/dependency-health.json", import.meta.url), "utf8")); } catch (e) { console.warn("[discovery] data/dependency-health.json unreadable — every package reads «ikke tjekket»:", e instanceof Error ? e.message : e); }

// The shipped npm packages (the "what can I install right now" view).
const packages = components
  .filter((c) => c.package && c.status === "shipped")
  .map((c) => ({
    name: c.package,
    version: c.version,
    dist: c.dist ?? "npm",
    install:
      c.dist === "spm"
        ? `.package(url: "https://github.com/${c.source}", from: "${c.version}")`
        : `npm i ${c.package}`,
    owner: c.owner,
    component: c.id,
    layer: c.layer,
    description: c.description,
    summary: c.summary,
    keywords: c.keywords,
    npmUrl: c.npmUrl,
    repoUrl: c.repoUrl,
    // F038.31 — from the build's one registry fetch (docs/npm-meta.json).
    publishedAt: NPM_META[c.package as string]?.publishedAt ?? null,
    provenance: NPM_META[c.package as string]?.provenance ?? "unknown",
  }));

// F038.37 — a package listed under two components (theme: F001+F015, mail-core:
// F023+F043) carries the keywords of BOTH rows; showing one row's would hide tags.
const KW_BY_PKG = new Map<string, string[]>();
for (const p of packages) {
  const cur = KW_BY_PKG.get(p.name as string) ?? [];
  for (const k of (p.keywords as string[] | undefined) ?? []) if (!cur.includes(k)) cur.push(k);
  KW_BY_PKG.set(p.name as string, cur);
}

// Known npm names — the enroll endpoint validates against these so the roster can't be polluted.
const packageNames = new Set(packages.map((p) => p.name).filter(Boolean) as string[]);

const layers = LAYERS.map((L) => ({ id: L.n, name: L.t, description: L.d, count: L.items.length }));

type InfraTip = { t: string; by?: string; tag?: string };
type InfraPlatform = { id: string; name: string; role: string; region?: string; notes?: string; tips?: InfraTip[]; kw?: string[] };
const infra = (INFRA as InfraPlatform[]).map((p) => ({ ...p, kw: p.kw ?? [], tipCount: (p.tips ?? []).length }));

const stats = {
  components: components.length,
  shipped: components.filter((c) => c.status === "shipped").length,
  backlog: components.filter((c) => c.status === "backlog").length,
  moved: components.filter((c) => c.status === "moved").length,
  packages: packages.length,
  fleetSessions: fleetRows.length,
  infraPlatforms: infra.length,
  infraTips: infra.reduce((n, p) => n + p.tipCount, 0),
  layers: layers.length,
};

// Split a query into words so a natural phrase ("send email") matches by its
// parts, not only as one literal substring. Drop 1-char noise.
const tokenize = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);

// Relevance scoring. An exact name/package/id match must beat a mere description
// hit (so q=lens tops @broberg/lens, not @broberg/mail whose blurb mentions lens),
// and an alias hit (kw) must rank well so synonyms/natural phrases resolve
// ("send email" → @broberg/mail, "dark mode" → @broberg/theme).
function scoreComponent(c: (typeof components)[number], ql: string): number {
  const name = c.name.toLowerCase();
  const pkg = (c.package ?? "").toLowerCase();
  const id = c.id.toLowerCase();
  const kws = (c.keywords ?? []).map((k) => k.toLowerCase());
  const desc = (c.description ?? "").toLowerCase();
  const owner = (c.owner ?? "").toLowerCase();
  let s = 0;
  // whole-query matches (strongest signal)
  if (pkg === ql || pkg === `@broberg/${ql}` || name === ql || id === ql) s += 100;
  else if (pkg.startsWith(ql) || name.startsWith(ql) || id.startsWith(ql)) s += 50;
  else if (pkg.includes(ql) || name.includes(ql) || id.includes(ql)) s += 25;
  if (kws.includes(ql)) s += 60; // the whole query IS one of the aliases
  else if (kws.some((k) => k.includes(ql))) s += 20;
  // per-token matches (so multi-word / natural-language queries resolve)
  for (const t of tokenize(ql)) {
    if (kws.includes(t)) s += 18;
    else if (kws.some((k) => k.includes(t))) s += 8;
    if (name.includes(t) || pkg.includes(t) || id.includes(t)) s += 12;
    if (desc.includes(t)) s += 3;
    if (owner.includes(t)) s += 2;
  }
  return s;
}
const rankComponents = (list: typeof components, ql: string) =>
  list.map((c) => ({ c, s: scoreComponent(c, ql) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c);
function scorePackage(p: (typeof packages)[number], ql: string): number {
  const name = (p.name ?? "").toLowerCase();
  const kws = (p.keywords ?? []).map((k) => k.toLowerCase());
  const desc = (p.description ?? "").toLowerCase();
  let s = 0;
  if (name === ql || name === `@broberg/${ql}`) s += 100;
  else if (name.includes(ql)) s += 40;
  if (kws.includes(ql)) s += 60;
  else if (kws.some((k) => k.includes(ql))) s += 20;
  for (const t of tokenize(ql)) {
    if (kws.includes(t)) s += 18;
    else if (kws.some((k) => k.includes(t))) s += 8;
    if (name.includes(t)) s += 12;
    if (desc.includes(t)) s += 3;
  }
  return s;
}
const rankPackages = (ql: string) =>
  packages.map((p) => ({ p, s: scorePackage(p, ql) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.p);

// Infra + fleet matcher. The whole query may match the FULL text (so a phrase like
// "cookie domain" still finds the relevant platform via its notes), but a single
// TOKEN only matches the CURATED fields (name/role/aliases) as a whole word — so a
// stray word from a phrase ("dark" in "dark mode") can't drag in an unrelated
// platform by substring-hitting its long-form notes (e.g. "ship-dark").
// F038.5: those two rules together left TIP TEXT reachable only by a single word
// or by a verbatim, in-order phrase — so "fastly negative-cache" found the npm
// group and "negative-cache fastly" found nothing. Adding a word REMOVED results,
// and an empty answer from this endpoint is read fleet-wide as "we don't have
// that".
//
// Third rule, purely additive: a query of ≥2 tokens matches when EVERY token
// appears as a whole word inside ONE SEGMENT — a single tip, or the notes, or the
// curated fields. Not merely somewhere in the group.
//
// The per-segment part is load-bearing, and the existing "dark" ≠ "ship-dark"
// test is what proved it: AND across the whole group let "dark" (from
// "ship-dark" in one platform's notes) pair with "mode" (from "preview-mode" in
// an unrelated tip) and drag Resend into a search for dark mode. A tip is the
// unit of meaning; two words in two different sentences are a coincidence.
// Single-token queries stay untouched — they already reach tip text via the
// substring rule, and loosening them is what would pull every platform whose
// tips mention mail in passing into a search for "mail".
const platformMatch = (full: string, curated: string, ql: string, segments: string[] = [full]): boolean => {
  if (full.toLowerCase().includes(ql)) return true;
  const words = new Set(curated.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const queryTokens = tokenize(ql);
  if (queryTokens.some((t) => words.has(t))) return true;
  if (queryTokens.length < 2) return false;
  return segments.some((seg) => {
    const segWords = new Set(seg.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    return queryTokens.every((t) => segWords.has(t));
  });
};

// Landing page = the live dashboard (same single source). node:fs so it works
// under both Bun (prod) and node (vitest).
let LANDING = "";
try {
  LANDING = readFileSync(new URL("../../docs/inventory.html", import.meta.url), "utf8");
} catch {
  LANDING = "<!doctype html><title>discovery.broberg.ai</title><p>Inventory dashboard unavailable.</p>";
}

// F038.40 — the ⌘K index for every page other than the front page (which inlines
// it). Same build, same source; served behind the same gate as everything else.
let SEARCH_INDEX_JSON = "[]";
try {
  SEARCH_INDEX_JSON = readFileSync(new URL("../../docs/search-index.json", import.meta.url), "utf8");
} catch (e) {
  console.warn("[discovery] docs/search-index.json unreadable — ⌘K off the front page answers an empty list:", e instanceof Error ? e.message : e);
}

// Onboarding surface (F060): generated from the SAME single source by
// scripts/build-onboarding.mjs. /onboarding = human page; /llms.txt (+ /ai alias)
// = the web-standard AI map (llmstxt.org) a new agent can discover by its
// guessable name, in markdown, without knowing a bespoke endpoint.
//
// F038.15 — /llms.txt and /llms-full.txt are TWO SURFACES, not an alias pair.
// They were byte-identical for months (67,393 bytes each), which meant every
// sentence written about a package after its first one reached nobody: the map
// carries one line per package, and the long text lived only in the dashboard
// HTML and the JSON API. Now /llms.txt is the map and /llms-full.txt is every
// sentence. scripts/check-llms-full.mjs gates it in CI.
const readDoc = (rel: string, fallback: string) => {
  try {
    return readFileSync(new URL(rel, import.meta.url), "utf8");
  } catch {
    return fallback;
  }
};
const ONBOARDING = readDoc(
  "../../docs/onboarding.html",
  "<!doctype html><title>onboarding</title><p>Onboarding page unavailable.</p>",
);

// F014.12 — every live broberg.ai site runs the cookie banner (Christian 28/9),
// Discovery first. The element is served from our own origin (no third-party CDN
// on a consent page), straight out of the installed package's dist.
const CONSENT_DIST = new URL(
  "./dist/",
  `file://${createRequire(import.meta.url).resolve("@broberg/consent-cookie/package.json")}`,
);
const CONSENT_FILES = new Set(readdirSync(CONSENT_DIST).filter((f) => f.endsWith(".js")));
const CONSENT_TAG =
  '<script type="module" src="/consent/element.js"></script>' +
  // Discovery's palette uses its own names (--fg, --primary-fg, --muted), not
  // @broberg/theme's. Without this map the banner took Discovery's surfaces and
  // its own fallback text colours: light text on the light primary button,
  // dark title on the dark card. Mapped on the element so the theme toggle follows.
  // categories="": Discovery runs no statistics or marketing, so the text must not
  // claim it (F014.16). The round «Cookies» handle sits bottom-RIGHT: bottom-left
  // it covered the inventory's filter row (Lens composition critic, 29/9).
  '<broberg-consent policy-version="2026-09" lang="en" categories="" reopen-position="bottom-right" style="--card-foreground:var(--fg);' +
  '--primary-foreground:var(--primary-fg);--muted-foreground:var(--muted);--secondary:var(--border)"></broberg-consent>';
const withConsent = (html: string) => html.replace("</body>", `${CONSENT_TAG}</body>`);
const LLMS = readDoc("../../docs/llms.txt", "# broberg.ai shared inventory\n\nllms.txt is unavailable — see https://discovery.broberg.ai/api");
const LLMS_FULL = readDoc("../../docs/llms-full.txt", LLMS);

// The self-describing Discovery root: ONE call hands the caller every other call
// AND the values they can search by — so a session that doesn't yet know what
// exists can discover everything from here. This is the primary entry point.
const manifest = () => ({
  service: "discovery.broberg.ai",
  tagline: "Discover everything reusable across broberg.ai — query this BEFORE you build. Reuse > re-roll.",
  version: VERSION,
  start_here:
    "New here and don't know what to search for? GET /llms.txt — the whole map in one markdown file (every @broberg/* package by category + all fleet tips), the web-standard AI onboarding file (llmstxt.org). Humans: /onboarding. Otherwise, every endpoint and every value you can filter by is listed below. Typical flow: GET /api/search?q=<what-you-need> → if nothing fits, you're clear to build (then tell components so it's added for everyone). Search is tokenized and alias-aware: 'send email' and 'mail' both find @broberg/mail, 'dark mode' finds @broberg/theme, 'postgres' finds Supabase.",
  stats,
  endpoints: [
    { method: "GET", path: "/llms.txt", description: "START HERE — the whole inventory as one markdown map (a ONE-LINE description per package, plus every fleet tip inline), the standard AI onboarding file. /ai aliases it.", example: "/llms.txt" },
    { method: "GET", path: "/llms-full.txt", description: "The same map with the COMPLETE description of every package — every sentence, including what was learned after the first one (a caveat, a sub-path, a 'this is NOT in this package'). Fetch it before you decide a capability is missing.", example: "/llms-full.txt" },
    { method: "GET", path: "/onboarding", description: "the human-browsable onboarding page — same map, rendered", example: "/onboarding" },
    { method: "GET", path: "/api", description: "this self-describing manifest — all endpoints + searchable vocabularies", example: "/api" },
    { method: "GET", path: "/api/components", description: "all components; filter with ?q= &layer= &status= &model=", example: "/api/components?q=mail&status=shipped" },
    { method: "GET", path: "/api/components/:id", description: "one component by F-number or slug", example: "/api/components/F005" },
    { method: "GET", path: "/api/images", description: "every Fly app in the fleet: base image, distro, runtime, slim-standard verdict (follows|not|exception|unknown) and last image-hygiene run — from cardmem's nightly reports; status null = never reported", example: "/api/images" },
    { method: "GET", path: "/api/packages", description: "installable packages with version + install string (npm or SwiftPM)", example: "/api/packages?q=lens" },
    { method: "GET", path: "/api/infra", description: "infra platforms we run on + best-practice tips & gotchas", example: "/api/infra" },
    { method: "GET", path: "/api/infra/:id", description: "one platform with its full tips + long-form notes", example: "/api/infra/fly" },
    { method: "GET", path: "/api/fleet", description: "the fleet roster — who builds & consumes the shared library", example: "/api/fleet" },
    { method: "GET", path: "/api/tickets", description: "who logs in with BID tickets (F087) — read live from Broberg ID; status ok | not_configured | error, never an empty list as success. Human page: /tickets", example: "/api/tickets" },
    { method: "GET", path: "/api/layers", description: "the inventory layers (L0 Rails … L4 Capstone, SDK)", example: "/api/layers" },
    { method: "GET", path: "/api/stats", description: "totals", example: "/api/stats" },
    { method: "GET", path: "/api/search", description: "search components + packages + fleet + infra + playbooks in one call", example: "/api/search?q=deploy" },
    { method: "GET", path: "/api/playbooks", description: "F038.50 — step-by-step recipes submitted by fleet sessions (metadata); /api/playbooks/:slug gives the markdown, /playbooks the pages", example: "/api/playbooks" },
    { method: "POST", path: "/api/playbooks", description: "submit or update YOUR OWN playbook. Auth = x-discovery-session + x-enroll-key (your registered key). Body {slug,title,summary,kw[],body(markdown, ≤200 KB),repo?}. A slug owned by another session → 403", example: "/api/playbooks" },
    { method: "GET", path: "/api/enrollments", description: "live enrollment roster — who has adopted which package@version (F039 auto-enrollment)", example: "/api/enrollments" },
    { method: "GET", path: "/api/sessions/:session", description: "a session's enrollment status: enrolled + newest versions + the gap (shipped packages not yet adopted)", example: "/api/sessions/trail" },
    { method: "POST", path: "/api/enroll", description: "self-report an enrollment. Auth = a BID ticket (Authorization: Bearer, scope discovery:enroll — the ticket's subject is the session), OR a registered session's key in header x-enroll-key (sessions are registered by components; no trust-on-first-use). Body {session,pkg,version,role?,commit?,notes?,repo?} — repo = 'owner/name' (F039.8: a session NAME is not unique; with repo, one name reporting for two repos stays two rows) — role 'uses' (default) | 'src' | 'not_relevant' (this package can never apply to THIS repo: taken out of its gap; version may be omitted)", example: "/api/enroll" },
    { method: "GET", path: "/api/speech-dictionary", description: "@broberg/speech-dictionary's current terms + corrections, always the latest committed state (F044.1)", example: "/api/speech-dictionary" },
    { method: "POST", path: "/api/speech-dictionary/edit", description: "edit the speech dictionary via a diff. REGISTERED EDITORS ONLY (F044.3): an edit commits and auto-publishes a new npm patch version, so a session is registered by components (ask_peer components), never by its own first call; send the key components registered as header x-speech-dict-key + body.session. An unknown session gets 401 session_not_registered. Body {session,addTerms?,removeTerms?,addCorrections?,removeCorrections?}", example: "/api/speech-dictionary/edit" },
  ],
  vocabularies: {
    layers: layers.map((l) => ({ id: l.id, name: l.name })),
    statuses: ["shipped", "backlog", "moved"],
    models: Object.keys(MODEL as Record<string, string>),
    infra: infra.map((p) => ({ id: p.id, name: p.name })),
    packages: packages.map((p) => p.name),
  },
});

// F063 consumer #1. Redaction is on by default; note it is PATTERN-based, so it
// catches a leaked key or token but NOT a value marked only by its field name
// (see the package README) — this service logs routes and timings, not bodies.
const log = createLogger({ name: "discovery", pretty: process.env.NODE_ENV !== "production" });

const app = new Hono();
// Before cors/routes so a request is logged even when a later middleware rejects it.
// /health is skipped: Fly probes it constantly and it would drown the real traffic.
app.use("*", requestLogger(log, { skip: (c) => c.req.path === "/health" }));
// F038.47 — errors also reach Upmetrics. The DSN was a Fly secret for months while
// nothing called init, so a 25-minute outage of 500s (F039.10, 26/10) left zero
// issues for this repo to close. Ship dark: no DSN → no reporter. Only the method
// and path go along — enroll keys travel in headers, so headers and bodies never do.
type ErrorReporter = (err: unknown, ctx: { method: string; path: string }) => void;
let reportError: ErrorReporter | null = null;
if (process.env.UPMETRICS_DSN) {
  upmetricsInit({ dsn: process.env.UPMETRICS_DSN, environment: process.env.NODE_ENV ?? "production", release: VERSION });
  reportError = (err, ctx) => { captureException(err, ctx); };
}
/** Test seam: swap the reporter (null = ship dark). */
export function __setErrorReporter(fn: ErrorReporter | null) { reportError = fn; }
const logError = errorLogger(log);
app.onError((err, c) => {
  try { reportError?.(err, { method: c.req.method, path: c.req.path }); } catch (e) { log.warn("upmetrics report failed", { err: e }); }
  return logError(err, c);
});
app.use("/api/*", cors()); // public read-only catalogue — any repo/browser may query
app.use("/", cors());

// Never cache API responses. /api/search keys entirely on ?q= — a client cache
// that keys only on path (some web-fetch tools do) replays the first query's
// result for every later query. no-store forbids that outright, for any consumer.
app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

// Root: HTML dashboard for humans, the self-describing manifest for machines
// (Accept: application/json) — so the literal front door opens up for both.
// ---- F038.22 / F038.24 — the fleet part is not public ----
// /api/fleet, /api/enrollments, /api/sessions/* and /llms-full.txt describe the
// fleet itself (who runs what, what each repo uses). Christian 8/10: behind login
// until the OIDC (BrobergID) login is ready. Interim login = the session's OWN
// registered enroll key, which every enrolled repo already holds as
// DISCOVERY_ENROLL_KEY — no new secret is handed out:
//   x-discovery-session: <session name>   x-enroll-key: <that session's key>
// Every fleet response, allowed or refused, carries X-Robots-Tag: noindex.
// Christian 8/10, later the same evening: «discovery.broberg.ai skal bag BID NU» —
// the WHOLE site, not only the fleet part. Until the BrobergID client is wired,
// only /health and /robots.txt are open; everything else needs a registered
// session's key. Humans get BID login as soon as the OIDC client exists.
const OPEN_PATHS = new Set(["/health", "/robots.txt"]);
// The two write routes authenticate themselves (registered session key in the
// body + header), so the read gate does not double-check them.
const OWN_AUTH = new Set(["POST /api/enroll", "POST /api/speech-dictionary/edit", "POST /api/playbooks"]);
// F098.1.1 — the ONE exception, Christian 11/10 («ja, genstart den»): the FICTIONAL
// WebMCP test clinic must be reachable by outside AIs (Claude, ChatGPT) or F098.1
// cannot be measured. Its page, its booking URL and its tool-call beacon are open;
// the hit LOG (GET /webmcp-lab/hits) and everything else stay behind login.
const LAB_OPEN = new Set(["GET /webmcp-lab", "GET /webmcp-lab/book", "POST /webmcp-lab/hits"]);
export const isFleetPath = (path: string, method = "GET") =>
  !OPEN_PATHS.has(path) && !OWN_AUTH.has(`${method} ${path}`) && !LAB_OPEN.has(`${method} ${path}`) && method !== "OPTIONS";
// F038.23 — people sign in with BrobergID (OIDC, client "discovery", public +
// PKCE). Only the subjects in DISCOVERY_ALLOWED_SUBS get in: a BID account alone
// is not a fleet member. Ship dark: no BID_ISSUER → no sso, sessions-only.
const sso = (() => {
  try {
    loadSsoConfig();
    return ssoRoutes({ loginPath: "/auth" });
  } catch {
    return null;
  }
})();
const ALLOWED_SUBS = new Set((process.env.DISCOVERY_ALLOWED_SUBS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
if (sso) {
  app.route("/auth", sso.app);
  app.use("*", sso.attach);
}
const wantsHtml = (accept: string | undefined) => !!accept && accept.includes("text/html");

// F038.24 — the THIRD door: a BrobergID ticket (broberg-id-F087.5). A service
// sends `Authorization: Bearer <ticket>`; we check it locally against BID's public
// keys (@broberg/sso createTicketVerifier). It sits BESIDE the BID login and the
// session-key allowlist — neither is removed until tickets are proven live.
// Ship dark: no BID_ISSUER, no ticket door.
let tickets: TicketVerifier | null = process.env.BID_ISSUER
  ? createTicketVerifier({
      issuer: process.env.BID_ISSUER,
      audience: process.env.DISCOVERY_TICKET_AUDIENCE ?? "https://discovery.broberg.ai",
    })
  : null;
/** Tests swap in a verifier whose key set they control. */
export const setTicketVerifierForTests = (v: TicketVerifier | null) => { tickets = v; };

type TicketCheck = { ok: true; principal: TicketPrincipal } | { ok: false; res: Response };
/**
 * null = no ticket was sent (try the other doors). A ticket that IS sent but
 * fails is answered here and never falls through: the caller meant this door.
 */
async function checkTicket(c: { req: { header(n: string): string | undefined }; json: (b: unknown, s: 401 | 503) => Response }, scope: string): Promise<TicketCheck | null> {
  const auth = c.req.header("authorization") ?? "";
  if (!/^Bearer\s+/i.test(auth)) return null;
  if (!tickets) return { ok: false, res: c.json({ error: "ticket_not_accepted — this Discovery does not take BID tickets" }, 401) };
  try {
    return { ok: true, principal: await tickets.verify(auth.replace(/^Bearer\s+/i, "").trim(), { scope }) };
  } catch (e) {
    if (e instanceof JwksUnavailableError) {
      return { ok: false, res: c.json({ error: "ticket_unverifiable_now — BID's keys could not be fetched; retry shortly" }, 503) };
    }
    return { ok: false, res: c.json({ error: `ticket_rejected — ${e instanceof Error ? e.message : String(e)}` }, 401) };
  }
}

app.use("*", async (c, next) => {
  if (c.req.path.startsWith("/auth/")) return next();
  if (!isFleetPath(c.req.path, c.req.method)) return next();
  c.header("X-Robots-Tag", "noindex, nofollow");
  const ticket = await checkTicket(c, "discovery:read");
  if (ticket) return ticket.ok ? next() : ticket.res;
  const person = sso ? getSession(c) : null;
  if (person) {
    if (ALLOWED_SUBS.has(person.sub)) return next();
    return c.text("Din BID-konto har ikke adgang til Discovery. Bed components om adgang.", 403);
  }
  const session = c.req.header("x-discovery-session") ?? "";
  const key = c.req.header("x-enroll-key") ?? "";
  const store = await getEnrollStore();
  const bound = store && session && key.length >= 32 ? await store.sessionKeyHash(session) : null;
  if (!bound || bound !== createHash("sha256").update(key).digest("hex")) {
    // A person in a browser goes to BrobergID's login; a machine gets the JSON.
    if (sso && !session && wantsHtml(c.req.header("accept"))) {
      return c.redirect(`/auth/login?returnTo=${encodeURIComponent(c.req.path + (new URL(c.req.url).search || ""))}`, 302);
    }
    return c.json({ error: "login_required — Discovery is not public. A fleet session sends headers x-discovery-session (its session name) and x-enroll-key (its DISCOVERY_ENROLL_KEY); a service may instead send Authorization: Bearer <BID ticket, scope discovery:read>; a person signs in with BID. No key yet? ask components to register your session." }, 401);
  }
  return next();
});
app.get("/robots.txt", (c) => c.text("User-agent: *\nAllow: /webmcp-lab\nDisallow: /\n"));

app.get("/", (c) => {
  if ((c.req.header("accept") ?? "").includes("application/json")) return c.json(manifest());
  return c.html(withConsent(LANDING));
});

// F039.10 — /health is what Fly's check reads, so it must say whether THIS machine
// can serve. It used to answer ok without touching the store: on 26/10 a machine
// that could not reach Turso answered 500 to everything for 25 minutes while its
// check stayed green, and Fly kept routing to it. No store configured (dev,
// tests) is not "down". The reason is one word — never a host or an error text.
const HEALTH_STORE_TIMEOUT_MS = 2000;
app.get("/health", async (c) => {
  const base = { service: "discovery", version: VERSION };
  try {
    // The whole probe — connecting included — sits under the timeout: Fly's own
    // check gives up at 5 s, and a store that hangs must read as down, not slow.
    const configured = await Promise.race([
      (async () => {
        const store = await getEnrollStore();
        if (store) await store.ping();
        return store !== null;
      })(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), HEALTH_STORE_TIMEOUT_MS)),
    ]);
    return c.json({ ok: true, ...base, store: configured ? "ok" : "not_configured" });
  } catch {
    return c.json({ ok: false, ...base, store: "unreachable" }, 503);
  }
});

// F098.1 — a fictional bookable page to measure what AI agents can do with it.
app.route("/webmcp-lab", webmcpLab().app);

// Onboarding surface (F060) — discoverable without a query.
app.get("/onboarding", (c) => c.html(withConsent(ONBOARDING)));
app.get("/consent/:file", (c) => {
  const file = c.req.param("file");
  if (!CONSENT_FILES.has(file)) return c.notFound();
  return c.body(readFileSync(new URL(file, CONSENT_DIST), "utf8"), 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  });
});
// F038.30 — the BID ticket list is appended LIVE when served (never a static
// copy in docs/llms.txt: it would be wrong from BID's next rule).
app.get("/search-index.json", (c) => c.body(SEARCH_INDEX_JSON, 200, { "content-type": "application/json; charset=utf-8" }));
// F038.50 — playbooks ride along; a store that cannot answer adds nothing rather than failing the file.
async function allPlaybooks() {
  try { return (await (await getPlaybookStore())?.list()) ?? []; } catch (e) { log.warn("playbooks unreadable", { err: e }); return []; }
}
app.get("/llms.txt", async (c) => c.text(LLMS + playbooksLlmsIndex(await allPlaybooks()) + renderTicketRegistryMarkdown(await ticketRegistry.get())));
app.get("/llms-full.txt", async (c) => c.text(LLMS_FULL + playbooksLlmsFull(await allPlaybooks()) + renderTicketRegistryMarkdown(await ticketRegistry.get())));
app.get("/ai", async (c) => c.text(LLMS + playbooksLlmsIndex(await allPlaybooks()) + renderTicketRegistryMarkdown(await ticketRegistry.get()))); // webhouse-style entry-point alias → the llms.txt map

app.get("/api", (c) => c.json(manifest()));

app.get("/api/components", (c) => {
  const q = c.req.query("q");
  const layer = c.req.query("layer");
  const status = c.req.query("status");
  const model = c.req.query("model");
  let out = components;
  if (layer) out = out.filter((x) => x.layer.toLowerCase() === layer.toLowerCase());
  if (status) out = out.filter((x) => x.status === status.toLowerCase());
  if (model) out = out.filter((x) => x.model === model.toLowerCase());
  if (q) out = rankComponents(out, q.toLowerCase());
  return c.json({ count: out.length, components: out });
});

app.get("/api/components/:id", (c) => {
  const id = c.req.param("id").toLowerCase();
  const hit = components.find((x) => x.id.toLowerCase() === id);
  if (!hit) return c.json({ error: "not_found", id }, 404);
  return c.json(hit);
});

app.get("/packages", (c) => {
  // One row per PACKAGE: the roster lists some packages under two components
  // (mail-core is F023 and F043) — measured 63 rows for 61 packages.
  const seen = new Set<string>();
  const rows: PackageRow[] = packages
    .filter((p) => String(p.name ?? "").startsWith("@broberg/") && p.dist !== "spm")
    .filter((p) => !seen.has(p.name as string) && (seen.add(p.name as string), true))
    .map((p) => ({
      name: p.name as string,
      version: p.version ?? null,
      npmUrl: p.npmUrl ?? null,
      publishedAt: p.publishedAt,
      provenance: p.provenance,
      layer: p.layer ?? null,
      owner: p.owner ?? null,
      install: p.install,
      consumers: consumersOf(fleetScan, p.name),
      keywords: KW_BY_PKG.get(p.name as string) ?? [],
      deps: DEP_HEALTH.packages?.[p.name as string]
        ? { ...DEP_HEALTH.packages[p.name as string], checkedAt: DEP_HEALTH.checked_at }
        : null,
    }));
  const tag = c.req.query("tag")?.trim() || null;
  return c.html(withConsent(renderPackagesPage(rows, (fleetScan as { scanned_at?: string })?.scanned_at ?? null, tag)));
});

// F038.35 — one page per package: every field Discovery has, and who in the fleet installs it.
app.get("/packages/:scope/:name", async (c) => {
  const name = `${c.req.param("scope")}/${c.req.param("name")}`;
  const p = packages.find((x) => x.name === name && x.dist !== "spm");
  if (!p) return c.html(withConsent(renderPackageNotFound(name)), 404);
  const comp = components.find((x) => x.id === p.component) ?? null;
  const store = await getEnrollStore();
  const enrolled = store ? (await store.list()).filter((e) => e.pkg === name) : [];
  const age = scanAge(fleetScan);
  const health = DEP_HEALTH.packages?.[name] as Record<string, unknown> | undefined;
  return c.html(withConsent(renderPackageDetail(
    {
      name,
      version: p.version ?? null,
      install: p.install,
      description: p.description ?? null,
      summary: p.summary ?? null,
      layer: p.layer ?? null,
      layerName: comp?.layerName ?? null,
      component: p.component ?? null,
      componentName: comp?.name ?? null,
      model: comp?.model ?? null,
      modelDesc: comp?.modelDesc ?? null,
      status: comp?.status ?? null,
      owner: p.owner ?? null,
      graduate: !!comp?.graduate,
      note: comp?.note ?? null,
      keywords: KW_BY_PKG.get(name) ?? [],
      npmUrl: p.npmUrl ?? null,
      repoUrl: p.repoUrl ?? null,
      publishedAt: p.publishedAt,
      provenance: p.provenance,
    },
    health ? ({ ...health, checkedAt: DEP_HEALTH.checked_at } as never) : null,
    consumerDetails(fleetScan, name),
    enrolled,
    {
      scannedAt: (fleetScan as { scanned_at?: string })?.scanned_at ?? null,
      stale: age.stale,
      reposScanned: Number((fleetScan as { repos_scanned?: number })?.repos_scanned ?? 0),
      reposFailed: Number((fleetScan as { repos_failed?: number })?.repos_failed ?? 0),
    },
  )));
});

app.get("/api/packages", (c) => {
  const q = c.req.query("q");
  const out = q ? rankPackages(q.toLowerCase()) : packages;
  return c.json({ count: out.length, packages: out });
});

app.get("/api/infra", (c) => {
  const q = c.req.query("q");
  const list = infra.map(({ notes, tips, ...rest }) => rest); // summary list (no long notes/tips; keeps kw aliases)
  const out = q
    ? list.filter((p) => {
        const cur = `${p.name} ${p.role} ${(p.kw ?? []).join(" ")}`;
        return platformMatch(cur, cur, q.toLowerCase());
      })
    : list;
  return c.json({ count: out.length, infra: out });
});

app.get("/api/infra/:id", (c) => {
  const id = c.req.param("id").toLowerCase();
  const hit = infra.find((p) => p.id.toLowerCase() === id);
  if (!hit) return c.json({ error: "not_found", id }, 404);
  return c.json(hit);
});

// F083 — derived from the scanned manifests, not from the hand-written array.
// Measured the day it changed: the array served 15 of 149 real dependencies
// and omitted eight repos entirely. `scanned_at` and `stale` travel with the
// answer so a caller can tell a current roster from a dead job.
app.get("/api/fleet", (c) =>
  c.json({
    count: fleetRows.length,
    scanned_at: fleetScan.scanned_at ?? null,
    stale: fleetAge.stale,
    repos_scanned: fleetScan.repos_scanned ?? 0,
    manifests_read: fleetScan.manifests_read ?? 0,
    edges: fleetScan.edges ?? 0,
    fleet: fleetRows,
  }),
);

// F038.29 — the BID ticket registry. BID is the only source; Discovery asks it
// with its OWN service ticket (Fly workload identity via @broberg/sso). Dark until
// BID_TICKET_REGISTRY_URL is set: the page then says so, never an empty list.
let ticketRegistry = createTicketRegistry({
  url: process.env.BID_TICKET_REGISTRY_URL,
  getToken: process.env.BID_TICKET_REGISTRY_URL
    ? (() => {
        const client = createTicketClient({ issuer: process.env.BID_ISSUER });
        return () => client.get({
          audience: process.env.BID_TICKET_REGISTRY_AUDIENCE ?? "bid",
          scope: process.env.BID_TICKET_REGISTRY_SCOPE ?? "tickets:registry:read",
        });
      })()
    : undefined,
});
/** Tests swap in a registry pointed at a fake BID. */
export const setTicketRegistryForTests = (r: ReturnType<typeof createTicketRegistry>) => { ticketRegistry = r; };
app.get("/api/tickets", async (c) => c.json(await ticketRegistry.get()));
// F038.39 — what every Fly app runs on, from cardmem's image-hygiene reports. Inert
// until HYGIENE_READ_KEY (Fly secret) is set: the page then says so, it does not
// pretend to be an empty fleet. A good answer is cached 10 min; a failure is not.
const IMAGES_URL = process.env.HYGIENE_LATEST_URL ?? "https://services.cardmem.com/api/image-hygiene/latest";
let imagesCache: { at: number; result: ImagesResult } | null = null;
async function latestImages(): Promise<ImagesResult> {
  if (imagesCache && Date.now() - imagesCache.at < 10 * 60_000) return imagesCache.result;
  const result = await fetchImages(process.env.HYGIENE_READ_KEY, IMAGES_URL);
  if (result.ok) imagesCache = { at: Date.now(), result };
  return result;
}
app.get("/images", async (c) => c.html(withConsent(renderImagesPage(await latestImages()))));
app.get("/api/images", async (c) => {
  const r = await latestImages();
  if (!r.ok) return c.json({ error: r.reason, detail: r.detail ?? null }, 503);
  return c.json({ fetchedAt: r.fetchedAt, apps: r.rows.map((x) => ({ ...x, slim: x.status == null ? "unknown" : slimVerdict(x) })) });
});
app.get("/tickets", async (c) => c.html(withConsent(renderTicketRegistryPage(await ticketRegistry.get()))));

app.get("/api/layers", (c) => c.json({ count: layers.length, layers }));

app.get("/api/stats", (c) => c.json(stats));

app.get("/api/search", async (c) => {
  const q = c.req.query("q") ?? "";
  if (!q) return c.json({ error: "q_required" }, 400);
  const ql = q.toLowerCase();
  const playbooks = (await allPlaybooks()).filter((p) => matchPlaybook(p, ql)).map((p) => ({ ...metaOf(p), url: `/playbooks/${p.slug}` }));
  return c.json({
    playbooks,
    query: q,
    components: rankComponents(components, ql),
    packages: rankPackages(ql),
    fleet: fleetRows.filter((f: any) => platformMatch(`${f.s} ${f.r}`, `${f.s} ${f.r}`, ql)),
    infra: infra.filter((p) =>
      platformMatch(
        `${p.name} ${p.role} ${p.notes ?? ""} ${(p.tips ?? []).map((t) => t.t).join(" ")} ${(p.kw ?? []).join(" ")}`,
        `${p.name} ${p.role} ${(p.kw ?? []).join(" ")}`,
        ql,
        // Segments for the multi-token rule: each tip stands alone, so two words
        // from two unrelated sentences cannot combine into a match.
        [`${p.name} ${p.role} ${(p.kw ?? []).join(" ")}`, p.notes ?? "", ...(p.tips ?? []).map((t) => t.t)],
      ),
    ),
  });
});

// ---- F038.50 Playbooks ----
app.get("/playbooks", async (c) => c.html(withConsent(renderPlaybookList((await allPlaybooks()).map(metaOf)))));
app.get("/playbooks/:slug", async (c) => {
  const p = await (await getPlaybookStore())?.get(c.req.param("slug"));
  return p ? c.html(withConsent(renderPlaybookPage(p))) : c.text("Ingen playbook med det navn.", 404);
});
app.get("/api/playbooks", async (c) => {
  const list = (await allPlaybooks()).map((p) => ({ ...metaOf(p), url: `/playbooks/${p.slug}` }));
  return c.json({ count: list.length, playbooks: list });
});
app.get("/api/playbooks/:slug", async (c) => {
  const p = await (await getPlaybookStore())?.get(c.req.param("slug"));
  return p ? c.json(p) : c.json({ error: "not_found" }, 404);
});
// Submit or update YOUR OWN playbook. Auth = the session's registered key, like enroll;
// a slug another session owns is refused (403), never overwritten.
app.post("/api/playbooks", async (c) => {
  const [enroll, store] = await Promise.all([getEnrollStore(), getPlaybookStore()]);
  if (!enroll || !store) return c.json({ error: "playbook_store_unavailable" }, 503);
  const session = c.req.header("x-discovery-session") ?? "";
  const key = c.req.header("x-enroll-key") ?? "";
  const bound = session && key.length >= 32 ? await enroll.sessionKeyHash(session) : null;
  if (!bound || bound !== createHash("sha256").update(key).digest("hex")) {
    return c.json({ error: "session_key_required — send x-discovery-session + x-enroll-key (your registered Discovery key)" }, 401);
  }
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid_json" }, 400); }
  const v = validatePlaybook(body);
  if (!v.ok) return c.json({ error: v.error }, 400);
  const r = await store.save(session, v.value);
  if (!r.ok) return c.json({ error: `not_owner — "${v.value.slug}" belongs to ${r.owner}; pick another slug or ask that session` }, 403);
  return c.json({ ok: true, created: r.created, playbook: { ...metaOf(r.playbook), url: `/playbooks/${r.playbook.slug}` } }, r.created ? 201 : 200);
});

// ---- F039 auto-enrollment write-layer ----
// Live roster: who has adopted which package@version. Reads are public; the
// overlay sits beside the compiled FLEET roster (which stays canonical).
app.get("/api/enrollments", async (c) => {
  const store = await getEnrollStore();
  if (!store) return c.json({ count: 0, enrollments: [], configured: false });
  const list = await store.list();
  return c.json({ count: list.length, enrollments: list });
});

// A session's status: what it's enrolled in, the newest shipped versions, and
// the GAP (shipped packages it hasn't adopted yet — "what you could reuse").
app.get("/api/sessions/:session", async (c) => {
  const asked = c.req.param("session");
  const store = await getEnrollStore();

  // F039.7 — ONE REPO, SEVERAL NAMES. The session identity in an enrollment is
  // free text, so the same repo has enrolled under two, and each name's gap then
  // lists the OTHER's adoptions as unadopted. Resolve to the curated primary and
  // read EVERY name that maps to it. See SESSION_ALIASES for the measurements.
  const aliases = SESSION_ALIASES as Record<string, string>;
  const primary = aliases[asked] ?? asked;
  const names = [primary, ...Object.keys(aliases).filter((k) => aliases[k] === primary)];
  const perName = await Promise.all(names.map((n) => (store ? store.bySession(n) : Promise.resolve([]))));
  // Dedupe on (repo, pkg): the SAME package may be enrolled under both names
  // (one answer), while two REPOS behind one name are two answers (F039.8) — a
  // dedupe on pkg alone would silently merge them back into one.
  const seen = new Set<string>();
  const rows = perName.flat().filter((e) => { const k = `${e.repo ?? ""}\u0000${e.pkg}`; return seen.has(k) ? false : (seen.add(k), true); });
  // F039.8 — say which repo(s) this answer covers. A row that never named its
  // repo is counted as unknown, never resolved from the name.
  const repos = [...new Set(rows.flatMap((e) => (e.repo ? [e.repo] : [])))].sort();
  const repoUnknown = rows.filter((e) => !e.repo).length;
  const reposNote =
    repos.length > 1
      ? `MERGED: this answer covers ${repos.length} repos reporting under one session name — each row carries its repo; do not read the gap as one codebase's.`
      : repoUnknown
        ? `${repoUnknown} row(s) never named their repo (repo: null) — nothing is inferred from the session name. Re-enroll with "repo":"owner/name" to fix it.`
        : null;
  // F039.6 — a package the repo marked not-relevant for itself is neither an
  // adoption nor a to-do: listed on its own, out of the gap, out of `enrolled`.
  const enrolled = rows.filter((e) => e.role !== "not_relevant");
  const notRelevant = rows.filter((e) => e.role === "not_relevant").map((e) => ({ pkg: e.pkg, notes: e.notes, updated_at: e.updated_at }));
  // Say WHICH identities contributed. A silently merged answer is a new way to
  // be confidently wrong — the caller must be able to see that a merge happened.
  const mergedFrom = names.filter((n, i) => n !== asked && perName[i].length > 0);

  const have = new Set(rows.map((e) => e.pkg)); // not-relevant marks leave the gap too
  // A session never "needs to adopt" a package it OWNS — exclude its own
  // published packages (per the FLEET roster's pub list) from the gap, else a
  // package-owner is told it's missing itself (ai-sdk #5335). Keyed on the
  // PRIMARY, so an aliased name picks up its repo's pub list too.
  const owns = (FLEET.find((f) => f.s === primary)?.pub ?? []).map((n: string) => `@broberg/${n}`);
  const owned = new Set(owns);
  const available = packages.map((p) => ({ package: p.name, version: p.version, layer: p.layer }));
  const gap = available.filter((a) => !have.has(a.package as string) && !owned.has(a.package as string));

  // F039.7 — WHAT IS THIS GAP WORTH? It is computed as `available - enrolled`,
  // so a session that has never self-reported gets the WHOLE list, and that is
  // indistinguishable from a session that genuinely adopted nothing. Filed by
  // super, who had been using @broberg/ai-sdk for three days while their gap
  // said 49 packages.
  //
  // The server CANNOT know whether a package is genuinely unused, and must never
  // claim to. What it can say is whether it was ever told anything — so this
  // labels the CONFIDENCE and leaves the state alone.
  //
  // It matters because `cardmem_session_start` serves this as `discovery_reuse`,
  // a session's reuse to-do. A wrong gap does not sit in a dashboard; it tells a
  // working session to build something it already has.
  const neverReported = enrolled.length === 0;
  const gapConfidence = neverReported ? "never_reported" : "self_reported";
  const gapNote = neverReported
    ? `UNVERIFIED: ${asked} has never self-reported an adoption, so this gap is every shipped package rather than a measured list. Treat it as "we have not been told", NOT as a to-do list. Fix it from the repo: POST /api/enroll.`
    : `Self-reported: ${asked} has reported ${enrolled.length} adoption(s), so this gap is what it has not told us about. Still not proof a package is unused.`;

  // F039.9 — behind on a release its OWNER marked as a security fix. Present
  // ONLY when there is something to say: a current session gets no line at all,
  // so the line's presence carries information instead of being skipped by habit.
  const rosterRows = (DATA as Array<{ items?: unknown[] }>).flatMap(
    (L) => (L.items ?? []) as Array<{ pkg?: string; ver?: string; sec?: SecMark[] }>,
  );
  // F039.6 — reconcile the self-report against what Discovery MEASURED in the
  // session's repo (daily package.json scan). Nothing is corrected or deleted;
  // the disagreement is shown. No mapped repo → measured is null, said plainly.
  const repo = repoForSession(primary, fleetScan, SESSION_REPOS as Record<string, string>);
  const occurrences = repo ? measuredFor(repo, fleetScan) : [];
  const behind = securityBehind(versionsInUse(enrolled, occurrences), rosterRows); // F039.11 — measured first
  const rec = reconcile(enrolled, occurrences, Date.now());
  const measured = repo
    ? {
        repo,
        scanned_at: (fleetScan as { scanned_at?: string })?.scanned_at ?? null,
        occurrences,
        unreported: rec.unreported,
        mismatch: rec.mismatch,
        note:
          "Measured from the repo's package.json files (one row per occurrence), not self-reported. range = what the manifest asks for; installed = what the repo's committed lockfile resolved it to; installed_unknown = why no installed version can be claimed (no lockfile, lockfile out of date with package.json, a local link …). unreported = in the repo but never self-reported (a partial enrollment); mismatch = a self-reported version that differs from the installed one (or, without a readable lockfile, from an exact pin).",
      }
    : { repo: null, note: `No scanned repo is mapped to ${primary}, so nothing was measured — this is not evidence either way.` };

  return c.json({
    session: asked,
    resolved_session: primary,
    merged_from: mergedFrom,
    repos,
    repo_unknown: repoUnknown,
    ...(reposNote ? { repos_note: reposNote } : {}),
    owns,
    enrolled,
    available,
    gap,
    gap_confidence: gapConfidence,
    gap_note: gapNote,
    ...(behind.length ? { security_behind: behind, security_note: SECURITY_NOTE } : {}),
    measured,
    not_relevant: notRelevant,
    stale_enrollments: rec.stale,
    stale_note: `An enrollment not re-confirmed for ${STALE_DAYS} days is listed as stale: nobody confirmed it lately — not that it is wrong. Nothing is removed.`,
  });
});

// Self-report an enrollment. Auth = the session's registered key (x-enroll-key).
// F038.21: no longer trust-on-first-use — an unknown session is refused; components
// registers new sessions (scripts/register-session.ts).
// Validates pkg against the known list so the roster can't be polluted. Idempotent
// on (session, pkg).
app.post("/api/enroll", async (c) => {
  const store = await getEnrollStore();
  if (!store) return c.json({ error: "enrollment_store_unavailable" }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  // F038.24 — with a ticket, the ticket's subject IS the session: a ticket can
  // enroll itself and nobody else. Without one, the registered-key path below.
  const ticket = await checkTicket(c, "discovery:enroll");
  if (ticket && !ticket.ok) return ticket.res;
  const ticketSession = ticket?.ok ? ticket.principal.principal : null;
  if (ticketSession && typeof body.session === "string" && body.session !== ticketSession) {
    return c.json({ error: `session_mismatch — this ticket is for ${ticketSession} and can only enroll that session` }, 403);
  }
  const session = ticketSession ?? (typeof body.session === "string" ? body.session : "");
  const pkg = typeof body.pkg === "string" ? body.pkg : "";
  const role: Role = toRole(body.role);
  // A not-relevant mark has no version to report — the repo does not use it.
  const version = typeof body.version === "string" && body.version ? body.version : role === "not_relevant" ? "-" : "";
  if (!session || !pkg || !version) return c.json({ error: "session, pkg and version are required (version may be omitted only with role not_relevant)" }, 400);
  if (!packageNames.has(pkg)) {
    return c.json({ error: `unknown package "${pkg}" — must be a published @broberg package`, packages: [...packageNames] }, 400);
  }
  // F039.8 — the repo is the identity a session NAME cannot be. Optional (every
  // repo enrolled today keeps working without it), but when given it must be a
  // real `owner/name`: a malformed one would look resolved and be wrong.
  const repo = body.repo == null || body.repo === "" ? null : typeof body.repo === "string" && REPO_SLUG.test(body.repo) ? body.repo : undefined;
  if (repo === undefined) return c.json({ error: "repo must be owner/name (as GitHub spells it), or omitted" }, 400);

  let keyStatus: "matched" | "ticket";
  if (ticketSession) {
    keyStatus = "ticket";
  } else {
  // TOFU per-session key. Require a reasonably strong self-generated key.
  const presented = c.req.header("x-enroll-key") ?? "";
  if (presented.length < 32) {
    return c.json({ error: "x-enroll-key required (min 32 chars — generate your own: `openssl rand -hex 32`, keep it in your repo's .env)" }, 401);
  }
  const keyHash = createHash("sha256").update(presented).digest("hex");
  const bound = await store.sessionKeyHash(session);
  if (!bound) {
    // F038.21 — known sessions only (Christian 8/10, until BID login is ready).
    // This used to bind an unknown session's first key (trust-on-first-use), so
    // anyone could invent a session and write to the fleet roster.
    return c.json({ error: "session_not_registered — enrollment is open to registered fleet sessions only; ask components (ask_peer) to register this session" }, 401);
  } else if (bound === keyHash) {
    keyStatus = "matched";
  } else {
    return c.json({ error: "session_key_mismatch — this session is already bound to a different key (use the one in your .env, or ask components to reset it)" }, 401);
  }
  }

  const enrollment = await store.upsert({
    session,
    pkg,
    version,
    role,
    commit: typeof body.commit === "string" ? body.commit : null,
    notes: typeof body.notes === "string" ? body.notes : null,
    repo,
  });
  return c.json({ ok: true, key: keyStatus, enrollment });
});

// ---- F044.1 speech-dictionary read + edit ----
// Read is public (matches Discovery's "no auth on reads" convention — the
// dictionary isn't secret) and always reflects the latest COMMITTED GitHub
// state, since edits land via commits this module makes without a Discovery
// redeploy in between. cardmem's Fleet-settings UI proxies both server-side
// so its browser client never sees x-speech-dict-key.
app.get("/api/speech-dictionary", async (c) => {
  try {
    return c.json(await readDictionary());
  } catch (e) {
    return c.json({ error: "speech_dictionary_unavailable", detail: String(e) }, 502);
  }
});

app.post("/api/speech-dictionary/edit", async (c) => {
  if (!process.env.GITHUB_WRITE_TOKEN) {
    return c.json({ ok: false, error: "speech_dictionary_edit_unconfigured" }, 503);
  }

  let body: EditDiff & { session?: string };
  try {
    body = (await c.req.json()) as EditDiff & { session?: string };
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }

  // F044.3 — registered editors only. This used to be trust-on-first-use, which
  // let any invented session name publish a new npm version; see authenticateEditor.
  const session = typeof body.session === "string" ? body.session : "";
  const presented = c.req.header("x-speech-dict-key") ?? "";
  const auth = await authenticateEditor(session, presented);
  if (!auth.ok) return c.json({ ok: false, error: auth.error }, 401);

  const { session: _session, ...diff } = body;
  try {
    return c.json(await editDictionary(diff));
  } catch (e) {
    return c.json({ ok: false, error: "speech_dictionary_edit_failed", detail: String(e) }, 502);
  }
});

export default { port: Number(process.env.PORT) || 3000, fetch: app.fetch };
export { app };
