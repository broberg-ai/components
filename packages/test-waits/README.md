# @broberg/test-waits

No test waits on the clock. A test that starts work, sleeps a fixed N ms and then asserts is green on a fast laptop and red on a busy CI runner — with the same code. On 9 Dec 2026 that pattern stopped four cardmem deploy trains on CIrkus. This package is the gate against it, plus the helper to do it right. The rules behind it are the fleet's `test-runbook` skill.

## The gate

```bash
npx test-waits                 # from the repo root; exit 1 on a new unmarked fixed wait
npx test-waits --write         # lower the baseline to today's counts (never raises it)
```

It reads every test file `git ls-files` knows (`*.test.{ts,tsx,js,jsx,mjs,cjs}`, or your `--pattern`s) and refuses:

- a fixed wait — `setTimeout(fn, 50)`, `sleep(50)`, `wait/delay/pause/later(50)`, `Bun.sleep(50)` — that is not marked;
- `void GlobalRegistrator.unregister()` — an un-awaited unregister restores the real globals in the middle of the NEXT test file.

A fixed wait that is RIGHT carries a reason on its line:

```ts
await new Promise((r) => setTimeout(r, 0)); // fixed-wait: flush
await sleep(200); // fixed-wait: proves no second call within 200 ms
```

Existing waits live in `test-waits-baseline.json` (`{ "path/to/a.test.ts": 3 }`) — a count that may only shrink. A file may not gain an unmarked wait, and a file that drops below its baseline must lower it (`--write`) in the same change.

Options: `--baseline <file>` · `--min-files <n>` (fail when fewer test files are found — a near-empty list is a broken enumeration, not a clean repo) · `--exclude <file>` (e.g. a gate's own test that quotes waits as data) · `--pattern <glob>`. An unknown option is an error (exit 2), never ignored.

Put it in the test chain that blocks your deploy, e.g. `"test": "test-waits && vitest run"`.

## Wait for the condition instead

```ts
import { until } from "@broberg/test-waits";

startSync();
await until(() => store.synced, 3000);   // resolves the moment it holds; throws after 3 s
```

`until(cond, timeoutMs, { interval?, message? })` — `cond` may be async. Bounded on purpose: an unbounded wait turns a bug into a hang, so a non-positive timeout is refused.

## Library

`checkTestWaits({ root, baseline?, write?, patterns?, exclude?, minFiles? })` → `{ ok, report, total, files }` — the CLI's verdict, callable from your own suite. Also `unmarkedWaits(src)`, `unawaitedUnregister(src)`, `FIXED_WAIT`, `MARKER`.

Ported from cardmem's `scripts/ci/test-waits.ts` (cardmem-F485.17); components-F120.2.
