# F119 — Security gate baseline

## Why
The fleet security gate (cardmem F427, components' security-gate engine) runs in this repo on every push, every PR and nightly. Its newest run on main is RED. Owner, 20 Nov 2026: «Intet skal ud af huset der ikke er hermetisk lukket». Security is enforced centrally (D-db0927); the fixes are this repo's own.

Measured 6 Dec 2026 by cardmem (F427.3 baseline, cardmem_security_status): run https://github.com/broberg-ai/components/actions/runs/47630609326 — failed checks: deps.

## Findings (from the run log, read with cardmem_ci_log)
```
### security / deps
deps-vuln       RED   blocking 1 · acknowledged 0
##[error][deps-vuln] GHSA-37g9-w4hg-h9qr ws@8.21.0 (high) — ws: Memory exhaustion DoS via unbounded automatic pong responses
deps-malicious  GREEN blocking 0 · acknowledged 0
##[error]Process completed with exit code 1.
```

## How to fix
- deps: lift the vulnerable package to a fixed version (the OSV id names it). A breaking major is its own decision — say so on this card.
- sast: fix the code Semgrep points at; a provable false positive is waived only in the gate's own config with the reason written there.
- workflows: zizmor — pin actions by SHA, narrow permissions, never interpolate untrusted input in run:.
- install / sbom: a frozen, committed lockfile that installs with scripts disabled.
Never a disabled check, never an exclusion of .github/ or a lockfile. An acknowledgement is .github/security-ack.json with id, reason (≥10 chars) and an expiry date.

## Re-measure
cardmem_security_status({ project: "components" }) — green on main is the only proof.
