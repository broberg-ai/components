# Fleet secret gate (F090)

One gitleaks check every repo calls. It scans your **full git history** with
one shared config, and a finding fails the job.

## Use it (6 lines)

```yaml
# .github/workflows/secret-gate.yml
name: secret-gate
on: [push, pull_request]
jobs:
  secret-gate:
    uses: broberg-ai/components/.github/workflows/secret-gate.yml@secret-gate-v2.2
```

Then make it **block**: add `needs: secret-gate` to your deploy job, or mark
`secret-gate / secret-gate` as a required check in branch protection. A red
gate that nothing depends on stops nothing.

## What it does

1. **Self-test first.** It plants a fake GitHub token, Discord and Slack webhook
   and one fake per fleet key format (generated on the fly, never committed) and
   fails unless every one is found. A config that silently runs with zero rules, which is how a Discord
   webhook stayed in a public cms repo for six months, can no longer report clean.
2. **Scans every commit** with `gitleaks.toml` here: gitleaks' built-in rules
   (`useDefault = true`) plus Discord webhooks, which the built-ins miss, and the
   fleet's own formats (F090.6): `trail_`, `pa_`/`pi_`/`pk_`, `piw_`, `uk_`,
   `cfut_`, Fly `fm2_`/`fo1_`, `<prefix>_<64 hex>` apikeys, and high-entropy
   `Bearer` / `token=` / `key=` / `secret=` values.
3. Prints file, line, commit and rule for each finding, **never the value**
   (`--redact`), and keeps the report as a run artifact.

4. **(v2, F090.11) Refuses a data file.** Every file the push or pull request
   added or changed goes through `scan-data-files.sh`: a database (`.db`,
   `.sqlite`, its `-wal`/`-shm`), a copy or backup of one, a dump, a backup of
   `.env` or `.mcp.json`, an SQL file with more than 20 `INSERT` rows, or a large
   CSV/JSON export. Christian 29/11 (cardmem F452): no data file may ever reach
   GitHub. It is the CI half of the fleet pre-commit's layer 0, so a skipped hook
   still goes red. Only CHANGED files are checked: data a repo already tracks is
   not flagged here (that is cardmem F452.4's report). It proves itself first with
   `selftest-data-files.sh`, and "could not tell what changed" is red, never clean.

## A data file that is a genuine fixture

List its exact path, one per line, in `.data-file-allow` at your repo root (`#`
comments allowed). There are no globs: the allow covers one file, never a folder.
## The .gitignore block (v2.1, F090.12)

`secret-gate/scan-data-files.sh --gitignore-block` prints the gate's name rules
as a `.gitignore` block between fixed markers
(`# >>> broberg data-file gate (generated) >>>` … `# <<< broberg data-file gate <<<`),
generated from the same list the gate matches, so the two cannot drift. Source
files ABOUT a database (`chat.db.test.ts`) are re-included with narrow `!` lines.
Size/content rules (big exports, SQL dumps) stay gate-only. The gate matches
names case-insensitively; a `.gitignore` is case-sensitive on Linux, so `X.DB`
slips the ignore line but is still refused at commit and in CI.

Anything else: `git rm --cached -- <path>`, add it to `.gitignore`, and if it
held a secret, rotate it.

## A finding that is not a real secret

Read it first. If it is a deliberate fake (a test fixture), copy its
`Fingerprint` from the output into a `.gitleaksignore` file in your repo root,
one per line, with a `#` comment saying why. A new finding is never covered by an
old line.

**A real secret is rotated, not ignored.** Removing it from the file does not
remove it from history, and the history is public on a public repo.

## Run it locally

```bash
gitleaks git . --config <path-to>/secret-gate/gitleaks.toml --log-opts="--all" --redact
secret-gate/selftest.sh gitleaks secret-gate/gitleaks.toml
secret-gate/selftest-data-files.sh
secret-gate/scan-data-files.sh --paths $(git ls-files)   # every tracked file, not just changed ones
```

Pinned to gitleaks 8.30.1 in CI, with the binary verified by sha256.
