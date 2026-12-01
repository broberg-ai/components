// F118.1 — the external scan's DECISIONS (cardmem F464.1). Pure: no I/O, no clock
// unless passed. The workflow runs the tools; this file turns their output into
// one verdict per target × check, so the rules live in one tested place.
//
// Outcomes (BID #58726): green · yellow · red · error · skipped.
//   error   = the check could not run or its output could not be read. NEVER green.
//   skipped = the target is outside its time window. NEVER green.

export const OUTCOMES = ["green", "yellow", "red", "error", "skipped"];
const RANK = { green: 0, skipped: 1, yellow: 2, error: 3, red: 4 };
export const USER_AGENT = "cardmem-f464-scan/1";
export const DEFAULTS = Object.freeze({
  max_rps: 2, concurrency: 1, methods: ["GET", "HEAD"], forbidden_paths: [],
  nuclei_exclude_tags: ["brute-force", "default-login", "fuzz", "dos"], window: null, active: false,
  thresholds: { observatory_min_score: 70, observatory_drop_yellow: 5, cert_days_yellow: 30, cert_days_red: 7 },
});

/** targets JSON → { ok, targets } or { ok:false, errors } — a bad input is a red run with the reason. */
export function parseTargets(text) {
  let raw;
  try { raw = typeof text === "string" ? JSON.parse(text) : text; } catch (e) { return { ok: false, errors: [`targets is not JSON: ${e.message}`] }; }
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, errors: ["targets must be a non-empty JSON array"] };
  const errors = [], targets = [];
  raw.forEach((t, i) => {
    let u;
    try { u = new URL(t?.url); } catch { errors.push(`targets[${i}]: url is missing or not a URL`); return; }
    if (u.protocol !== "https:" && u.protocol !== "http:") { errors.push(`targets[${i}]: url must be http(s)`); return; }
    const m = { ...DEFAULTS, ...t, thresholds: { ...DEFAULTS.thresholds, ...(t.thresholds ?? {}) } };
    if (!(m.max_rps > 0 && m.max_rps <= 10)) errors.push(`targets[${i}]: max_rps must be in (0, 10]`);
    if (!(Number.isInteger(m.concurrency) && m.concurrency >= 1 && m.concurrency <= 4)) errors.push(`targets[${i}]: concurrency must be an integer 1-4`);
    if (!Array.isArray(m.methods) || m.methods.some((x) => !["GET", "HEAD", "OPTIONS"].includes(x))) errors.push(`targets[${i}]: methods may only be GET, HEAD, OPTIONS`);
    if (m.window && !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(m.window)) errors.push(`targets[${i}]: window must be "HH:MM-HH:MM" (Europe/Copenhagen)`);
    targets.push({ ...m, url: u.href });
  });
  return errors.length ? { ok: false, errors } : { ok: true, targets };
}

/** Is `now` inside "HH:MM-HH:MM" Europe/Copenhagen? (a window may cross midnight) */
export function inWindow(window, now = new Date()) {
  if (!window) return true;
  const [a, b] = window.split("-").map((s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; });
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const t = Number(parts.find((p) => p.type === "hour").value) % 24 * 60 + Number(parts.find((p) => p.type === "minute").value);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

const v = (check, outcome, finding, threshold) => ({ check, outcome, finding, threshold });
const toolError = (check, why) => v(check, "error", why, null);

/** MDN HTTP Observatory: { score, grade } or a tool failure; previous = last run's score (cardmem passes it in). */
export function observatoryVerdict(out, th, previousScore) {
  if (!out || typeof out.score !== "number") return toolError("observatory", out?.error ?? "observatory produced no score");
  const t = `score ≥ ${th.observatory_min_score}; drop ≥ ${th.observatory_drop_yellow} vs previous is yellow`;
  if (out.score < th.observatory_min_score) return v("observatory", "red", `score ${out.score} (${out.grade}) below ${th.observatory_min_score}`, t);
  if (typeof previousScore === "number" && previousScore - out.score >= th.observatory_drop_yellow)
    return v("observatory", "yellow", `score dropped ${previousScore} → ${out.score} (${out.grade})`, t);
  const base = typeof previousScore === "number" ? "" : " (no baseline — first run, drop not checked)";
  return v("observatory", "green", `score ${out.score} (${out.grade})${base}`, t);
}

/** TLS (testssl.sh): { daysToExpiry, severe:[...ids] } */
export function tlsVerdict(out, th) {
  if (!out || typeof out.daysToExpiry !== "number") return toolError("tls", out?.error ?? "testssl produced no certificate expiry");
  const t = `cert > ${th.cert_days_yellow} days, no HIGH/CRITICAL finding`;
  if (out.severe?.length) return v("tls", "red", `testssl HIGH/CRITICAL: ${out.severe.join(", ")}`, t);
  if (out.daysToExpiry <= th.cert_days_red) return v("tls", "red", `certificate expires in ${out.daysToExpiry} days`, t);
  if (out.daysToExpiry <= th.cert_days_yellow) return v("tls", "yellow", `certificate expires in ${out.daysToExpiry} days`, t);
  return v("tls", "green", `certificate valid ${out.daysToExpiry} more days`, t);
}

/** Nuclei / ZAP: findings by severity → high/critical red, medium yellow. */
export function severityVerdict(check, out) {
  if (!out || !Array.isArray(out.findings)) return toolError(check, out?.error ?? `${check} produced no findings list`);
  const t = "no high/critical (red), no medium (yellow)";
  const by = (s) => out.findings.filter((f) => String(f.severity).toLowerCase() === s);
  const red = [...by("critical"), ...by("high")], yel = by("medium");
  if (red.length) return v(check, "red", red.map((f) => f.id ?? f.name).join(", "), t);
  if (yel.length) return v(check, "yellow", yel.map((f) => f.id ?? f.name).join(", "), t);
  return v(check, "green", `${out.findings.length} low/info finding(s)`, t);
}

/** One target: a 429 seen by ANY tool stops the target and makes it yellow (BID: never a retry loop). */
export function targetVerdict(target, results, { now = new Date(), previous = {} } = {}) {
  if (!inWindow(target.window, now)) return { url: target.url, outcome: "skipped", checks: [v("window", "skipped", `outside ${target.window} Europe/Copenhagen`, target.window)] };
  if (results.rateLimited) return { url: target.url, outcome: "yellow", checks: [v("rate-limit", "yellow", `target answered 429 during ${results.rateLimited} — run stopped for this target`, `max_rps ${target.max_rps}`)] };
  const checks = [
    observatoryVerdict(results.observatory, target.thresholds, previous.observatoryScore),
    tlsVerdict(results.tls, target.thresholds),
    severityVerdict("nuclei", results.nuclei),
    severityVerdict("zap", results.zap),
  ];
  return { url: target.url, outcome: worst(checks.map((c) => c.outcome)), checks };
}

export const worst = (outs) => outs.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "green");
