---
name: test-runbook
description: Writing or fixing a test, a test that fails, is flaky or only fails in CI / on CIrkus, a sleep/setTimeout/wait in a test, the test-waits gate going red, a test database, mocks that leak between files. The fleet's rules for tests that stay honest on a slow machine — read it BEFORE writing the test.
---

# test-runbook — tests that are true on every machine

Owner's order, 9 Dec 2026: «en Runbook hos Components som alle agenter får læst når de skal lave nye tests». Owned by components (`docs/skills/test-runbook/SKILL.md` in broberg-ai/components); cardmem rolls it out as a global skill. Changes go to components, never edited in place.

Why it exists: our CI moved to CIrkus — shared, busy machines. A test that was green on a laptop for months went red there with the same code, and on 9 Dec that stopped four cardmem deploy trains and three flake hunts (cardmem-F485.17). Every rule below is a pattern that passed locally and lied.

## 1. Never wait on the clock — wait for the condition

A test that starts work, sleeps a fixed N ms and then asserts is a race. On a busy runner the work takes N+1 ms.

```ts
// RED on a busy machine — the 50 ms is a guess about someone else's CPU
startSync();
await new Promise((r) => setTimeout(r, 50));
expect(store.synced).toBe(true);

// RIGHT — wait for what you actually need, bounded so it still FAILS when it never happens
startSync();
await until(() => store.synced, 3000);
expect(store.synced).toBe(true);
```

`until` = poll the condition every few ms, throw after the bound. Bounded is the point: an unbounded wait turns a bug into a hang. (`@broberg/test-waits` will ship one; until then a 5-line helper in the repo's test utils.) Prefer an event the code already emits (`await once(emitter, "done")`, a returned promise) over polling.

**Only two fixed waits are right, and they are MARKED on the same line:**
- a 0 ms flush of the microtask/macrotask queue — `await new Promise((r) => setTimeout(r, 0)); // fixed-wait: flush`
- a NEGATIVE wait that proves nothing happens within N ms — `await sleep(200); // fixed-wait: proves no second call within 200 ms`

A gate enforces it (cardmem `scripts/ci/test-waits.ts`, `@broberg/test-waits` for every repo): a NEW unmarked `setTimeout(fn, 50)`, `sleep(50)`, `wait/delay/pause(50)`, `Bun.sleep(50)` in a test file blocks the deploy. Existing ones sit in a baseline that may only shrink. Never «fix» the gate by raising the baseline or adding a marker with no real reason.

## 2. Every test must be able to go red

A test nobody has seen fail proves nothing — it may not run, may assert on the wrong thing, or may be fed empty data that passes everything.
- Write it FIRST against the bug and watch it fail, then fix. Say in the commit that it was red first.
- For a guard or a check: add a negative control (a fixture that MUST fail) next to the positive one.
- For rules that matter, a mutation per rule: break the code on purpose, run, see exactly that test go red, restore. Two mutations that redden the same set of tests means one test is carrying both — split it.
- «0 tests ran», «0 files scanned», an empty result list: treat as RED, never as clean. Count what you checked and fail when the count is suspiciously small.

## 3. A test database is built from the app's own migrations

Build it the way production is built: run the app's migrations (e.g. `applyMigrations(db)`), never a hand-written `CREATE TABLE` in the test. Inline DDL is a COPY of the schema; the day a column is added the test passes against a table production does not have. cardmem broke its deploy gate on exactly this three times (D-ce7ec7). Seed data goes through the same code paths the app uses, not raw INSERTs that skip its rules.

## 4. No test depends on another test

- **Order:** each test sets up what it needs and cleans up after itself. A test that only passes after another one ran is two bugs. Run the file alone and in a different order before you trust it.
- **Module mocks leak:** `mock.module(...)` (bun) / `vi.mock` hoisted at file level can outlive the file in a shared worker. Mock at the narrowest scope, restore in `afterEach`/`afterAll`, and never rely on a mock another file installed.
- **Globals leak:** anything that replaces globals (fetch, window, document, timers, `process.env`) is restored and AWAITED: `afterAll(async () => { await GlobalRegistrator.unregister(); })` — an un-awaited `void GlobalRegistrator.unregister()` restored the real globals in the middle of the NEXT file and was the real cause of a flake hunted for hours (cardmem-F485.17). Fake timers are always switched back to real ones.
- **Shared state:** no shared on-disk DB file, port or temp dir between files — each gets its own (`:memory:`, a fresh temp dir, port 0).

## 5. When a test is red or flaky

1. Read the whole failure, every exit code — not the last line.
2. Run it alone, then the whole file, then the suite; if only the suite fails, suspect rule 4 (a leak from another file).
3. A test that passes on retry is NOT fixed. Find the race (usually rule 1 or 4) and remove it. Never add a retry, a longer sleep, `.skip`, or a looser assertion to make it green — that hides the bug and is forbidden (no quick fixes).
4. If it only fails on CIrkus: assume slowness exposed a race, not that the runner is broken. Reproduce under load locally (run the suite twice in parallel) before blaming the machine.

## Before you hand off a card with tests

- [ ] No new unmarked fixed wait (the gate passes).
- [ ] The new test was red before the fix (or has a negative control / mutation that is).
- [ ] DB from migrations, no inline DDL.
- [ ] Passes alone, in the full suite, and in a second run.
