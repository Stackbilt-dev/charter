---
title: "CLI Reference"
section: "charter"
order: 2
color: "#f59e0b"
tag: "02"
---

# CLI Reference

Use `npx charter ...` if Charter is installed as a local dev dependency. Use `charter ...` if installed globally.

## Governance Commands

### charter validate

Checks commit trailers for governance compliance. Every commit should carry a `Governed-By:` trailer linking it to an ADR or governance decision.

```bash
npx charter validate                       # check recent commits
npx charter validate --ci                  # CI mode — exits 1 on violations
npx charter validate --ci --format json    # machine-readable output
npx charter validate --range HEAD~5..HEAD  # specific commit range
```

JSON output includes `policyOffenders` (missing required trailers) and `riskOffenders` (high-risk paths without governance), plus `effectiveRangeSource` and `defaultCommitRange` for agent transparency.

With `git.requireTrailers` enabled, trailer presence is evaluated per commit. A
trailer on one commit does not satisfy other commits in the selected range.

### charter drift

Scans the codebase for deviations from your blessed stack patterns. Detects unapproved dependencies, frameworks, and patterns defined in `.charter/patterns/*.json`.

```bash
npx charter drift                         # scan + print report
npx charter drift --ci --format json      # CI mode
npx charter drift --path ./packages       # scan a specific directory
```

### charter audit

Generates a governance posture report: risk score, governed commit ratio, recent violations, and trend data. Policy score uses configurable section coverage.

```bash
npx charter audit
npx charter audit --format json
npx charter audit --range HEAD~10..HEAD
```

### charter classify

Classifies a subject or change request into a governance scope.

| Scope | Meaning |
|---|---|
| `SURFACE` | UI/copy only, low risk |
| `LOCAL` | Contained to one module |
| `CROSS_CUTTING` | Touches multiple systems, requires ADR |

A subject that matches a contract pattern is `CROSS_CUTTING`, even when it also matches a `SURFACE` word such as "rename". The patterns lean toward escalation: a false `CROSS_CUTTING` costs a review, a false `LOCAL` lets a break through. The patterns are: a JSON field, key, property, schema or output (`JSON field`, `key in … output`); `--format json`, `--json` or the output format; exiting with a code (`exit 2 instead of 1`, `exits non-zero`); an exit code or status followed by a number, directly, after `=` or `:`, or after one of `is`, `are`, `to`, `of`, `now`, `become(s)`, `was` or `from`, which may follow up to four other words (`exit status 2 on usage errors`, `the exit code is now 2`, `exit code for usage errors is 2, not 1`, `use exit code 2`); one flag renamed or removed (`rename --ci`, `--ci → --check`, `--ci is now --check`); MCP tool output; a `type!:` marker with a Conventional Commits type on any line (`feat(cli)!:`, `feat(cli) !:`, `[skip ci] feat!:`, `* feat!:` in a squashed body; not `TODO!:`); and a `BREAKING CHANGE:` or `BREAKING CHANGES:` footer. So is a rename, remove, drop, delete, deprecate, replace, change, restructure or reshape verb (`change`, `changed`, `changing`; `changes` only right after the noun, as in `MCP tool changes`), within six words on the same line, of evidence `JSON` (or a `JSON report`, `payload` or `body`), an exit or status code, a CLI flag named as a flag or option (`--json flag`, `json flag`, `--ci to --check`), a subcommand, an MCP tool (`MCP charter_context tool`, or `tool` in an `(mcp)`-scoped commit), an exported symbol, an output field or an API response body. These do not count: a bare `--flag` after `drop`, or followed by more words, in a build command (`drop --frozen-lockfile`, `remove --frozen-lockfile from install`); a code or response you read without a change verb or a number (`handle non-zero exit code from git`); config and cache JSON (`tsconfig json`, `cache JSON`); and commits typed `docs`, `test`, `style`, `ci`, `chore(deps)` or `build(deps)`, unless a line carries a `type!:` marker or a `BREAKING CHANGE:` footer. Each match is listed in `signals` as `Contract pattern: <what matched>`. Confidence is `HIGH` when the matches cover two or more concepts (two cross-cutting patterns, or for example a `!:` marker and a flag in `feat(cli)!: rename --ci`), and never lower than the cross-cutting patterns alone give. The wording is a heuristic. It misses `rename verdict field to status` (no JSON or output named), `process.exit(2)` and an MCP tool that is not called one. It also misses a bare flag named before its verb (`--ci renamed to --check`, `--ci was removed`), a flag in double backticks or quotes or after a colon (``` option ``--config`` ```, `option "--config"`, `options: --config`), an exported name without backticks or in quotes (`rename exported heuristicClassify`, `exported 'foo'`, `exported "foo"`), a backticked name after `public` or `export` (`` public `foo` ``, `` export `foo` ``) and `output` named without `JSON`, `field` or `key` (`rename verdict to status in adf evidence output`). Among breaking markers and footers, it misses a marker or footer indented with a no-break space, BOM or zero-width space, or after a NEL, VT or FF instead of a line break; a marker after a `+ `, `1. ` or `> ` prefix, after a gitmoji, `fixup! ` or `revert: ` prefix (`💥 feat!:`, `fixup! feat!:`, `revert: feat!:`), or with a bracketed or nested scope (`feat[cli]!:`, `feat(cli(x))!:`); a footer after any list or quote prefix (`- `, `* `, `+ `, `1. `, `> `); and a footer with the spec's ` #` separator (`BREAKING CHANGE #123`). It wrongly raises another program's exit code (`fix: retry when git exits 128`, `fix: handle exit code 128 from git`), an example `feat!:` or `BREAKING CHANGE:` line quoted inside a code block (it still counts), `chore: remove --frozen-lockfile`, `replace JSON with YAML for internal cache`, `feat: document exit codes 0, 1 and 2`, an option or exported name being added with a later breaking verb (`feat(cli): add option --force to replace existing files`, `` feat: add exported `parse` to replace regex helper ``) and any mention of `--json`. Only the text you pass is read, so a `BREAKING CHANGE:` footer counts only if you pass the commit body too; a whole body is noisier than the subject, because bodies explain changes in terms of exit codes, JSON keys and flags. Quote a subject that contains flags, as in the last example; the argument after the first `--format` and the first `--config` is their value and never part of the subject, so a command with only flags and their values, such as `charter classify --format json` or `charter classify --config .charter`, is a usage error (exit 2). A quoted argument that contains whitespace is subject text even if it starts with `--`, so `charter classify "--ci is now --check"` is classified (exit 0) instead of being a usage error; a bare `--flag` is still read as a flag.

```bash
npx charter classify "add OAuth callback flow"
npx charter classify "migrate auth provider" --format json
npx charter classify "fix(cli): rename verdict to status in adf evidence JSON"   # CROSS_CUTTING
npx charter classify "fix(cli): rename --ci to --check" --format json            # quoted: the subject has flags
```

### charter hook

Installs git hooks that normalize governance trailers at commit time.

```bash
npx charter hook install --commit-msg
```

### charter setup

Bootstraps `.charter/` config and optionally writes CI workflow scaffolding.

```bash
npx charter setup --detect-only --format json
npx charter setup --ci github --yes
npx charter setup --preset fullstack --ci github --yes
```

Setup-specific options:

- `--ci github` — generate the GitHub Actions governance workflow (`.github/workflows/charter-governance.yml`). An existing workflow is refreshed only when it is the current Charter template (a switch between the npm and pnpm forms is named); an older Charter template or a hand-edited workflow is kept with a warning, and `--force` replaces it after backing it up to `.charter/.backup/`
- `--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>` — stack preset (`minimal`: no stack modules and no patterns; what detection picks when it finds no framework)
- `--detect-only` — preview detection results without writing files
- `--no-dependency-sync` — skip rewriting `@stackbilt/cli` devDependency

### charter init

Scaffolds the `.charter/` config directory without running the full setup workflow.

```bash
npx charter init
npx charter init --preset worker
```

### charter doctor

Checks CLI installation and repository config health. Validates ADF readiness: manifest existence, manifest parse, default-load module presence, and sync lock status. Strict trailer configuration also warns when no active hook or GitHub Actions workflow enforces trailers: a hook or workflow that invokes `charter validate --ci`, or the commit-msg trailer gate installed by `charter hook install --commit-msg`. A commit-msg hook installed before the gate existed only normalizes trailers that are already present; re-run the install to replace it.

```bash
npx charter doctor
npx charter doctor --format json
```

### charter why

Prints a quick explanation of Charter's governance value and adoption ROI.

```bash
npx charter why
```

## ADF Commands

ADF (Attention-Directed Format) is Charter's modular AI context compiler. These commands manage the `.ai/` directory.

### charter adf init

Scaffolds `.ai/` directory with `manifest.adf`, `core.adf`, `state.adf`, and starter `frontend.adf`/`backend.adf` modules. The scaffolded `core.adf` includes a `[load-bearing]` CONSTRAINTS section and a `METRICS [load-bearing]` section with starter LOC ceilings.

```bash
npx charter adf init
npx charter adf init --ai-dir ./context    # custom directory
npx charter adf init --force               # merge the template into existing files
npx charter adf init --reset-adf --yes     # replace existing files (backed up to .ai/.backup/)
```

### charter adf fmt

Parses and reformats ADF files to canonical form. Enforces emoji decorations, canonical section ordering, and 2-space indent.

```bash
npx charter adf fmt .ai/core.adf --write   # reformat in-place
npx charter adf fmt .ai/core.adf --check   # CI: exit 1 if not canonical
npx charter adf fmt --explain              # canonical section ordering
```

### charter adf patch

Applies typed delta operations to ADF files. Agents issue patches instead of rewriting entire files — preventing silent memory corruption.

```bash
npx charter adf patch .ai/state.adf --ops '[{"op":"ADD_BULLET","section":"STATE","value":"Reviewing PR #42"}]'
npx charter adf patch .ai/state.adf --ops-file patches.json
```

**Operations:** `ADD_BULLET`, `REPLACE_BULLET`, `REMOVE_BULLET`, `ADD_SECTION`, `REPLACE_SECTION`, `REMOVE_SECTION`, `UPDATE_METRIC`.

### charter adf create

Creates a module file and registers it in `manifest.adf` under `ON_DEMAND` or `DEFAULT_LOAD`.

```bash
npx charter adf create arcana.adf --triggers "reading,spread,card"
npx charter adf create governance.adf --load default
```

### charter adf bundle

Resolves manifest modules for a given task and outputs merged context with token estimate. Only loads modules whose trigger keywords match the task.

```bash
npx charter adf bundle --task "Fix the React login component"
npx charter adf bundle --task "Add REST endpoint" --format json
```

JSON output includes `triggerMatches` (with `matchedKeywords` and `loadReason`), `unmatchedModules`, `missingModules`, `tokenEstimate`, `tokenBudget`, `tokenUtilization`, and `perModuleTokens`.

### charter adf sync

Verifies source `.adf` files match locked hashes, or updates the lock file.

```bash
npx charter adf sync --check               # CI: exit 1 on drift
npx charter adf sync --write               # update .adf.lock
npx charter adf sync --check --format json
```

### charter adf evidence

Validates metric constraints and produces a structured evidence report. The core of Charter's ADF governance pipeline.

```bash
npx charter adf evidence --auto-measure                     # full report
npx charter adf evidence --auto-measure --ci --format json  # CI gating
npx charter adf evidence --task "auth module" --auto-measure
npx charter adf evidence --context '{"entry_loc": 142}'
npx charter adf evidence --context-file metrics.json
```

**`--auto-measure`** counts lines in source files referenced by the manifest `METRICS` section and injects them as context overrides.

**Constraint semantics:** `value < ceiling` = pass, `value === ceiling` = warn, `value > ceiling` = fail.

**CI mode:** exits 1 on any constraint failure. Warnings (at boundary) surface in the report but do not fail the build.

When a constraint fails, text output ends with a repair block: the measured file, the number against its ceiling, the module that declares the ceiling, the smallest repair, the first test to run (or `unknown`) and the exact command to rerun. Changing a ceiling is the owner's decision, not a repair. JSON has the same block in `gateRepair.lines`. If the failing number came from inline `--context`, replace the old value in the rerun command with the real new one before running it.

The CI workflow prints this block. The generated pre-commit hook does too, unless `package.json` has a `verify:adf` script, which it runs instead. The script that `charter setup` and `charter bootstrap` now write prints the same block. An older generated script prints JSON, with the same lines in `gateRepair.lines`. A custom script prints whatever it runs. If it does not run `charter adf evidence`, the hook prints no block and does not check ceilings.

Output includes constraint results, weight summary (load-bearing / advisory / unweighted), sync status, advisory-only warnings, and a `nextActions` array.
When stale baselines are detected, JSON output includes `staleBaselines` entries with `baseline`, `current`, `delta`, `recommendedCeiling`, and `rationaleRequired`.

### charter adf metrics recalibrate

Re-measures LOC from manifest metric sources and recalibrates metric values/ceilings using a configurable headroom policy.

```bash
npx charter adf metrics recalibrate --headroom 15 --reason "Added new built modules after scope increase" --dry-run
npx charter adf metrics recalibrate --headroom 20 --auto-rationale
```

- Writes metric rationale entries into a `BUDGET_RATIONALES` section.
- `--reason` (or `--auto-rationale`) is required for recalibration updates.

### ADF Automation Gate

For deterministic LM-agent enforcement, run:

```bash
npx charter doctor --adf-only --ci --format json
npx charter adf evidence --auto-measure --ci --format json
```

`doctor --adf-only` validates thin-pointer routing, required manifest wiring, and module parseability. `adf evidence --ci` validates measurable ceilings.

### charter telemetry report

Summarizes passive local Charter usage telemetry from `.charter/telemetry/events.ndjson`.

```bash
npx charter telemetry report --period 24h
npx charter telemetry report --period 7d --format json
```

- Captured on each CLI run unless turned off: timestamp, command path, flag names, output format, duration, exit code. Of the command line, only names Charter defines are stored, never any other value or argument. `CHARTER_SESSION_ID` is stored as given, if it is set.
- `adf bundle`, `adf context` and the `charter serve` tool `getProjectContext` also store which triggers the task or keywords, and the file names, matched, and module file names and triggers from the manifest. `adf evidence` stores the module file name and metric name of each metric over its ceiling. No source code is captured.
- `"telemetry": { "keepUnmatchedKeywords": true }` in `.charter/config.json` stores every word as typed, which `charter adf suggest` needs to find missing triggers. The words can include a password or a name.
- Turn it off (3.0.0 and later) with `--no-telemetry`, `CHARTER_TELEMETRY=0` or `DO_NOT_TRACK=1`.

## Analysis Commands

### charter blast

Computes the blast radius of a change: which files transitively depend on the given seed files?

```bash
npx charter blast src/kernel/dispatch.ts                    # default depth 3
npx charter blast src/a.ts src/b.ts --depth 4               # multi-seed
npx charter blast src/foo.ts --format json                  # structured output
npx charter blast src/foo.ts --root ./packages/server       # scan a subdirectory
```

- `<file>` — one or more seed file paths (positional, required)
- `--depth <n>` — max BFS depth through the reverse dependency graph (default: `3`)
- `--root <dir>` — project root to scan (default: `.`)

Walks the source tree under `--root`, extracts imports from every TS/JS file (ES modules, CommonJS, dynamic `import()`, re-exports; comments stripped), and BFS-traverses the reverse graph from each seed. Auto-detects tsconfig path aliases including `extends` chains. Handles ESM `.js → .ts` rewrite, `src/index.*` monorepo fallback, cycles.

Output reports affected files, `hotFiles` (top 20 most-imported — architectural hubs), and a depth histogram. Blast radius ≥20 files triggers a `CROSS_CUTTING` warning in text mode.

Zero runtime dependencies. No LLM calls. No TypeScript compiler API.

### charter surface

Extracts the API surface of a project: HTTP routes and database schema tables.

```bash
npx charter surface                                 # text summary
npx charter surface --format json                   # machine-readable
npx charter surface --markdown                      # for .ai/surface.adf injection
npx charter surface --root ./packages/worker        # scan a subdirectory
npx charter surface --schema db/schema.sql          # explicit schema path
```

- Detects routes in Hono, Express, and itty-router (requires path prefix `/`; strips comments before scanning).
- Parses D1/SQLite `CREATE TABLE` statements with column flags (`PRIMARY KEY`, `NOT NULL`, `UNIQUE`, `DEFAULT`, parameterized types).
- Ignores `__tests__/`, `*.test.*`, `*.spec.*` to avoid false positives from fixtures.
- `--markdown` output is ideal for auto-generating `.ai/surface.adf` modules or injecting API context into autonomous task runner mission briefs.

Returns exit code `2` if no routes or schema tables are detected (surface is designed for Cloudflare Worker / Hono / Express projects).

## Global Flags

| Flag | Effect |
|---|---|
| `--config <path>` | Path to `.charter/` directory (default: `.charter/`) |
| `--format json` | Machine-readable output with stable schemas |
| `--ci` | Non-interactive, deterministic exit codes |
| `--yes` | Accept all prompts (for automation) |
| `--preset <name>` | Stack preset (`worker`, `frontend`, `backend`, `fullstack`, `docs`, `rust-wasm`, `minimal`) |
| `--detect-only` | Setup mode: detect stack/preset and exit |
| `--no-dependency-sync` | Setup mode: do not rewrite `@stackbilt/cli` devDependency |

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Success / pass |
| `1` | Policy violation (CI mode: governance threshold breached) |
| `2` | Runtime / config / usage error |
