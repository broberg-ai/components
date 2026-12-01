# F118 — External security scan engine (cardmem F464.1)

**Ordered:** cardmem #58719, 1/12 2026 — the owner said yes to cardmem's epic F464 (plan: `broberg-ai/cardmem` `docs/features/F464-external-security-scan.md`). components owns the engine, as with F427 (security-gate) and F090 (secret-gate); cardmem owns the central caller, the target list and the schedule.

## Why
The gates we have look at CODE (secrets, dependencies, SAST). Nothing looks at the RUNNING fleet from outside: headers, TLS, exposed paths, known misconfigurations. Measured by cardmem with MDN HTTP Observatory: id.broberg.ai A+/110, www.cardmem.com D/30 — the gap is real and visible from the internet.

## What (story F118.1 carries the AC)
- Reusable workflow `.github/workflows/external-scan.yml`, tag `external-scan-v1`. Input `targets`: JSON list of `{url, thresholds, active?}`.
- Tools, all pinned (actions by commit SHA, binaries by version + checksum): `@mdn/mdn-http-observatory` 1.7.2 (CLI, no keys), `testssl.sh`, Nuclei with a pinned template set, ZAP baseline (passive; active only for targets marked staging).
- `permissions: contents: read`, no `secrets.*` anywhere — owner's decision; a test reads the workflow and asserts it.
- One JSON artifact per run, documented schema: per target × check → `green | red | error`, finding, threshold. A tool that cannot run is `error`, never green.
- Self-test in components' CI, both directions every run: a local server with missing headers and an expiring self-signed cert → RED; a clean local server → GREEN.
- Gentle by default: Nuclei and ZAP rate-limited; BID must never go down (BID's own limits arrive via cardmem F464.5).

## Not ours
The target list, thresholds per app, schedule, alerting and fixing findings in each app — cardmem F464.2+ and each app.

## Order
Queued after F101.5 and F101.6 (cms is promised the editor plugin API by 8/12). Estimate for `external-scan-v1`: 2–3 working sessions once started.

## Reuse
Same shape as `security-gate.yml` / `secret-gate.yml` (pinned tools, self-test first, JSON result). No `@broberg/*` package scans running sites today.
