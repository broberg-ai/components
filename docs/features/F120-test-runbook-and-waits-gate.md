# F120 — Test runbook for every agent + a reusable gate against fixed waits

Owner's order 9 Dec 2026 (via cardmem, intercom 64627), verbatim: «Kan vi lave en Runbook hos Components som alle agenter får læst når de skal lave nye tests? Det med ventetiden er jo noget der er kommet frem efter vi er overgået til cirkus?»

## Why
On CIrkus runners (busy, shared) a test that starts background work, sleeps a fixed N ms and then asserts goes red; on a laptop it was green. 9 Dec: four cardmem deploy trains and three flake hunts stopped on it (cardmem-F485.17). cardmem built a gate (scripts/ci/test-waits.ts + baseline): a new unmarked fixed wait in a test file blocks deploy; allowed only with `// fixed-wait: <reason>` (0 ms flush, or a negative wait proving nothing happens); otherwise wait for the CONDITION, bounded (`until(() => done(), 3000)`).

## What (two stories)
1. **The runbook + a global skill** — one text owned by components that every agent reads when it writes or fixes tests (a global skill triggering on «write/fix tests», synced fleet-wide by cardmem). Content at least: (a) no fixed waits — wait for the condition with a bounded `until`, and the marker for the two legitimate cases; (b) a test must be able to go red — a negative control or a mutation per rule; (c) a test database is built with the app's own migrations (applyMigrations), never hand-written DDL (D-ce7ec7); (d) no dependence on test order, and no mock.module leaking between files.
2. **The gate as a reusable package** — port cardmem's test-waits check to `@broberg/test-waits` (CLI + baseline file, same marker), so every repo gets the same block in its test chain; cardmem moves to the package (one source).

## Reuse
Discovery: no @broberg package covers test-waits; `@broberg/*` has no testing helper. The `until` helper ships with the package so repos stop hand-rolling it.

## Open
Whether the skill lives in the cardmem-global skill set (cardmem syncs it) or in components' docs + a pointer — agree with cardmem before story 1 ships.

## Proof
Story 1: the skill triggers on a test-writing request in a fresh session (measured), and the runbook names each rule with a red example. Story 2: the gate goes red on a planted fixed wait, green with the marker, green on `until`; cardmem's own suite passes on the package.
