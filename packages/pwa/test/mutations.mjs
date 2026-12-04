// F054.7 — the mutation pass for the adapter option forwarding.
//
// The defect this package shipped was a hand-written option list in each
// adapter that had drifted from the core's. So the mutations reintroduce that
// list, one adapter at a time — if either can carry its own list again without
// a test noticing, the fix is a patch rather than a mechanism.
//
// Guards carried over from @broberg/theme's harness, both learned the expensive
// way on 2026-08-29: refuse to run on an uncommitted file (a killed run leaves
// the source mutated, and mutated source reads exactly like working source),
// delete the report before each run, and KEEP THE EXIT CODE — vitest writes
// `success: true` even when the process dies.
//
//   node test/mutations.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const REACT = join(HERE, 'src/react.tsx');
const PREACT = join(HERE, 'src/preact.tsx');
const CORE = join(HERE, 'src/index.ts');
const RASTER = join(HERE, 'src/raster.ts');
const CLI = join(HERE, 'src/cli.ts');
const OFFER = join(HERE, 'src/should-offer.ts');
const MANIFEST = join(HERE, 'src/manifest.ts');
const NATIVE = join(HERE, 'src/native.ts');
const STALE = join(HERE, 'src/stale-shell.ts');
const STAMP = join(HERE, 'src/sw-stamp.ts');

/** The 0.2.2 shape, verbatim: four names, and the two that mattered missing. */
const OLD_LIST = `    const updater = createPwaUpdater({
      swUrl: options.swUrl,
      pollIntervalMs: options.pollIntervalMs,
      reloadOnControllerChange: options.reloadOnControllerChange,
      disabled: options.disabled,
    });`;

const MUTATIONS = [
  {
    name: 'F021.14 the stamp line is dropped (every deploy ships the same worker bytes again)',
    file: STAMP,
    from: '  return `self.BROBERG_PWA_BUILD = ${JSON.stringify(id)};\\n${source}`;',
    to: '  return source;',
  },
  {
    name: 'F021.13 the origin check is dropped (a failing CDN script reloads the page)',
    file: STALE,
    from: '    if (url.origin !== w.location.origin || url.pathname.indexOf("/assets/") !== 0) return;',
    to: '    if (url.pathname.indexOf("/assets/") !== 0) return;',
  },
  {
    name: 'F021.13 the 30 s window is dropped (a genuinely missing asset reloads in a loop)',
    file: STALE,
    from: '      if (Date.now() - sidst < ${STALE_SHELL_WINDOW_MS}) return;\n',
    to: '',
  },
  {
    name: 'F021.13 a plain reload instead of a fresh address (the store answers with the same stale page)',
    file: STALE,
    from: '      w.location.replace(frisk.toString());',
    to: '      w.location.reload();',
  },
  {
    name: 'F021.9 the manifest icons[] keep pointing at the SVGs (iOS shows a screenshot again)',
    file: RASTER,
    from: '  const icons = set.icons.map((i) => ({ ...i, src: toPng(i.src), type: "image/png" }));',
    to: '  const icons = set.icons;',
  },
  {
    name: 'F021.9 no fonts loaded (a monogram icon renders as a blank square)',
    file: RASTER,
    from: 'font: { loadSystemFonts: true,',
    to: 'font: { loadSystemFonts: false,',
  },
  {
    name: 'F021.9 the CLI writes only the SVGs (the PNGs it prints are never on disk)',
    file: CLI,
    from: '  for (const f of raster.files) writeFileSync(join(out, basename(f.path)), f.content);\n',
    to: '',
  },
  {
    name: 'the react adapter keeps its own option list again (the 0.2.2 defect)',
    file: REACT,
    from: '    const updater = createPwaUpdater(options);',
    to: OLD_LIST,
  },
  {
    name: 'the preact adapter keeps its own option list again',
    file: PREACT,
    from: '    const updater = createPwaUpdater(options);',
    to: OLD_LIST,
  },
  // The identity the effect is keyed on. Drop it to a constant and a caller who
  // CHANGES an option mid-life silently keeps the old updater.
  {
    name: 'the effect key stops depending on the options',
    file: REACT,
    from: '  const key = optionsKey(options);',
    to: '  const key = "";',
  },
  // The core half: register stops being honoured even when forwarded. The first
  // version of this mutation was syntactically invalid and was "caught" by a
  // CRASH rather than by a test noticing — which the exit-code guard reported
  // honestly as "the suite did not complete" instead of as a red. That is the
  // guard doing its job on its own author.
  {
    name: 'the core ignores register and always registers',
    file: CORE,
    from: '    register = true,',
    to: '    register: _ignored = true,',
  },

  // ---- F054.8: cardmem's trap — a suite that passes against an INERT adapter ----
  // Their point: under happy-dom a hand-rolled setTimeout(...,0) flush never runs
  // Preact's rAF-scheduled effect, so an adapter test can agree with every
  // assertion while the component did nothing at all. These two mutations make
  // the adapter inert and demand a named red — if either survives, our adapter
  // suites cannot tell a working hook from one that never ran.
  {
    name: 'F054.8 the REACT adapter is inert — the effect may as well never have run',
    file: REACT,
    from: '    const updater = createPwaUpdater(options);',
    to: '    const updater = createPwaUpdater({ ...options, disabled: true });',
  },
  {
    name: 'F054.8 the PREACT adapter is inert — same trap, other entry point',
    file: PREACT,
    from: '    const updater = createPwaUpdater(options);',
    to: '    const updater = createPwaUpdater({ ...options, disabled: true });',
  },

  // ---- F054.8: the answer must be READ every tick, never remembered ----
  {
    name: 'F054.8 the POLL tick reads only AFTER update() resolves (hangs forever offline)',
    file: CORE,
    from: `        pollId = setInterval(() => {
          check();
          registration`,
    to: `        pollId = setInterval(() => {
          registration`,
  },
  {
    name: 'F054.8 the FOCUS tick stops re-deriving (the 0.2.3 shape, verbatim)',
    file: CORE,
    from: `    const tick = (): void => {
      check();
      registration.update().catch(() => {}).then(check, check);
    };`,
    to: `    const tick = (): void => {
      registration.update().catch(() => {});
    };`,
  },
  {
    name: 'F054.8 emit goes back to ONE-SHOT — the latch that caused all of this',
    file: CORE,
    from: `    if (next !== updateReady) {`,
    to: `    if (next && !updateReady) {`,
  },
  {
    name: 'F054.8 "Later" becomes a MUTE instead of a snooze',
    file: CORE,
    from: `      writeSnooze(Date.now() + snoozeMs);`,
    to: `      writeSnooze(Number.MAX_SAFE_INTEGER);`,
  },
  {
    name: 'F054.8 the snooze is never persisted, so a reload defeats it',
    file: CORE,
    from: `      else storage.setItem(SNOOZE_KEY, String(until));`,
    to: `      else void until;`,
  },
  {
    name: 'F054.8 optionsKey collapses a value JSON cannot express (predicted by its own docstring)',
    file: join(HERE, 'src/options-key.ts'),
    from: `      .map(([k, v]) => [k, identify(v)]),`,
    to: `      .map(([k, v]) => [k, v]),`,
  },
  // F054.9 — the first-install guard swallows the reload the user asked for.
  {
    name: "the applied flag no longer bypasses the first-install guard («Opdatér nu» does nothing again)",
    file: CORE,
    from: "    if (!hadController && !applied) {",
    to: "    if (!hadController) {",
  },
  {
    name: "an offered update whose worker already activated is a silent no-op again",
    file: CORE,
    from: "      if (updateReady) reloadOnce();",
    to: "",
  },
  // F021.11 — the four fixes the fleet reported.
  {
    name: "F021.11 a first install (waiting, nothing active) raises «Ny version klar» again",
    file: OFFER,
    from: "  if (!active) return false;\n",
    to: "",
  },
  {
    name: "F021.11 the English default body line is back",
    file: REACT,
    from: '  body: "",',
    to: '  body: "Reload to get the latest version.",',
  },
  {
    name: "F021.11 the PREACT banner gets the English default body back",
    file: PREACT,
    from: '  body: "",',
    to: '  body: "Reload to get the latest version.",',
  },
  {
    name: "F021.11 no root apple-touch icons (iOS shows a letter again)",
    file: RASTER,
    from: '["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"].map((path) => ({ ...apple, path }))',
    to: "[]",
  },
  {
    name: "F021.11 the CLI never writes the root icons",
    file: CLI,
    from: "  for (const f of raster.rootFiles) writeFileSync(join(root, basename(f.path)), f.content);\n",
    to: "",
  },
  {
    name: "F021.11 the apple-touch link loses sizes",
    file: MANIFEST,
    from: 'rel: "apple-touch-icon", sizes: "180x180",',
    to: 'rel: "apple-touch-icon",',
  },
  {
    name: "F021.12 the iOS icon keeps its alpha channel (App Store rejects it)",
    file: NATIVE,
    from: "  ihdr[9] = 2; // colour type: truecolour, NO alpha",
    to: "  ihdr[9] = 6;",
  },
  {
    name: "F021.12 the Android foreground fills the whole 108dp canvas (launcher masks crop it)",
    file: NATIVE,
    from: "export const ANDROID_SAFE_ZONE = 66 / 108;",
    to: "export const ANDROID_SAFE_ZONE = 1;",
  },
];

function redSet() {
  const out = join(HERE, 'node_modules/.mutation-report.json');
  rmSync(out, { force: true });
  let code = 0;
  try {
    execFileSync('npx', ['vitest', 'run', '--reporter=json', '--outputFile', out], {
      cwd: HERE,
      stdio: 'pipe',
    });
  } catch (err) {
    code = typeof err?.status === 'number' ? err.status : 1;
  }
  if (!existsSync(out)) return [`<the suite wrote no report at all — exit ${code}>`];
  const report = JSON.parse(readFileSync(out, 'utf8'));
  const failed = [];
  for (const suite of report.testResults ?? []) {
    for (const t of suite.assertionResults ?? []) if (t.status === 'failed') failed.push(t.fullName);
  }
  if (!failed.length && code !== 0) failed.push(`<the suite did not complete — exit ${code} (crash, OOM or hang)>`);
  return failed.sort();
}

{
  const dirty = execFileSync('git', ['status', '--porcelain', '--', 'src/'], {
    cwd: HERE,
    encoding: 'utf8',
  }).trim();
  if (dirty) {
    console.error(`::error::refusing to mutate uncommitted files — commit first.\n  ${dirty}`);
    process.exit(1);
  }
}

console.log('baseline (unmutated) …');
const baseline = redSet();
if (baseline.length) {
  console.error(`::error::${baseline.length} tests already fail before any mutation:\n  ${baseline.join('\n  ')}`);
  process.exit(1);
}
console.log('  0 failures — a clean baseline, so every red below is the mutation\n');

const seen = new Map();
let problems = 0;
// BEFORE the first mutation (F081.1). Written after it, the marker would leave
// open the exact window it exists to close.
writeMarker({ harness: "@broberg/pwa test/mutations.mjs", file: MUTATIONS[0].file });
try {
for (const m of MUTATIONS) {
  const original = readFileSync(m.file, 'utf8');
  if (!original.includes(m.from)) {
    console.error(`::error::mutation "${m.name}" did not match its target — the source moved.`);
    problems++;
    continue;
  }
  writeFileSync(m.file, original.replace(m.from, m.to));
  let red;
  try {
    red = redSet();
  } finally {
    writeFileSync(m.file, original);
    // F081.1 — a restore that FAILED is otherwise indistinguishable from one
    // that was not needed. Does not return on mismatch.
    assertRestored({ harness: "@broberg/pwa test/mutations.mjs", file: m.file, expected: original });
  }
  const key = red.join('|');
  if (red.length === 0) {
    console.log(`  UNCAUGHT  ${m.name}\n            nothing failed — this decision is undefended.`);
    problems++;
  } else if (seen.has(key)) {
    console.log(`  DUPLICATE ${m.name}\n            identical red set to "${seen.get(key)}".`);
    problems++;
  } else {
    seen.set(key, m.name);
    console.log(`  caught    ${m.name}  → ${red.length} red`);
    for (const t of red.slice(0, 2)) console.log(`              · ${t}`);
  }
}
} finally {
  clearMarker();
}
console.log('');
if (problems) {
  console.error(`::error::${problems} mutation(s) uncaught or indistinguishable.`);
  process.exit(1);
}
console.log(`✓ ${MUTATIONS.length} mutations, 0 uncaught, 0 identical red sets.`);
