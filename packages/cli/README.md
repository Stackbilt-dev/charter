# @stackbilt/cli

**The context compiler for AI coding agents.** Write your project rules once, route only relevant context to each task, and compile the same modular `.ai/` source for Claude Code, Codex, Cursor, and Gemini.

> **This is the only package most users need.** One install gives you the full Charter Kit toolkit.

Start with a read-only audit. It changes no tracked project files and requires no account. Like every Charter command, it logs its name, flag names (not their values), duration and exit code to `.charter/telemetry/` on your machine, and `adf bundle`, `adf context` and `charter serve` also log your manifest's triggers and module file names, and which triggers the task, keywords and file names matched. `adf evidence` logs the module and metric name of each metric over its ceiling. To turn that off, set `CHARTER_TELEMETRY=0` or `DO_NOT_TRACK=1`, or pass `--no-telemetry` (3.0.0 and later; earlier versions have no opt-out):

```bash
npx @stackbilt/cli score
```

Charter grades the repository's agent configuration, grounding, architecture, testing, governance, and freshness, then returns the five highest-impact fixes. The audit runs locally without LLM or product network calls.

When you are ready to adopt it:

```bash
npx @stackbilt/cli bootstrap --yes
# bootstrap writes thin pointers; --mode compiled switches them to compiled output
npx charter adf compile --target all --write --mode compiled
```

`bootstrap` detects the stack, creates modular `.ai/` context, and migrates existing `CLAUDE.md`, `.cursorrules`, and `GEMINI.md` rules. The compiler produces each supported vendor file from that shared source.

See the [reproducible context-routing benchmark](https://github.com/Stackbilt-dev/charter/tree/main/examples/context-routing-benchmark) for pinned tasks, raw fixtures, expected results, and measurement limitations. The broader [Charter Evidence Register](https://github.com/Stackbilt-dev/charter/blob/main/papers/charter-evidence-2026-08.md) separates reproducible results from observational evidence and publishes the current exact-routing failures: 29/38 sessions match every reviewed module count. These measurements establish deterministic preservation, routing behavior, and relative context size; they do not establish improved model adherence or code quality. ADF itself is a [vendor-neutral open specification](https://github.com/adf-spec/adf); Charter is its TypeScript reference implementation.

## Install (Recommended)

```bash
npm install --save-dev @stackbilt/cli
```

If using a pnpm workspace root:

```bash
pnpm add -Dw @stackbilt/cli
```

Use with `npx` in each repository:

```bash
npx charter score
npx charter bootstrap --yes
npx charter adf compile --target all --write --mode compiled
npx charter setup --detect-only --format json
npx charter setup --ci github --yes
npx charter doctor --format json
npx charter validate --ci --format json
npx charter drift --ci --format json
npx charter audit --format json
```

Global install is optional if you want `charter` available system-wide:

```bash
npm install -g @stackbilt/cli
```

This pulls in all Charter Kit packages automatically. Use `charter setup` inside each repo to scaffold governance baseline files.
Upgrade existing repos with:

```bash
npm install --save-dev @stackbilt/cli@latest
npx --no-install charter --version
```

Coming from 1.x? `adf compile --write` now converts pointer files only with `--mode compiled`, and installed git hooks need a re-install. Follow [Upgrading to 2.0](https://github.com/Stackbilt-dev/charter/blob/main/docs/upgrading-to-2.0.md).

For CI pipelines, install as a dev dependency:

```bash
npm install --save-dev @stackbilt/cli
```

Requires Node >= 18.

## Quick Start

```bash
charter score          # read-only AI-readiness grade + prioritized fixes
charter bootstrap      # detect stack, create .ai/, migrate existing agent rules
charter adf compile --target all --write  # re-render compiled-mode vendor files from .ai/ (keeps your ## Environment notes)
charter adf compile --target all --write --mode compiled  # switch pointer files to compiled output
charter adf vendor status  # show each vendor file's mode (pointer, compiled, unmanaged)
charter adf vendor restore CLAUDE.md  # rewrite one pointer from its template (refuses if content would be lost)
charter adf vendor rename-legacy  # rename a pre-#297 agents.md to AGENTS.md (stages a git mv; moves its VENDORS entry)
charter                # quick value/risk snapshot + next action
charter why            # why teams adopt Charter and expected payoff
charter setup          # bootstrap .charter/ directory + policy baseline
charter doctor         # check CLI + config health
charter validate       # validate commit governance trailers
charter drift          # scan for blessed-stack drift
charter audit          # generate governance audit report
charter classify "migrate auth provider"
charter hook install --commit-msg
charter adf init             # scaffold .ai/ context directory
charter adf fmt .ai/core.adf # reformat ADF to canonical form
charter adf bundle --task "fix React component"
charter adf migrate --dry-run  # preview agent config → ADF migration
charter adf sync --check     # verify .adf files match locked hashes
charter adf evidence --auto-measure --format json  # validate metric ceilings
charter telemetry report --period 24h --format json  # passive local usage summary
charter blast src/foo.ts --depth 3  # reverse dep graph → files affected by changing this seed
charter surface --markdown          # extract routes (Hono/Express) + D1 schema as markdown
```

## Human Onboarding (Copy/Paste)

Run this in the target repository:

```bash
npm install -g @stackbilt/cli
charter
charter setup --ci github
charter classify "describe the planned change"
charter doctor --format json
charter validate --format text
charter drift --format text
charter audit --format text
```

This ensures people immediately see:
- what Charter is doing in their repo
- where baseline files were created (`.charter/*`)
- how policy checks behave before merge

## LM Agent Onboarding (Deterministic)

Use JSON output and explicit CI semantics:

```bash
charter --format json
charter setup --ci github --yes --format json
charter setup --ci github --yes --no-dependency-sync --format json
charter doctor --format json
charter validate --format json --ci
charter drift --format json --ci
charter audit --format json
```

Agent handling contract:
- `exit 0`: pass
- `exit 1`: policy violation (action required)
- `exit 2`: runtime/usage failure

Agent decision rules:
- If `mixedStack: true`, use `--preset fullstack`.
- If framework signals look wrong, inspect `detected.sources` and rerun setup with an explicit `--preset`.
- Treat `validate --ci` and `drift --ci` as blocking checks.
- `validate` and `audit` both report commit range explicitly so coverage numbers are comparable.
- Use `validate.evidence.policyOffenders` for strict-trailer failures and `validate.evidence.riskOffenders` for threshold-based risk failures.
- `policyOffenders` are policy-context entries (not risk-rule findings); risk metadata is attached to `riskOffenders`.
- `validate.effectiveRangeSource` and `validate.defaultCommitRange` make implicit range behavior explicit for agents.

## LM Agent Ops Flow

```bash
# install in target repo
npm install --save-dev @stackbilt/cli@latest

# setup
npx charter setup --detect-only --format json
npx charter setup --ci github --yes --format json
npx charter classify "describe the planned change" --format json

# enforce on PR/build
npx charter validate --ci --format json
npx charter drift --ci --format json
npx charter audit --format json

# ADF context management
npx charter adf migrate --dry-run --format json
npx charter adf evidence --auto-measure --format json --ci
npx charter adf sync --check --format json
npx charter telemetry report --period 24h --format json

# recurring maintenance
npx charter doctor --format json
npx charter audit --format json
```

## Commands

### `charter` (no args)

Default first-run experience. Shows:
- repository governance baseline status
- commit governance coverage snapshot
- high-risk unlinked commit count
- one recommended next action

### `charter why`

Explains the adoption case in plain terms (problem, what Charter enforces, expected operational payoff).

### `charter setup`

Bootstrap `.charter/` with config, patterns, and policies. Optionally generates a GitHub Actions workflow.
This is the command that applies Charter governance into a repository.

```bash
charter setup --ci github --yes
charter setup --detect-only
charter setup --preset frontend
```

For mixed repos (for example Worker backend + React frontend under `client/`), prefer:

```bash
charter setup --detect-only
charter setup --preset fullstack --ci github --yes
```

Detection output includes `detected.sources` in JSON mode so agents can verify which manifests were scanned before applying a baseline.
Setup also adds optional root scripts when missing: `charter:detect`, `charter:setup`, `verify:adf`, `charter:doctor`, and `charter:adf:bundle`.
Setup JSON now includes `mutationPlan` and `appliedMutations` so side effects are explicit before/after apply.
Setup baseline mutation metadata now includes `configHashBefore`, `configHashAfter`, and `writesPerformed`.

### `charter init`

Scaffold `.charter/` config templates only. Supports `--preset worker|frontend|backend|fullstack|docs|rust-wasm|minimal`.

### `charter doctor`

Validate CLI installation, `.charter/` config, governance gate wiring, and ADF readiness (manifest existence, module parseability, sync lock status). Strict trailer configuration warns when no active hook or GitHub Actions workflow enforces trailers: a hook or workflow that invokes `charter validate --ci`, or the commit-msg trailer gate installed by `charter hook install --commit-msg`. A commit-msg hook installed before the gate existed only normalizes trailers that are already present; re-run the install to replace it.
Use `charter doctor --adf-only --ci` for strict ADF wiring gates in automation.
The `adf vendor mode` check compares each vendor file's `VENDORS` entry in `manifest.adf` with the file on disk. Files with no entry get one `INFO` line (record them with `charter adf vendor init`), so upgrading never fails `--ci`. A recorded mode the file contradicts, a recorded file that is missing, or a malformed or unknown entry is a `WARN`, which fails `--ci` and the pre-commit hook; each line names the fix. A hand-authored file recorded `unmanaged` no longer triggers the `adf agent config` warning.

### `charter validate`

Validate git commits for `Governed-By` and `Resolves-Request` trailers.

```bash
charter validate --ci --format json
charter validate --range HEAD~10..HEAD --format json
```

When `--range` is omitted, JSON includes `effectiveRangeSource` and `defaultCommitRange` so automation can trace default selection behavior.

With `git.requireTrailers` enabled, trailer presence is evaluated per commit. A
trailer on one commit does not satisfy other commits in the selected range;
`policyOffenders` identifies each missing commit.

Trailer formatting requirement:
- Governance trailers must be in one contiguous trailer block at the end of the commit message.
- A blank line inside the trailer section can make governance trailers unparsable by git trailer rules.

Valid:

```text
feat: ship governance checks

Governed-By: ADR-012
Resolves-Request: REQ-078
Co-Authored-By: Dev <dev@example.com>
```

Invalid (blank line splits the trailer block):

```text
feat: ship governance checks

Governed-By: ADR-012
Resolves-Request: REQ-078

Co-Authored-By: Dev <dev@example.com>
```

### `charter drift`

Scan files against blessed-stack patterns in `.charter/patterns/*.json`.

```bash
charter drift --path ./src --ci
```

JSON output includes `patternsCustomized` when pattern files declare customization metadata.

### `charter audit`

Generate a governance audit report covering trailers, risk, drift, and policy-section coverage quality.
Use `--range <revset>` to audit the same commit window used by validation in reviews.

If score is held down by trailer coverage, enforce `validate --ci` in PR checks and add commit-template guidance for required trailers.
Audit output includes whether preset pattern files are still uncustomized when metadata is present.

### `charter classify`

Classify a change as `SURFACE`, `LOCAL`, or `CROSS_CUTTING`.

```bash
charter classify "update button color"
```

A subject that matches a contract pattern is `CROSS_CUTTING`, even when it says "rename": a JSON field or output, `--format json`, an exit code given as a number (`exit 2 instead of 1`, `exit status 2`, `the exit code is now 2`), a renamed or removed CLI flag (`rename --ci`, `--ci → --check`, `--ci is now --check`, `remove the json flag`), subcommand, MCP tool or exported symbol, an API response body, or a `type!:` marker on any line / `BREAKING CHANGE:` footer. `signals` lists each such match as `Contract pattern: <what matched>`. Commits typed `docs`, `test`, `style`, `ci` or `chore(deps)` are not raised this way unless a line carries a `type!:` marker or a `BREAKING CHANGE:` footer. The wording is a heuristic that leans toward escalation, with known misses (`rename verdict field to status`, `process.exit(2)`) and false hits (another program's exit code such as `fix: retry when git exits 128`, an example `feat!:` line quoted in a code block, `chore: remove --frozen-lockfile`, any mention of `--json`); the full list is in the [`@stackbilt/classify` README](https://github.com/Stackbilt-dev/charter/blob/main/packages/classify/README.md). Quote a subject that contains flags: `charter classify "rename --ci to --check"`. Classifying a whole commit body is noisier than classifying the subject, because bodies explain changes in terms of exit codes, JSON keys and flags.

### `charter hook`

Install git hooks for commit-time governance ergonomics.

```bash
charter hook install --commit-msg
charter hook install --pre-commit
```

- `--commit-msg`: Install a commit-msg hook that normalizes `Governed-By` and `Resolves-Request` trailers using `git interpret-trailers`, and rejects a message carrying neither whenever `charter validate --ci` would fail it. The hook reads `.charter/config.json` with the same defaults as `charter validate`: `git.requireTrailers` is on unless set to a falsy value, `validation.citationStrictness` defaults to `FAIL`, and an unparseable file falls back to those defaults (the hook says so on stderr). It blocks under `FAIL` or `STRICT`, or with `ci.failOnWarn: true`, and only warns under advisory strictness. Two deliberate exceptions skip the gate with a stderr warning: no `.charter/config.json` at all, since the hook cannot tell the repo adopted Charter, and no `node` on `PATH`, since the config cannot be read. The hook strips `#` comment lines before checking, as `git commit` does with its default editor cleanup; with `-m` or `--cleanup=verbatim` git keeps them, so a trailer followed by a `#...` line can pass locally and still fail CI.
- `--pre-commit`: Install a pre-commit hook that tidies the staged vendor files, enforces ADF routing with `charter doctor --adf-only --ci --staged`, and then runs the `verify:adf` script when `package.json` has one (with `pnpm`, `yarn` or `npm`, chosen from the lockfile and what is installed), or `charter adf evidence --auto-measure --ci` otherwise. Inside the hook, that script's doctor reports vendor bloat as INFO because the scoped check already ran; run by hand or in CI it checks every vendor file. Only gates when `.ai/manifest.adf` exists — no-op otherwise. Tidy runs on each staged vendor file (`adf tidy --source`) and re-stages only the files it wrote. It skips, with a message, a file that also has unstaged changes, and skips tidy for that commit when it would write into a `.ai/` module with unstaged or untracked work. Skip it with `CHARTER_SKIP_TIDY=1`. Vendor bloat blocks the commit only in staged vendor files that tidy did not skip. Bloat in unstaged or skipped files is reported as INFO, and CI's plain `charter doctor --ci` still enforces it. Hooks installed before #320 re-stage all of `.ai/*.adf`, and hooks installed before #357 (and, in a repo with a `verify:adf` script, a hook from the first #357 fix) block on vendor bloat outside the commit. Re-run `charter hook install --pre-commit` to upgrade (`charter doctor` flags an old hook as INFO).
- `--force` (or global `--yes`) allows overwrite when a non-Charter hook already exists.
- Both flags can be passed together to install both hooks in one command.

### `charter adf`

ADF (Attention-Directed Format) context management. Replaces monolithic `.cursorrules`/`claude.md` files with a modular, AST-backed `.ai/` directory.

```bash
charter adf init [--ai-dir <dir>] [--force]
charter adf fmt <file> [--check] [--write]
charter adf patch <file> --ops '<json>' | --ops-file <path>
charter adf create <module> [--triggers "a,b,c"] [--load default|on-demand] [--ai-dir <dir>] [--force]
charter adf bundle --task "Fix React component" [--ai-dir <dir>]
charter adf sync --check [--ai-dir <dir>]
charter adf sync --write [--ai-dir <dir>]
charter adf evidence [--task "<prompt>"] [--ai-dir <dir>] [--auto-measure]
                     [--context '{"key": value}'] [--context-file <path>]
charter adf metrics recalibrate [--headroom <percent>] [--reason "<text>"|--auto-rationale] [--dry-run]
charter adf migrate [--dry-run] [--source <file>] [--no-backup]
                    [--merge-strategy append|dedupe|replace] [--ai-dir <dir>]
charter adf vendor status [--all] [--ai-dir <dir>]
charter adf vendor set <file> <pointer|compiled|unmanaged> [--dry-run] [--ai-dir <dir>]
charter adf vendor init [--dry-run] [--ai-dir <dir>]
charter adf vendor restore <file> [--dry-run] [--ai-dir <dir>]
charter adf vendor rename-legacy [--dry-run] [--ai-dir <dir>]
```

- `init`: Scaffold `.ai/` with `manifest.adf`, `core.adf`, `state.adf`, and starter `frontend.adf`/`backend.adf` on-demand module stubs. Core module includes a 500-line LOC guardrail metric by default.
- `fmt`: Parse and reformat to canonical ADF. `--check` exits 1 if not canonical. `--write` reformats in place. Default prints to stdout.
- `fmt --explain`: Print canonical section ordering used by the formatter.
- `patch`: Apply typed delta operations (ADD_BULLET, REPLACE_BULLET, REMOVE_BULLET, ADD_SECTION, REPLACE_SECTION, REMOVE_SECTION, UPDATE_METRIC). Accepts `--ops <json>` inline or `--ops-file <path>` from a file.
- `create`: Create an ADF module file and register it in `manifest.adf` under `DEFAULT_LOAD` or `ON_DEMAND` in one command.
- `bundle`: Read `manifest.adf`, resolve ON_DEMAND modules via keyword matching against the task, and output merged context with token estimate, trigger observability (matched keywords, load reasons), unmatched modules, and advisory-only warnings. Missing ON_DEMAND files are warnings in output (`missingModules` in JSON), while missing DEFAULT_LOAD files still fail.
- `sync --check`: Verify source `.adf` files match their locked hashes. Exits 1 if any source has drifted since last sync.
- `sync --write`: Update `.adf.lock` with current source hashes.
- `evidence`: Validate all metric ceilings in the merged document and produce a structured pass/fail evidence report. `--auto-measure` counts lines in files referenced by the manifest METRICS section. `--context` or `--context-file` inject external metric overrides that take precedence over auto-measured and document values. In `--ci` mode, exits 1 on constraint failures (warnings don't fail). Also reports stale-baseline warnings (baseline vs current delta + recommended ceiling) when baseline values drift significantly. The governance workflow template runs this automatically on PRs when `.ai/manifest.adf` is present.
- `metrics recalibrate`: Re-measure current LOC from manifest metric sources, propose and apply new ceilings using configurable headroom, and append rationale records to `BUDGET_RATIONALES`. Requires explicit rationale (`--reason`) unless `--auto-rationale` is used.
- `migrate`: Scan existing agent config files (CLAUDE.md, .cursorrules, AGENTS.md or legacy agents.md, GEMINI.md, copilot-instructions.md), classify content using the ADX-002 decision tree, and migrate into ADF modules. `--dry-run` previews the migration plan without writing files. `--source <file>` targets a single file. `--no-backup` skips `.pre-adf-migrate.bak` creation and, with `replace`, the copies in `.ai/.backup/`. `--merge-strategy` controls deduplication: `dedupe` (default, skip items already in ADF), `append` (always add), or `replace` (put the migrated text in place of the sections it goes to; the plan says how many items that removes). Environment-specific rules (WSL, PATH, credential helpers) are retained in the thin pointer. Each module that receives content is registered in `manifest.adf`: `core.adf` and `state.adf` under `DEFAULT_LOAD`, the rest under `ON_DEMAND` with triggers inferred from the migrated headings. Registration is append-only, so existing entries are never rewritten. The `CLAUDE.md` module index is refreshed to match, and the plan shows a `REGISTER` line per module.
- `vendor`: Show or record whether each vendor file (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `GEMINI.md`, `agents.md`, `copilot-instructions.md`) is a thin `pointer`, `compiled` output, or `unmanaged`. The record is a `VENDORS` list in `manifest.adf` (`  - CLAUDE.md: pointer`). `status` is read-only and shows each file's recorded mode, or the mode inferred from its markers when none is recorded. `set` records one file's mode; only the four compile targets may be `compiled`. `init` records the inferred mode of every vendor file on disk that has no entry yet, and never changes an existing one. `bootstrap`, `adf init --emit-pointers`, `adf migrate` and `adf compile --write` also record the mode of each file they write, without changing an existing entry (an explicit `adf migrate --source <file>` changes `unmanaged` to `pointer`). `restore <file>` rewrites one pointer from its template, keeping retained sections such as `## Environment`, and refuses whenever content would be lost (hand-authored content, bloat, or a compiled file that differs from what `.ai/` compiles to); a compiled file's retained sections are carried into the pointer. `rename-legacy` renames a pre-#297 lowercase `agents.md` to `AGENTS.md`: it moves the `VENDORS` key first, then renames in two steps; when git tracks the file both steps are `git mv`, so the rename is staged and `manifest.adf` (and `AGENTS.md`, when its title line was rewritten) is left for you to `git add`. Its only content edit is an exact `# agents.md` title line. It refuses (exit 1) when both spellings are tracked or are two files, when `agents.md` has uncommitted changes, when the two keys disagree, when the git index cannot be read, or when run below the repository root, and undoes itself if a step fails. `doctor` reports a tracked lowercase `agents.md` as INFO (`#302`). `adf compile --write` keeps your `## Environment` and other retained sections in a `charter:retained` block at the end of each compiled file, converts a pointer with notes without refusing, and refuses only over content it would not carry (`refused-bloated`, `refused-would-drop`) (`#303`). `adf compile`, `adf tidy`, `doctor`, `score`, `bootstrap` and `adf migrate` act on the record: for example, `bootstrap --force` never replaces a compiled or hand-authored vendor file, and bare `adf migrate` skips a file recorded `unmanaged` (`#318`).

### `charter blast`

Compute the blast radius of a change: which files transitively depend on the given seed files? Builds a reverse dependency graph (TS/JS imports — handles ESM `.js → .ts`, tsconfig path aliases including `extends` chains, `src/index.*` fallback, cycles, comments) and BFS-traverses up to a configurable depth.

```bash
charter blast src/kernel/dispatch.ts            # default depth 3
charter blast src/a.ts src/b.ts --depth 4       # multi-seed
charter blast src/foo.ts --format json          # structured output
charter blast src/foo.ts --root ./packages/x    # scan a subdirectory
```

Reports:
- `affected` — relative paths of transitively dependent files
- `hotFiles` — top 20 most-imported files in the graph (architectural hubs)
- `summary.totalAffected`, `summary.depthHistogram`

Blast radius ≥20 files triggers a `CROSS_CUTTING` warning — a signal for governance gates to escalate the change. Pure heuristic, no LLM calls, zero runtime dependencies. Backed by `@stackbilt/blast`.

### `charter surface`

Extract the API surface of a project: HTTP routes and database schema. Designed for Cloudflare Worker projects but works on any Node.js HTTP backend.

```bash
charter surface                                 # text summary
charter surface --format json                   # machine-readable
charter surface --markdown                      # for .ai/surface.adf injection
charter surface --root ./packages/worker        # scan a subdirectory
charter surface --schema db/schema.sql          # explicit schema path
```

Detects:
- **Routes** — Hono, Express, itty-router via regex (requires `/` path prefix; strips comments before scanning)
- **Schema** — D1/SQLite `CREATE TABLE` statements with column flags (pk, unique, nullable, default)

Ignores `__tests__/`, `*.test.*`, `*.spec.*` to avoid false positives from test fixtures.

Use cases: breaking change detection (diff surfaces before/after a PR), auto-generated AI context maps, deploy pipeline gates, mission brief fingerprinting for autonomous task runners. Backed by `@stackbilt/surface`.

### `charter telemetry`

Passive local observability for Charter/ADF usage. Unless it is turned off, every CLI run appends command metadata (timestamp, command path, flags, duration, exit code) to `.charter/telemetry/events.ndjson`.

```bash
charter telemetry report --period 24h
charter telemetry report --period 7d --format json
```

- `report`: aggregates events over a time window (`--period` supports `s|m|h|d`, for example `30m`, `24h`, `7d`).
- Privacy: the log stays on your machine, and no source code is captured. Of the command line, only command, subcommand, flag and output format names that Charter defines are stored, never any other value or argument. The environment variable `CHARTER_SESSION_ID` is stored as given, if it is set. `adf bundle`, `adf context` and the `charter serve` tool `getProjectContext` also store which triggers the task or keywords, and the file names, matched, with a count of the words that matched none, and module file names and triggers from the manifest. `adf evidence` stores the module file name and metric name of each metric over its ceiling. To store every word as typed, which `charter adf suggest` needs to find missing triggers, set `"telemetry": { "keepUnmatchedKeywords": true }` in `.charter/config.json`; those words can include a password or a name. Up to 3.0.1, every word was stored, and so was any argument that starts with a dash, such as `--flag=value`.
- Opt out (3.0.0 and later): pass `--no-telemetry`, or set `CHARTER_TELEMETRY=0` or `DO_NOT_TRACK=1`.

#### Evidence Example (from Charter's own repo)

Charter uses its own ADF system for self-governance. Running evidence with auto-measurement:

```bash
charter adf evidence --auto-measure --format json --ci
```

Produces constraint checks against live source file line counts:

```json
{
  "constraints": [
    { "metric": "adf_commands_loc", "value": 413, "ceiling": 500, "status": "pass", "source": "context" },
    { "metric": "adf_bundle_loc", "value": 154, "ceiling": 200, "status": "pass", "source": "context" },
    { "metric": "adf_sync_loc", "value": 204, "ceiling": 250, "status": "pass", "source": "context" },
    { "metric": "adf_evidence_loc", "value": 263, "ceiling": 300, "status": "pass", "source": "context" },
    { "metric": "adf_migrate_loc", "value": 453, "ceiling": 500, "status": "pass", "source": "context" },
    { "metric": "bundler_loc", "value": 415, "ceiling": 500, "status": "pass", "source": "context" },
    { "metric": "parser_loc", "value": 214, "ceiling": 300, "status": "pass", "source": "context" },
    { "metric": "cli_entry_loc", "value": 149, "ceiling": 200, "status": "pass", "source": "context" }
  ],
  "allPassing": true,
  "failCount": 0,
  "nextActions": []
}
```

`source: "context"` indicates values were auto-measured from source files (not from the document's static values). In `--ci` mode, exit code 1 is returned when any constraint fails.

## Global Options

| Option | Description | Default |
|---|---|---|
| `--config <path>` | Path to `.charter/` directory | `.charter/` |
| `--format <mode>` | Output: `text` or `json` | `text` |
| `--ci` | CI mode: exit non-zero on WARN or FAIL | off |
| `--yes` | Auto-accept safe setup overwrites | off |

Setup-only options:
- `--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>`: override auto-detected preset
- `--detect-only`: print stack detection result and selected preset without writing files
- `--no-dependency-sync`: skip rewriting `devDependencies["@stackbilt/cli"]` during setup

## Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Policy violation (CI mode) |
| 2 | Runtime or usage error |

## Related Packages

- `@stackbilt/types` -- shared enums and interfaces
- `@stackbilt/core` -- Zod schemas and sanitization helpers
- `@stackbilt/git` -- trailer parsing and commit risk assessment
- `@stackbilt/classify` -- heuristic change classification
- `@stackbilt/drift` -- blessed-stack pattern drift detection
- `@stackbilt/validate` -- citation validation and intent classification
- `@stackbilt/adf` -- ADF parser, formatter, patcher, and bundler
- `@stackbilt/blast` -- reverse dependency graph + blast radius analysis
- `@stackbilt/surface` -- API surface extraction (routes + D1 schema)
- `@stackbilt/ci` -- GitHub Actions integration helpers

## License

Apache-2.0

## Repository

[https://github.com/Stackbilt-dev/charter](https://github.com/Stackbilt-dev/charter)
