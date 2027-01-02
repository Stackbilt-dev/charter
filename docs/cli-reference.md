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

**Default range detection:** When `--range` is omitted, Charter tries an available local `main..HEAD` or `master..HEAD` first, then falls back to a boundary at most five first-parent steps behind HEAD (or all reachable commits for a single-commit history). Counting first parents keeps that boundary valid on young merge histories; merge-side commits can make the selected set larger than five. This convenience fallback does not guarantee complete pull-request coverage. Generated CI workflows pass an explicit event base/head SHA range to both `validate` and `audit`, excluding GitHub's synthetic PR merge commit. Use `--range <base-sha>..<head-sha>` for complete coverage in a custom workflow.

JSON output includes `policyOffenders` (missing required trailers) and `riskOffenders` (high-risk paths without governance), plus `effectiveRangeSource` and `defaultCommitRange` for agent transparency.

When `git.requireTrailers` is enabled, trailer presence is evaluated per commit.
A trailer on one commit does not satisfy other commits in the selected range.
`validation.citationStrictness` controls whether missing per-commit trailers fail
or warn.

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

Installs git hooks for commit-time governance enforcement.

```bash
npx charter hook install --commit-msg                # trailer gate + normalization hook
npx charter hook install --pre-commit                # vendor tidy + ADF evidence gate hook
npx charter hook install --commit-msg --pre-commit   # both hooks
npx charter hook install --commit-msg --force        # overwrite existing hooks
npx charter hook install --commit-msg --config governance  # use the same config as CI
```

- `--commit-msg` — normalizes `Governed-By` and `Resolves-Request` trailers via `git interpret-trailers`; rejects a message with neither trailer in its final trailer block whenever `charter validate --ci` would fail it, reading the recorded config directory's `config.json` (default: `.charter/config.json`) with `validate`'s defaults (`requireTrailers` on unless falsy, `citationStrictness` `FAIL`, an unparseable file treated as the defaults). It blocks under `FAIL`/`STRICT` or `ci.failOnWarn` and warns under advisory strictness. No selected config file at all, or no `node` on `PATH`, skips the gate with a warning. `#` lines are stripped before the check, as the default editor cleanup does, so under `-m` or `--cleanup=verbatim` a trailer followed by a `#...` line can pass locally and fail CI.
- `--pre-commit` — tidies the staged vendor files, then runs ADF evidence checks (LOC ceiling validation) before each commit. Only gates when `.ai/manifest.adf` exists.
  - Tidy covers only staged vendor files (`CLAUDE.md`, `.cursorrules`, `AGENTS.md`, `agents.md`, `GEMINI.md`, `.github/copilot-instructions.md` and legacy root `copilot-instructions.md`), each passed with `adf tidy --source`. A file carrying the compile banner is skipped without calling the CLI.
  - A staged vendor file that also has unstaged changes is skipped, with a message.
  - If tidy would write into a `.ai/` module that has unstaged changes or is untracked, nothing is tidied for that commit, with a message.
  - Only the files tidy wrote that its dry run planned are re-staged, never `.ai/*.adf` as a whole. A gitignored module is written but not staged, and the hook says so. A file the hook cannot stage, or one the real run wrote beyond the plan, is named and left unstaged. Skip tidy with `CHARTER_SKIP_TIDY=1`.
  - The tidy block never fails the commit: a tidy failure prints one line and the hook carries on.
  - The evidence gate after it can. In the generated hook it runs `charter doctor --adf-only --ci --staged --tidy-skipped "<files>"` ([#357](https://github.com/Stackbilt-dev/charter/issues/357)). Vendor bloat blocks the commit only in a staged vendor file that the tidy block did not skip. A staged file that tidy ran on but could not clean still blocks, and so does one left untidied because tidy failed or `CHARTER_SKIP_TIDY=1` is set. Bloat in unstaged vendor files, and in files tidy skipped, shows as an INFO row. A planned-module skip (tidy would write into a module with unstaged or untracked work) skips tidy for every staged vendor file in that commit, so it lifts the bloat gate for all of them. Scoping is by file name: the bloat check still reads each vendor file in the working tree, not its staged content. Every other doctor check blocks as usual. CI's plain `charter doctor --ci` still fails on all vendor bloat. The skip message says how to tidy the file: stage or stash the unstaged work and commit again, or run `charter adf tidy --source <file>` and `git add` the result.
  - The scoped doctor runs in every repo, including one whose custom `verify:adf` leaves doctor out: such a repo now gets `charter doctor --adf-only --ci --staged …` on every commit. Next, if `package.json` has a `verify:adf` script (`charter setup` and `charter bootstrap` add one), the gate runs it; otherwise it runs `charter adf evidence --auto-measure --ci`. `verify:adf` runs with `<pm> run verify:adf`, where `<pm>` is the package manager described in the next item.
  - Every Charter call in the generated hook (tidy, the scoped doctor, `adf evidence`) runs through the repo's package manager ([#366](https://github.com/Stackbilt-dev/charter/issues/366)), picked once at the top of the hook. The hook walks these candidates in order and takes the first one whose marker exists **and** whose binary is on `PATH`:
    1. Yarn Plug'n'Play (`.pnp.cjs` or `.pnp.js` at the repo root, or a `.yarnrc.yml` line `nodeLinker: pnp`, optionally quoted) with `yarn` on `PATH`: Yarn.
    2. `pnpm-lock.yaml` with `pnpm` on `PATH`: pnpm.
    3. `yarn.lock` with `yarn` on `PATH`: Yarn.
    4. Otherwise: npm.

    So a repo with both lockfiles uses pnpm, or Yarn when only Yarn is installed. If the first marker found has no binary on `PATH`, the hook prints a warning on stderr naming the runner it uses instead. Under Plug'n'Play the warning adds `corepack enable`, since PnP packages load only through Yarn. `verify:adf` runs with the same package manager (`<pm> run verify:adf`).
  - Charter then runs as exactly one of these commands, and the hook's `Run:` hints print the same command. A local install means `node_modules/.bin/charter` (or `charter.cmd`) exists; a global install means a `charter` on `PATH`.

    | Package manager | Local install | Global install only | Neither |
    |---|---|---|---|
    | Yarn Plug'n'Play | `yarn charter` | `yarn charter` (no global fallback) | `yarn charter` |
    | Yarn, `node_modules` linker | `yarn charter` (`yarn --silent charter` on Yarn 1) | `charter`, run directly | nothing |
    | pnpm | `pnpm exec charter` | `pnpm exec charter` | nothing |
    | npm | `npm exec --no --no-update-notifier --fetch-retries=0 -- @stackbilt/cli` | `charter`, run directly | nothing |

    - **Yarn Plug'n'Play** has no `node_modules` to check, so the hook always runs `yarn charter`, which resolves only a dependency of the repo. A global install is not used there.
    - **Yarn with a `node_modules` linker:** `yarn charter` would not find a global install, so the hook runs the global `charter` itself. Yarn 1 gets `--silent` so its run banner stays out of the output tidy parses.
    - **pnpm:** `pnpm exec` looks in `node_modules/.bin` first and then on `PATH`, so it also finds a global install.
    - **npm:** the command names Charter's own package, never the bare name `charter`. That is an unrelated registry package, which a plain `npx charter` fetches where Charter is not installed. With a local install it makes no registry request.
    - **Nothing found** (no local install, and no global one where the table falls back to it): the hook calls neither Charter nor the package manager. It prints once that Charter could not be found and to add `@stackbilt/cli` as a devDependency, skips tidy, and fails the gate. It prints no `Run:` command, since none would work.
  - The hook never installs a package or runs a downloaded one. The only network use left is Corepack downloading Yarn or pnpm itself the first time the hook calls one. Measured offline (registry unreachable, npm 11.17): a commit with a local install took 6-7 s, one with no install at all 0 s, and one with only a global install 2 s.
  - **Once per commit,** before any other Charter call, the hook runs Charter's `--version` and keeps its stdout and stderr:
    - **Exit 127, or no binary was found** (as under Plug'n'Play when Yarn cannot resolve it): the devDependency hint once, then as "nothing found" above.
    - **A binary exists but `--version` fails:** `Charter is installed but failed to run:` and the first line of its error, with no devDependency hint. Tidy is skipped and the gate fails, still printing the `Run:` command so you can reproduce it.
    - **Output with no `charter v<digit>` in it:** the hook warns that the `charter` it found is not `@stackbilt/cli`, runs nothing else, and fails the gate.
    - **`charter v0.x` or `v1.x`:** one warning to upgrade `@stackbilt/cli` to 2.x (as a devDependency, or your global install). A 1.x CLI ignores `--staged` and `--print-paths`, so its tidy does nothing and its gate checks every file. The hook still runs it.
    - When a gate step fails after a successful probe, the hook prints only the command to re-run. A doctor that ran and reported problems gets no devDependency hint.
  - **Global installs** of any version are used as the table shows, so a global 1.x CLI gets the warning above. Install `@stackbilt/cli` as a devDependency, so the hook runs the version the repo pins.
  - Tidy's own notes about a staged vendor file it leaves alone (for example, one not managed by Charter) are printed under `[pre-commit] adf tidy notes:`. The hook then does not say the vendor files are clean.
  - On Windows the hook runs under Git for Windows' `sh`, which finds `yarn`, `pnpm` and `npm` as an extensionless shim (as npm and corepack install them) or an `.exe`. A package manager present only as a `.cmd` file is not found there, so the cascade skips it. A `package.json` script named `charter` shadows the binary for `yarn charter`.
  - The doctor inside `verify:adf` would check vendor bloat across the whole tree again. To prevent that, the hook sets `CHARTER_HOOK_SCOPED_DOCTOR` to a one-time token for that run and writes the token to its own file in the git directory (`charter-hook-scoped-doctor-<token>`, one per hook run, so overlapping commits in one worktree do not interfere), which it removes on exit. If the file cannot be written, the hook prints one `[pre-commit]` line saying so, and that time the doctor inside `verify:adf` checks every vendor file. When the two match, doctor reports `adf vendor bloat (checked by pre-commit hook)` as INFO and prints a line on stderr. All its other checks still block, and so do the script's other commands. The variable without the matching file does nothing, so `charter doctor --ci` in CI keeps full strictness even if the variable is set there. Run by hand, `npm run verify:adf` checks every vendor file, as CI does.
  - A hook installed before [#320](https://github.com/Stackbilt-dev/charter/issues/320) re-stages all of `.ai/*.adf`. A hook installed before #357 blocks on vendor bloat outside the commit, and so, in a repo with a `verify:adf` script, does one from the first #357 fix, which also ran `pnpm run verify:adf` by name. Re-run `charter hook install --pre-commit` to replace any of them (no `--force` needed for a Charter-managed hook). `charter doctor` reports an old hook as INFO. It reports a hook from the first #357 fix only where `package.json` has a `verify:adf` script, since without one that hook already runs the scoped gate. A hook installed before #366 calls a bare `npx charter`. It fails under Yarn Plug'n'Play unless Charter is installed globally, and where Charter is not installed at all it fetches the unrelated `charter` package. Reinstalling is recommended in every repo and needed under Plug'n'Play, where `charter doctor` reports such a hook as INFO. Elsewhere `npx charter` still finds `node_modules/.bin`, so doctor shows no row for it.
- `--force` — overwrite existing non-Charter hooks

Must specify at least one of `--commit-msg` or `--pre-commit`.

`hook install --commit-msg --config <dir>` records the selected configuration directory in the hook (default: `.charter`). Use the same directory as `validate --config <dir>` in CI. Relative selections are resolved from the installation directory and stored relative to the Git worktree root, where Git runs the hook; absolute selections remain absolute. Re-run installation to update the selection. The hook reads only that directory's `config.json`: a missing selected file warns with its path and skips the gate, following the existing missing-config behavior, without falling back to `.charter/config.json`. Paths containing spaces or shell characters are passed literally, not executed.

### charter bootstrap

One-command repo onboarding. Orchestrates detect + setup + ADF init + install + doctor in a single flow.

```bash
npx charter bootstrap                                         # interactive
npx charter bootstrap --preset worker --ci github --yes       # fully automated
npx charter bootstrap --preset worker --security-sensitive     # security posture baseline
npx charter bootstrap --skip-install --skip-doctor            # minimal
```

- `--ci github` — generate the GitHub Actions governance workflow, `.github/workflows/charter-governance.yml` ([#374](https://github.com/Stackbilt-dev/charter/issues/374)). A missing workflow is created and an identical one is left alone. Without `--force` an existing workflow is refreshed when it is a Charter template with the current permissions and triggers (the current one, or one from 003ec8d on). The line names a switch of package manager and the steps the refresh adds, since a new step can fail CI where the old workflow passed, and a warning follows when the added vendor-file step would fail now (or cannot be run), as it does when the workflow is created or replaced: `Updated .github/workflows/charter-governance.yml (package manager npm → pnpm; adds pnpm/action-setup@v4; adds step(s): Vendor Files Match .ai)` (`setup.details.workflow.packageManagerChange`, `setup.details.workflow.addedSteps`; [#497](https://github.com/Stackbilt-dev/charter/issues/497)). Every older Charter template ran on `pull_request` only with `contents: read`; it is kept with a warning that says what refreshing it changes, `contents: read → write; adds push and workflow_dispatch triggers; adds a step that commits and pushes to the repo; adds the adf compile --target all --check step, which can fail CI (#497)` (`setup.details.workflow`: `reason: "would-widen-permissions"`, `changes`; when the upgrade would also switch package manager, the warning and the `Replaced` line add `package manager npm → pnpm (adds pnpm/action-setup@v4)` and JSON adds `packageManagerChange`). A workflow that matches no Charter template is kept with a warning that states what `--force` would install (the current Charter template grants `contents: write` and `pull-requests: write`, runs on `push`, `pull_request` and `workflow_dispatch`, and has a step that commits and pushes to the repo) and asks you to review it (`reason: "hand-edited"`, `templatePermissions`); Charter does not describe what a hand edit changed. A kept workflow is listed in `setup.details.kept`. Templates are compared after normalizing: a leading BOM is dropped, CRLF becomes LF, and trailing whitespace and trailing blank lines are ignored. A pinned `@stackbilt/cli@x.y.z` is normalized too, but the only template that pinned one (04b1442) predates the current permissions, so a pinned workflow is always kept unless `--force`, whatever version it pins. Under `--force` the workflow is first copied to `.charter/.backup/github-workflows-charter-governance.yml.<timestamp>` (gitignored), then replaced: phase 2 prints `Replaced .github/workflows/charter-governance.yml (backup: …; changes: …)` for an older template, or `(backup: …; the current Charter template grants …)` for a hand-edited one (`setup.details.replaced: [{ file, backup, reason, note }]`). If the backup fails it is not replaced: phase 2 prints `Not replaced … (backup failed; see warning)`, the file is listed in `setup.details.notReplaced: [{ file, detail, reason }]`, the setup step fails, JSON `status` is `partial`, the summary reads `Bootstrap finished with failures.`, and bootstrap exits 1. `kept`, `created` and `updated` use the platform path separator, as for `.charter/` files; `replaced`, `notReplaced` and `workflow` use `/`. To replace only the workflow, delete it and re-run. Before this change bootstrap overwrote the workflow whenever it differed.
- `--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>` — stack preset (`minimal`: no stack modules and no patterns; what detection picks when it finds no framework)
- `--security-sensitive` — generate `SECURITY.md`, seed hard-fail drift denies in `.charter/patterns/security-deny.json`, and warn in `doctor` when no `security*` or `l4*` test file exists
- `--skip-install` — skip dependency installation phase
- `--skip-doctor` — skip health check phase
- `.charter/` — bootstrap creates each missing `.charter/` file (and `SECURITY.md` under `--security-sensitive`) and never overwrites an existing one, whatever `--yes`, `--force` or `--reset-adf` say ([#369](https://github.com/Stackbilt-dev/charter/issues/369)). Phase 2 prints `Created` only for files it wrote and names the ones it kept (`setup.details.kept` in JSON). Use [`charter init --force`](#charter-init) to replace them, with backups.
- `--force` — rewrite Charter thin pointers from the current template and replace `.mcp.json`'s `mcpServers.charter` entry (other keys are kept). An existing, differing entry is replaced only under `--force`, never under `--yes` alone; `.mcp.json` is first copied to `.charter/.backup/mcp.json.<timestamp>` (gitignored), the phase-2 line reads `Updated .mcp.json (backup: …)` (`setup.details.mcpBackup` in JSON), and if the backup fails the entry is left as is with a warning. Adding the entry to an existing `.mcp.json` that has none rewrites the whole file as 2-space-indented JSON; when that would change any byte besides the added entry (key layout, indentation, a missing final newline), `.mcp.json` is backed up the same way first, with or without `--force`, and nothing is written if the backup fails (a warning; bootstrap still exits 0, since nothing was asked to be replaced) ([#374](https://github.com/Stackbilt-dev/charter/issues/374)). Under `--ci github`, `--force` also replaces a hand-edited governance workflow, or an older template whose refresh would widen CI permissions, with a backup (see `--ci`). If a backup `--force` needs fails (the workflow's, or `.mcp.json`'s when replacing `mcpServers.charter`), that file is not replaced, it is listed in `setup.details.notReplaced`, and bootstrap exits 1. For `.ai/*.adf` it **merges** the preset template instead of replacing it ([#354](https://github.com/Stackbilt-dev/charter/issues/354)): a file gains the whole template sections it lacks (for example `RULES`), and `manifest.adf` gains an entry, with the template's triggers, for each preset module it has no entry for. A section the file already has is never edited, so custom triggers, `RULES` lines, `METRICS` ceilings and constraints survive byte for byte, as do line endings and the trailing-newline state. Each edit is re-parsed before it is written; a file that cannot be parsed, or that the edit would change elsewhere, is left as is with a warning naming `--reset-adf`. Each file is reported as `Created`, `Merged … added …` or `Unchanged by merge:` (phase 6 may still fill a section that is exactly the template's text, and says so). `--force` never overwrites a hand-authored vendor file (one with no Charter marker), compiled output (the `adf compile` banner, or a file recorded `compiled`), or a file recorded `unmanaged`: each is skipped with a warning naming the next step. Vendor files are not backed up, so a hand-authored file is left for phase 4 to migrate into `.ai/` (with `--yes`).
- `--reset-adf` — replace each `.ai/*.adf` scaffold file (`manifest.adf`, `core.adf`, `state.adf` and the preset's modules) with the preset template. This is what `--force` did before 2.1. Each file is copied to `.ai/.backup/<name>.<timestamp>` first (a backup never overwrites an earlier one, and a file whose backup fails is not replaced), and `.ai/.backup/.gitignore` (`*`) keeps the backups out of git. Each replaced file is printed as `Replaced .ai/<file> (backup: …)`. After phase 6 a reset report lists, per file, what the backup holds that the file as the run left it does not: lost sections, lost items, changed `METRICS` rows, changed section decorations or weights, changed manifest entries (every `DEFAULT_LOAD`/`ON_DEMAND` section) and `VENDORS` entries not carried over (`adf-init.details.scaffolds[].lost` in JSON). If some backups fail, those files are kept and listed (`N of M file(s) not reset`, `details.notReset`); if all fail, bootstrap exits 1. It needs `--yes`, or a `y` at the interactive prompt that lists the files, unless no existing scaffold file differs from the template (an empty or absent `.ai/`, or one whose files all still match the template): then there is nothing to replace, the run goes ahead without asking, and JSON carries `resetAdf: { kind: "nothing-to-replace" }`. Otherwise (CI, pipes, `--format json`, or an `N`) bootstrap exits 1 and writes nothing to the project (`.ai/`, `.charter/` config, hooks, pointers, `.mcp.json`, `package.json`). The CLI's own gitignored usage log, `.charter/telemetry/events.ndjson`, is still appended, as after every command. It does not imply `--force`: pointers and `.mcp.json` are rewritten only when `--force` is passed too. Valid `VENDORS` entries are carried over to the replaced `manifest.adf`, and modules whose entries the template dropped are re-registered with their file stem as trigger.
- `-y, --yes` — accept all prompts. It does not overwrite anything: before 2.1 it also replaced the `.charter/` templates and `.mcp.json`'s `mcpServers.charter` entry.

**Phase 6 (populate).** Bootstrap fills `CONTEXT` (in `core.adf`, `backend.adf`, `frontend.adf`) only while it is absent, empty, or exactly the template's text, and `STATE` (in `state.adf`) only while it is empty or exactly the template's text (an absent `STATE` is not added), whatever `--yes` or `--force` say; any line of your own leaves it alone. Generated values are cleaned to one line (control characters removed, whitespace collapsed). Stack constraints are added to `CONSTRAINTS` only while it is untouched, and never twice: what populate added or offered is kept in `.ai/.populate.json` (commit it), so a bullet you deleted stays deleted across re-runs. A newly detected constraint for an edited `CONSTRAINTS` is reported once, as a warning and under `populate.details.notAdded` (see `adf populate`). A file whose edit fails the re-parse check is left as is and listed under `populate.details.refused`. Edits are made in place: only the filled section's lines (or an added `CONSTRAINTS` bullet) change, and line endings are kept. Each change is printed (`Filled CONTEXT in .ai/core.adf`). Before 2.1 it ran `adf populate --force` and replaced hand-written `CONTEXT`/`STATE` on every bootstrap. Run `charter adf populate --force` to overwrite them on purpose.

**Vendor modes.** Phase 3 decides each pointer file from its `VENDORS` entry (see [`charter adf vendor`](#charter-adf-vendor)) and its markers, first match wins: recorded `compiled` or a compile banner on disk → skipped (absent and recorded `compiled` → skipped, run `adf compile --write`); recorded `unmanaged` → left alone; absent → pointer written; no Charter marker → skipped as custom content, with or without `--force`; a Charter pointer → kept, or rewritten under `--force`. Phase 4 migrates only hand-authored files with no `VENDORS` entry; a file recorded `unmanaged` is not migrated, and the warning names `charter adf migrate --source <file>` for doing it anyway.

### charter setup

Bootstraps `.charter/` config and optionally writes CI workflow scaffolding. For full onboarding, prefer `charter bootstrap` which orchestrates setup + ADF init + install + doctor.

```bash
npx charter setup --detect-only --format json
npx charter setup --ci github --yes
npx charter setup --preset fullstack --ci github --yes
npx charter setup --preset rust-wasm --ci github --yes
```

Setup-specific options:

- `--ci github` — generate the GitHub Actions governance workflow, `.github/workflows/charter-governance.yml`, by the same rules as [`bootstrap --ci github`](#charter-bootstrap) ([#374](https://github.com/Stackbilt-dev/charter/issues/374)): a missing workflow is created; a Charter template with the current permissions and triggers is refreshed (`CI policy gate: updated`, naming a package-manager switch and the steps it adds, `workflow.packageManagerChange`, `workflow.addedSteps`); an older Charter template, from before the current permissions, is kept (`CI policy gate: kept (older Charter template; upgrading it changes CI permissions, see warning)`, `workflow.reason: "would-widen-permissions"`, `workflow.changes`); and any other workflow is kept (`CI policy gate: kept (not the Charter template)`, `workflow.reason: "hand-edited"`). Both carry `workflow.kept: true`, `workflow.templatePermissions` and a warning. `--force` backs the workflow up to `.charter/.backup/github-workflows-charter-governance.yml.<timestamp>` before replacing it (`CI policy gate: replaced, backup: …`, `workflow.backup`, and an entry with `reason` in top-level `replaced`); if that backup fails, it prints `CI policy gate: not replaced (backup failed)`, sets `workflow.notReplaced: true`, adds `{ file, detail, reason }` to `notReplaced` and exits 1. The comparison normalizes as bootstrap's does (BOM, CRLF, trailing whitespace and blank lines; a pinned workflow is always kept). Before this change setup never refreshed an existing workflow without `--force`, and `--force` overwrote it with no backup.
- `--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>` — stack preset (`minimal`: no stack modules and no patterns; what detection picks when it finds no framework)
- `--detect-only` — preview detection results without writing files
- `--no-dependency-sync` — skip rewriting `@stackbilt/cli` devDependency
- `--force` — replace existing `.charter/` templates the way [`charter init --force`](#charter-init) does, backing each up to `.charter/.backup/` first (`replaced` and `notReplaced` in JSON). Without it, setup creates missing `.charter/` files and keeps existing ones. With `--ci github` it also replaces a hand-edited or permission-widening governance workflow, with a backup, and exits 1 if that backup fails (see `--ci`).

### charter init

Scaffolds the `.charter/` config directory without running the full setup workflow.

```bash
npx charter init
npx charter init --preset worker
npx charter init --force                      # replace existing templates (backed up first)
```

- Without `--force` (with or without `--yes`), `init` creates each missing file (`config.json`, `patterns/blessed-stack.json`, `policies/governance.md`, `.gitignore`, and with `--security-sensitive` `patterns/security-deny.json` and `SECURITY.md`) and never overwrites one that exists. A kept `config.json` that lacks newer keys still works: defaults fill them when it is loaded. Before 2.1, `--yes` alone overwrote every template file without a backup ([#369](https://github.com/Stackbilt-dev/charter/issues/369)).
- `--force` — replace each existing file that differs from the template (`patterns/blessed-stack.json` is compared as JSON with its `generatedAt` timestamp ignored, so an untouched copy is neither kept nor replaced; one that does not parse counts as differing). Each one is first copied to `.charter/.backup/<name>.<timestamp>` (`patterns/blessed-stack.json` becomes `patterns-blessed-stack.json.<timestamp>`; a backup never overwrites an earlier one), and `.charter/.backup/.gitignore` (`*`) keeps the backups out of git. A file whose backup fails is not replaced, and if none could be, `init` exits 1. Text output prints `Replaced <file> (backup: <path>)` per file. `--format json` adds `createdFiles`, `kept` (existing files that differ and were left as is), `replaced` (`{ file, backup }`), `notReplaced` (`{ file, detail }`) and, when non-empty, `warnings` (for example a `.backup/.gitignore` that could not be written; that never stops the run). The existing keys keep their meaning: `created` is whether `config.json` was absent, `files` is the full template list, or `[]` when `config.json` existed and `--force` was not passed (as before), and `writesPerformed` counts the files written, which is now non-zero when a missing file is created in an existing `.charter/`. `setup --force` exits 1 in the same case as `init --force`, and `init --guided` warns and exits 1 the same way.
- `--guided` — ask three questions (primary language/framework, Cloudflare Workers, auth governance) and pick the preset from the answers: a Cloudflare `y` gives `worker`, otherwise a recognized language decides, otherwise `--preset <name>` if given, else `fullstack`. `--force` works as above. Answers are read one line each, typed or piped, so `printf 'typescript\ny\ny\n' | charter init --guided` writes the same files as typing those answers. Nothing in the project is written until the last answer has arrived. If stdin closes first (a short pipe, `</dev/null`, or Ctrl-D on an empty line), it prints `Aborted; nothing was written.` on stderr and exits 1; Ctrl-C at the terminal prompt prints the same and exits 130 (on a pipe, Ctrl-C is a process signal the CLI does not handle). Guided mode needs text output and a person: `--format json` exits 1 before asking anything, with one JSON document `{ "error", "errorCode": "GUIDED_REQUIRES_TEXT", "guided": true, "writesPerformed": 0 }` on stdout, and `--ci` exits 1 before asking anything, with a message on stderr (with both flags, the JSON refusal applies). Both name `charter init --preset <...>` as the alternative. In every case the CLI's own usage log, `.charter/telemetry/events.ndjson`, is still appended, as after every command; it is gitignored only once `.charter/.gitignore` exists, so after an aborted run in a fresh directory `.charter/` shows up as untracked. Through 2.1.0, piped stdin stopped partway through the questions and exited 0 with nothing written, even when every answer was piped ([#375](https://github.com/Stackbilt-dev/charter/issues/375)).

This writes `.charter/.gitignore`, which marks the local-only parts of `.charter/` — `.cache/`, `context.md`, and `telemetry/`. Everything else under `.charter/` (config, patterns, policies) is meant to be committed.

#### Upgrading: untracking already-committed telemetry

`.charter/telemetry/events.ndjson` is per-machine usage data. Releases before the `telemetry/` ignore rule did not exclude it, so repos bootstrapped with an older CLI may already have it committed — where it grows with every command and conflicts on every merge between machines.

Adding the ignore rule does **not** untrack a file that is already in the index. `charter init` and `charter bootstrap` keep an existing `.charter/.gitignore` as it is ([#369](https://github.com/Stackbilt-dev/charter/issues/369)), so add the `telemetry/` line by hand, or run `charter init --force` to replace it with the template (the old copy goes to `.charter/.backup/`). Existing repos must also untrack the file once:

```bash
git rm -r --cached .charter/telemetry
git commit -m "chore: stop tracking local charter telemetry"
```

This removes it from version control while leaving it on disk, so `charter telemetry report` keeps working.

### charter doctor

Checks CLI installation and repository config health. Validates ADF readiness: manifest existence, manifest parse, default-load module presence, sync lock status, and agent config file migration status. When trailers are required with `FAIL`/`STRICT` citation validation, doctor also warns unless an active git hook or GitHub Actions workflow invokes `charter validate --ci`. It additionally reports when `<configPath>/telemetry` is tracked in the git index — see [Tracked telemetry](#tracked-telemetry) below.

```bash
npx charter doctor                    # full diagnostics
npx charter doctor --adf-only         # ADF checks only (skip Charter config)
npx charter doctor --ci --format json # CI mode: exit 1 on warnings
```

- `--adf-only` — run only ADF readiness checks, skip Charter config validation
- `--ci` — non-interactive, exits with policy violation code on warnings
- The `adf triggers` row ([#551](https://github.com/Stackbilt-dev/charter/issues/551)) is INFO and appears only when `manifest.adf` has a trigger that no task can match, because it has no letter or digit.
- The `adf unread text` row ([#552](https://github.com/Stackbilt-dev/charter/issues/552)) looks at the manifest and every module it names. Text above a file's first section is a warning, since agents never see it, so it fails `--ci`. The generated pre-commit hook runs this check on the same files, staged or not, so it blocks every commit until the text is fixed. A line that looks like a section header but is read as text of the section above, such as `constraints:` or `CONSTRAINTS (core):`, is INFO.
- `--format json` — print the result (`status`, `checks`) as JSON instead of text
- `--staged` — the pre-commit hook's gate ([#357](https://github.com/Stackbilt-dev/charter/issues/357)): the `adf vendor bloat` check counts only vendor files staged in the git index (staged deletions excluded). It selects files by name and still reads their working-tree content, not the staged blob. Bloat in other vendor files moves to an INFO row, `adf vendor bloat (not blocking)`, so it does not fail `--ci`. No other check is scoped. If the index cannot be read, every vendor file counts, as without the flag.
- `--tidy-skipped "<files>"` — with `--staged` only: space-separated vendor files the hook's tidy block skipped. Their bloat goes to the same INFO row. The value may be empty (`""`). Used without `--staged`, it is a usage error (exit 2).
- `CHARTER_HOOK_SCOPED_DOCTOR` (environment) — set only by the generated pre-commit hook while it runs `verify:adf`, after its own `--staged` doctor. Doctor honours it only when its value has the hook's token form (`<pid>-<seconds>`) and the file `charter-hook-scoped-doctor-<token>` in the git directory holds that token. It then reports the `adf vendor bloat` check as INFO (`adf vendor bloat (checked by pre-commit hook)`) and says so on stderr. No other check changes. The variable on its own (no matching file) has no effect, and `--staged` takes precedence over it.

The hook installed by `charter hook install --commit-msg` counts as a local
trailer gate: it rejects a commit with no trailer under a strict policy. A
commit-msg hook installed before the gate existed only normalizes trailers that
are present; doctor names it and asks for a re-install. The local hook checks
only the commit being written, so CI should still run `charter validate --ci`;
the workflow generated by `charter setup --ci github` includes that step.

A `pre-commit hook` INFO row appears when the active hooks directory (honouring
`core.hooksPath`) holds a Charter pre-commit hook generated before staged-only
tidy ([#320](https://github.com/Stackbilt-dev/charter/issues/320)). That hook re-stages
all of `.ai/*.adf`; re-run `charter hook install --pre-commit`. The row also
appears for a hook from before the commit-scoped gate
([#357](https://github.com/Stackbilt-dev/charter/issues/357)), which blocks on vendor
bloat in files the commit does not include. It also appears for a hook from the
first #357 fix when `package.json` has a `verify:adf` script, because that hook's
gate stays unscoped there and runs the script with `pnpm` by name. Without the
script, that hook already runs the scoped gate, so it gets no row. The fix in
each case is the same. A current, foreign
or missing hook adds no row. It is INFO, not WARN, so `--ci` does not fail on upgrade.

#### Vendor file modes

The `adf vendor mode` check compares each vendor file's `VENDORS` entry (see [`charter adf vendor`](#charter-adf-vendor)) with the markers in the file. It runs under `--adf-only`, so the pre-commit hook runs it too. It is one check whose status is its worst row, and `--format json` adds a `rows` array to that check only: `kind`, `status`, `file`, `recordedMode`, `inferredMode`, `source`, `raw`, `remedy`.

| Row | When | Status |
|---|---|---|
| `recorded-ok` | entry matches the file (a recorded `unmanaged` file always matches) | PASS |
| `recorded-unmanaged-absent` | recorded `unmanaged`, no file | PASS |
| `inferred` | file with no entry; one line for all of them, naming `charter adf vendor init` | INFO |
| `recorded-drift` | recorded `pointer` or `compiled`, but the file looks like another mode. The content-preserving fix (`adf vendor set <file> <mode>`) is named first; for a recorded `compiled` file the regenerate command says what it would discard | WARN |
| `recorded-absent` | recorded `pointer` or `compiled`, no file. Recreate with `adf vendor restore <file>` or `adf compile --target <t> --write` | WARN |
| `entry-problem` | a malformed, unknown-file or not-allowed entry (WARN); a duplicate entry, which names the ignored line to delete because a later entry wins (INFO) | WARN / INFO |
| `alias-recorded` | both `AGENTS.md` and `agents.md` recorded for one file | INFO |
| `legacy-spelling` | the file `AGENTS.md` recorded under the legacy name `agents.md`. Names `charter adf vendor rename-legacy` | INFO |
| `legacy-tracked` | git tracks `agents.md` under its pre-#297 lowercase name, and not `AGENTS.md`. Names `charter adf vendor rename-legacy` | INFO |
| `legacy-both-distinct` | git tracks both `agents.md` and `AGENTS.md`, and they are two different files. Move what you need into `AGENTS.md`, then `git rm agents.md` | INFO |
| `legacy-both-one-file` | git has both index entries for one file (a case-insensitive checkout). Drop the stale entry: `git rm --cached agents.md` | INFO |
| `section-not-list` | `VENDORS` does not read as a list | WARN |

The three `legacy-*` index rows read only the git index (`git ls-files -- agents.md AGENTS.md`, then an exact-case filter, with any `GIT_*_PATHSPECS` variables removed from git's environment), so they are the same on case-sensitive and case-insensitive checkouts. An untracked `agents.md`, or a directory outside git, gives no row. They are INFO because Charter's own pre-#297 bootstrap created this state, so they never fail `doctor --ci`.

A repo without a `VENDORS` section gets only the `inferred` INFO line, so upgrading never fails `doctor --ci`. A WARN appears only where an explicit record is contradicted or ignored. Doctor never writes the record or a vendor file.

The `adf agent config`, `adf vendor bloat` and `adf cold start` checks read the record too. Each physical file is checked once (`AGENTS.md` and `agents.md` on a case-insensitive filesystem are one file). A hand-authored file recorded `unmanaged` no longer warns that it "contains stack rules", and the PASS line counts thin pointers and compiled files separately. Bloat and cold start look only at pointers: a file in pointer mode that looks like a pointer on disk.

#### Tracked telemetry

Charter appends to `<configPath>/telemetry/events.ndjson` on every run (unless [turned off](#charter-telemetry)). In a
repo bootstrapped before that path was added to the generated
`<configPath>/.gitignore`, nothing stopped the log from being staged, so it may
already be tracked — and once it is, every `git add -A` stages it again, because
an ignore entry alone never untracks a file already in the index.

`doctor` reads the git index for `<configPath>/telemetry` and, when anything
there is tracked, names the files and the two-step remedy: ensure `telemetry/`
is ignored, *then* `git rm -r --cached "<configPath>/telemetry"`. In that order,
because after the untrack the file is still on disk and a reflexive `git add -A`
would otherwise re-stage it. The log is never deleted, so `charter telemetry
report` keeps working.

This is advisory (`INFO`) and never fails CI — the condition is state Charter's
own bootstrap created, not something you opted into, so it cannot break an
existing repo's build on upgrade. The check reads only the git index (never the
filesystem), so it behaves identically on case-sensitive and case-insensitive
checkouts, and it is skipped under `--adf-only` and outside a git repository.

`charter context-refresh` rewrites `.ai/context.adf` and
`.ai/context.snapshot.json` on every run (and `.charter/repo-intel/snapshot.json`
when the repo-intel source is on), and Claude Code's prompt hook runs it on
every prompt. A repo that has committed them gets a dirty tree on every prompt,
and the committed copies go stale. The `generated context tracking` check reads
the git index for these paths and, when any is tracked, names each one once
(also mid-merge) with the same two-step remedy: add the names to
`.ai/.gitignore` (`repo-intel/` to `.charter/.gitignore`), or any `.gitignore`
already covering them, *then* `git rm --cached` them. The files stay on disk, so
`charter_context` keeps working. `context-refresh` overwrites `context.adf`
whatever it holds, so a tracked `context.adf` that isn't the generated snapshot
(judged from the index; from `HEAD` when the generated snapshot is already
staged over it; or from either side of a merge or rebase conflict) is flagged
too, with a note giving the `git checkout-index --temp` command that copies
git's version (every side, with `--stage=all`, mid-conflict) to a new file at
the repository root without touching the one on disk. Each command is printed
on a line of its own, so it pastes as it is. An intent-to-add entry
(`git add -N`) gets no such note: its text is only on disk. Bootstrap registered `context.adf` in `.ai/manifest.adf`
through 2.x; a fresh clone has no such file once it is ignored, so doctor's
module checks fail there. The check says to remove that entry, also when
nothing is tracked. Paths match case-insensitively when `core.ignorecase` is
set. Like the telemetry check this is `INFO`, never fails CI, and is skipped
outside a git repository, and below the repository root unless the working
directory has its own `.ai/manifest.adf`; unlike it, it also runs under
`--adf-only`.

`charter adf init` and `charter bootstrap` write `.ai/.gitignore` with both file
names, appending only the missing lines to an existing one, and say whether
they created or updated it. Inside a git repository they ask
`git check-ignore`, so a name that a committed `.gitignore` in `.ai/` or one of
its parent directories already covers (globs included) is not appended, and a name you un-ignored with a `!` pattern
naming it is left alone. `.git/info/exclude` and `core.excludesFile` do not
count, since other clones don't share them, and nor does a broad `!` glob such
as `!*.json`. Outside a repository, only exact entries in `.ai/.gitignore`
count. Both commands warn when a hand-written `context.adf` is on disk, since
`context-refresh` will replace it, and when `.ai/manifest.adf` registers
`context.adf`. Bootstrap never offers `context.adf` for registration.
`context-refresh` writes `.charter/repo-intel/.gitignore` (`*`) next to the
repo-intel snapshot, so that directory ignores itself.

#### Source LOC budgets (god-object drift)

The ADF `entry_loc` metric only caps the single entry file. To stop *other*
runtime source files from quietly growing into god-objects, declare per-path LOC
budgets in `.charter/config.json`. `charter doctor` then measures matching files
and reports them:

```jsonc
{
  "locBudgets": {
    "defaultWarn": 300,
    "defaultFail": 600,
    "paths": [
      { "pattern": "src/index.ts", "warn": 200, "fail": 500, "reason": "entry should stay thin" },
      { "pattern": "src/**", "warn": 300, "fail": 600 }
    ]
  }
}
```

- **Patterns** match repo-relative paths: `*` within a single path segment, `**`
  across segments, everything else literal. The first matching rule wins, so list
  more specific patterns first. Per-rule `warn`/`fail` fall back to
  `defaultWarn`/`defaultFail`.
- **Enforcement is opt-in and graduated.** A file *over its `fail` ceiling* is a
  `WARN` doctor check — under `--ci` this exits non-zero, failing the build. A
  file *over `warn` but within `fail`* is advisory (`INFO`) and never fails CI.
  Set `"enabled": false` to keep a config block without enforcing it.
- **No budgets configured?** `doctor` emits a soft, non-blocking `INFO` nudge so
  teams know `entry_loc` alone leaves other files uncovered — it never fails an
  existing repo's CI on upgrade.

### charter why

Prints a quick explanation of Charter's governance value and adoption ROI.

```bash
npx charter why
```

### charter score

Deterministic local AI-readiness audit. Grades the repo across agent config, grounding,
architecture, testing, governance and freshness, and prints a letter grade out of 100. No network
calls and no model inference — the same repo scores the same every run.

```bash
npx charter score                     # full report
npx charter score --format json       # machine-readable
npx charter score --ci                # exit 1 when the score is below the minimum (default 60)
npx charter score --ci --min 75       # exit 1 when the score is below 75
npx charter score --badge             # shields.io endpoint JSON on stdout
npx charter score --badge --write     # also write .charter/badge.json
```

- `--ai-dir <dir>` — override the ADF directory (default: `.ai`)
- `--ci` — exit 1 when the score is below the minimum: `--min`, else `score.minimum` in `.charter/config.json` (for example `"score": { "minimum": 75 }`), else 60 ([#497](https://github.com/Stackbilt-dev/charter/issues/497))
- `--min <n>` — the minimum `--ci` requires, a whole number from 0 to 100. A value that is not, here or in `score.minimum`, exits 2, and so does `--min` without `--ci` or with `--badge`, `--min=75` (give the value after a space), and `--min` given twice. Without `--ci`, `score.minimum` is not read; with it, a `.charter/config.json` that is not valid JSON, or whose `score` is not an object, exits 2.
- `--badge` — print shields.io endpoint JSON instead of the full report
- `--badge --write` — additionally write the badge JSON to `.charter/badge.json`

**Agent config and vendor modes.** `CLAUDE.md`, `.cursorrules` and `AGENTS.md` (or `agents.md`) score higher when they are substantive. A hand-authored or compiled file is judged on its own text. A thin pointer is as substantive as the compiled file it routes to: score compiles that target from `.ai/` in memory (nothing is written) and counts the pointer as substantive when either its text or that output is. Scores can therefore only rise compared with earlier versions. `--format json` adds `mode`, `source` and `substantiveVia` (`file`, `ai-dir` or `none`) to each of these files under `signals.agentConfig`. Recommendations never tell you to hand-edit a pointer or a compiled `CLAUDE.md`; when one has little to route to, the recommendation is to add content to `<ai-dir>/core.adf` or run `charter adf populate`. The `VENDORS` section is ignored when checking manifest path references.

**Grounding and path references.** The grounding dimension counts how many file paths referenced
in your docs actually resolve. A reference that does not exist at its literal path is retried by
filename: if exactly one file in the repository has that basename *and* the referenced path's
trailing segments match that file's, it counts as resolved. This is what stops a fenced directory
tree — where the prefix is carried by indentation rather than written out — from scoring as dozens
of broken references. Ambiguous basenames, and paths whose directories disagree with the match,
stay broken, so a genuinely stale reference is still reported ([#293](https://github.com/Stackbilt-dev/charter/issues/293)).

The file inventory comes from `git ls-files --cached --others --exclude-standard` where available,
so dependencies and build output cannot resolve a reference.

### charter telemetry

Reports local command telemetry. Reads `<configPath>/telemetry/events.ndjson`, which Charter
appends to on every run unless it is turned off (below). No source code is stored, but the log is more than command
names:

- every command records its name, flag names, output format, duration and exit code. Only names that Charter defines are
  stored: any other flag value, an unknown flag and any other argument are left out, and an unknown command or format is
  stored as `unknown`;
- every event also stores the value of the environment variable `CHARTER_SESSION_ID` as given, if it is set, so that the
  events of one session can be joined. Do not put anything secret in it;
- `adf bundle`, `adf context` and the `charter serve` tool `getProjectContext` also record which triggers the task or
  keywords, and the file names, matched, and how many words matched none (`unmatchedKeywordsOmitted`: distinct words,
  without words like "the" and "for"). The trigger is stored, not the word that matched it, because `Password123` matches
  the trigger `password`. A trigger that the task names as a whole, such as `dependency graph`, is in `phrases`. To record every word as typed, set `"telemetry": { "keepUnmatchedKeywords": true }` in
  `.charter/config.json`. `charter adf suggest` needs the words to find missing triggers; they can include a password or a
  name. These events also store, from `.ai/manifest.adf`, the file names of the on-demand modules with all their triggers,
  and the file names of the modules that were loaded;
- `adf evidence` also records an `adf.constraint` event for each metric that is over its ceiling, with the file name of the
  module that sets the ceiling, the metric's name and the status `fail`.

Up to 3.0.1, every word was recorded, and so was any argument that starts with a dash, such as `--flag=value`. To clear
what an older version recorded, delete `.charter/telemetry/events.ndjson`; if it was committed, remove it from git too
(`charter doctor` reports that).

```bash
npx charter telemetry report                  # default: last 7d
npx charter telemetry report --period 24h     # 30m | 24h | 7d
```

The log is local and is not uploaded anywhere. It should not be committed: `charter doctor`
reports when it is tracked in the git index and names the fix — see
[Tracked telemetry](#tracked-telemetry).

Recording is on by default. Version 3.0.0 and later can turn it off ([#498](https://github.com/Stackbilt-dev/charter/issues/498)); earlier versions have no opt-out:

- `--no-telemetry` on any command turns it off for that run;
- `CHARTER_TELEMETRY=0` (also `false`, `off` or `no`, in any case) turns it off while set;
- `DO_NOT_TRACK` set to anything but empty, `0` or `false` does the same.

`adf context --files` in a repository with no `.ai/` folder (the no-setup answer, see [`charter adf context`](#charter-adf-context)) records nothing either: Charter writes no file into a repository that has not set it up.

While it is off, Charter neither creates `<configPath>/telemetry/` nor appends to it, for command events and for the ADF events
`adf bundle`, `adf context`, `adf evidence` and `charter serve` record. A log already written is left alone, and
`charter telemetry report` still reads it. `adf suggest` and `telemetry report` see no new events while it is off.

A near miss, such as `--no-telemetry=true` or `CHARTER_TELEMETRY=disabled`, does not turn it off; Charter says so on stderr.

### charter stamp-policies

Stamps the policy-repo reference into the repo's governance config so policy citations resolve to
a pinned commit rather than a moving branch.

```bash
npx charter stamp-policies                              # resolve the ref automatically
npx charter stamp-policies --dry-run                    # preview without writing
npx charter stamp-policies --policy-repo-ref <sha>      # pin explicitly
npx charter stamp-policies --no-fix-pins                # stamp without rewriting existing pins
npx charter stamp-policies --path <dir>                 # target another checkout
```

- `--policy-repo-ref <sha>` — explicit ref; otherwise `CHARTER_POLICY_REPO_REF` is used, and
  failing that the ref is resolved automatically
- `--dry-run` — report what would change without writing
- `--no-fix-pins` — leave existing pins untouched
- `--path <dir>` — operate on a different repository (default: `.`)

## ADF Commands

ADF (Attention-Directed Format) is Charter's modular AI context compiler. These commands manage the `.ai/` directory.

### charter adf init

Scaffolds `.ai/` directory with preset-aware modules. The scaffolded `core.adf` includes a `[load-bearing]` CONSTRAINTS section and a `METRICS [load-bearing]` section with starter LOC ceilings.

```bash
npx charter adf init
npx charter adf init --ai-dir ./context       # custom directory
npx charter adf init --force                  # merge the template into existing files
npx charter adf init --reset-adf --yes        # replace existing files (backed up first)
npx charter adf init --emit-pointers          # generate thin pointer files
npx charter adf init --module testing         # add a single module to existing .ai/
```

- `--ai-dir <dir>` — custom directory path (default: `.ai`). Resolved to an absolute path at runtime.
- Without `--force` or `--reset-adf`, an existing `manifest.adf` makes `adf init` a no-op. When `manifest.adf` is missing, it is written and existing `.adf` files are skipped and reported.
- `--force` — **merge** the preset template into existing files, exactly as [`bootstrap --force`](#charter-bootstrap) does ([#370](https://github.com/Stackbilt-dev/charter/issues/370)): missing scaffold files are created, a file gains the whole template sections it lacks (`manifest.adf` never gains `DEFAULT_LOAD`, `ON_DEMAND` or `VENDORS` sections as text), and `manifest.adf` gains an entry, with the template's triggers, for each preset module it has no entry for. A section the file already has is never edited, line endings are kept, and a second run changes nothing. A file the re-parse guard refuses is left as is with a warning naming `charter adf init --reset-adf --yes`. An existing `.adf.lock` is kept. Before 2.1, `--force` replaced every file with the template, without a backup.
- `--reset-adf` — replace each scaffold file that differs from the template. It needs `--yes` or a `y` at the interactive prompt, unless nothing differs (an empty or absent `.ai/`, or one whose files all still match the template), in which case it just creates the files as plain `adf init` does, as `bootstrap --reset-adf` does too; otherwise (CI, pipes, `--format json`, or an `N`) `adf init` exits 1 and writes nothing. Each file is copied to `.ai/.backup/<name>.<timestamp>` first (gitignored by `.ai/.backup/.gitignore`); a file whose backup fails is not replaced, and if none could be, `adf init` exits 1. Each replaced file is printed as `Replaced .ai/<file> (backup: …)` followed by what it lost (sections, items, `METRICS` rows, manifest entries). Valid `VENDORS` entries are carried over.
- `--format json` with `--force` or `--reset-adf` adds `mode`, `scaffolds` (one outcome per file, with the loss report), `replaced` (`{ file, backup }`) and `warnings`, plus `notReset`, `backupGitignore` and `resetAdf` under `--reset-adf`. `created` is `true` only when `manifest.adf` did not exist, and `files` lists only files this run wrote. A run that only creates files (an empty `.ai/`) prints exactly what plain `adf init` prints, text and JSON (`nextActions` included), under `--force` and `--reset-adf --yes` alike. With `--emit-pointers`, the pointer lines follow the merge or reset report.
- `--emit-pointers` — generate thin pointer files (`CLAUDE.md`, `.cursorrules`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`). Each one carries the same [preflight block](#the-preflight-block). Existing files are left alone.
- `--module <name>` — add a single module to existing `.ai/` (delegates to `adf create`)

**Default scaffolding** (worker/frontend/backend/fullstack presets):

| File | Purpose |
|------|---------|
| `manifest.adf` | Module registry with default-load and on-demand routing |
| `core.adf` | Universal constraints, metrics, and project context |
| `state.adf` | Current session state |
| `frontend.adf` | Frontend module scaffold (triggers: React, CSS, UI) |
| `backend.adf` | Backend module scaffold (triggers: API, Node, DB) |

**Docs preset** (`--preset docs`):

| File | Purpose |
|------|---------|
| `manifest.adf` | Docs-specific module routing |
| `core.adf` | Universal constraints and metrics |
| `state.adf` | Current session state |
| `decisions.adf` | ADR and decision tracking (triggers: ADR, decision, rationale) |
| `planning.adf` | Roadmap and milestone tracking (triggers: plan, milestone, phase, roadmap) |

**Rust/WASM preset** (`--preset rust-wasm`):

| File | Purpose |
|------|---------|
| `manifest.adf` | Rust/WASM-specific module routing (triggers: Cargo, WASM, wasm-pack, wasm-bindgen, cdylib, wasm32) |
| `core.adf` | Universal constraints and metrics |
| `state.adf` | Current session state |
| `rust-wasm.adf` | Library constraints: pure exports, dual crate-type, wasm-pack build/test gates, pkg/ publish boundary |

`charter bootstrap --preset rust-wasm` also scaffolds: `Cargo.toml` (cdylib + rlib), `src/lib.rs`, `tests/integration.rs`, root `package.json` (private, wasm-pack scripts), `.gitignore` (excludes `pkg/`, `target/`), and `.github/workflows/ci.yml` (Rust toolchain + wasm32 target + wasm-pack test + wasm-pack build steps).

### charter adf create

Creates a new ADF module file and registers it in the manifest under `DEFAULT_LOAD` or `ON_DEMAND`.

```bash
npx charter adf create api-patterns                           # on-demand module (default)
npx charter adf create core-rules --load default              # default-load module
npx charter adf create react --triggers "react,jsx,component" # on-demand with triggers
npx charter adf create api-patterns --force                   # overwrite existing
```

- `--load <default|on-demand>` — loading policy (default: `on-demand`)
- `--triggers "a,b,c"` — comma-separated trigger keywords (for on-demand modules)
- `--ai-dir <dir>` — path to ADF directory (default: `.ai`)
- `--force` — overwrite existing module file

### charter adf migrate

Scans existing agent config files (`CLAUDE.md`, `.cursorrules`, `AGENTS.md` or legacy `agents.md`, `GEMINI.md`, `.github/copilot-instructions.md` and legacy root `copilot-instructions.md`), classifies their content, and migrates structured blocks into ADF modules. Replaces originals with thin pointers.

```bash
npx charter adf migrate --dry-run                # preview migration plan
npx charter adf migrate --yes                    # execute migration
npx charter adf migrate --source CLAUDE.md       # migrate a single file
npx charter adf migrate --merge-strategy replace # overwrite existing sections
npx charter adf migrate --no-backup              # skip .pre-adf-migrate.bak files
```

- `--dry-run` — preview changes without writing files
- `--source <file>` — migrate a specific file instead of scanning all
- `--merge-strategy <append|dedupe|replace>` — what to do with text and sections `.ai/` already has (default: `dedupe`):
  - `dedupe` adds what is not there yet. In a section of `KEY: value` rows, the rows become list items (`- OWNER: ann`) and the text goes after them. A section of metric rows cannot take text: the command exits 2 before it writes anything, since their ceilings would no longer be checked. It does the same when a module that gets text does not parse;
  - `append` adds everything, in the same way;
  - `replace` puts the migrated text in place of each section it goes to, rules you wrote by hand included. Look at `--dry-run` first: the plan says how many items go, for example `+4 CONTEXT (in place of 6, 2 of them not in the new text)`. It counts list items and map rows; a section of plain text counts as one, however long it is. Every `- ` line counts as an item, indented ones too, except in a fenced code block inside an item. So the number can be too high: for code that Charter 2.x wrote, that has no fence, or that is in a section's only item, and when a later vendor file in the same run has the text, since each file is compared on its own. Text on the section's header line (`CONTEXT: like this`) is replaced and counted too. When a module has a section twice, both copies are replaced, and the section stays load-bearing if one of them was. A module is copied to `.ai/.backup/<name>.<timestamp>` before anything in it is replaced, which `.ai/.backup/.gitignore` keeps out of git; `--no-backup` turns that off. A section the vendor files have nothing for stays as it is. When one command migrates several vendor files, the first one with text for a section replaces it and the later ones add to it. Two commands, one `--source` each, both replace: the second removes what the first wrote. Nothing is changed, and the command exits 2, when an `.adf` file in `.ai/`, or a module under `ON_DEMAND` in the manifest, cannot be read.
- `--no-backup` — skip creating backup files: the vendor file's `.pre-adf-migrate.bak` and, with `replace`, the copies in `.ai/.backup/`
- `--ai-dir <dir>` — path to ADF directory (default: `.ai`)

The vendor files become pointers last, when every module is written, and all or none of them. When writing a module or a pointer fails, they still have their text: fix the cause and run the command again. After that, a mode in `VENDORS` or a module index in `CLAUDE.md` that cannot be updated is only a warning. With `append`, what the failed run added is then added again.

Without `--source`, a file recorded `unmanaged` in `VENDORS` is skipped with a note. Naming it with `--source` migrates it and changes its entry to `pointer` before the pointer is written; if the migration then fails, the entry goes back to `unmanaged`.

Every module that receives content is registered in `manifest.adf`, after the module merge and before the pointer is written, so the `CLAUDE.md` module index lists it. `core.adf` and `state.adf` go to `DEFAULT_LOAD`. Other modules go to `ON_DEMAND`, with up to 6 triggers inferred from the headings routed there. The heading word the router matched (e.g. `deployment`) counts double, and words that already trigger another module are left out. When nothing usable is left, the module's lowercase file stem is the trigger. Registration is append-only: an existing entry is never rewritten or moved, and its triggers are never merged. New bullets are inserted as text after the section's last item. Every other byte of the manifest is left as it was, including comments, section order and line endings. Already-registered modules are reported with their existing section and triggers. When `core.adf` is listed under `ON_DEMAND`, migrate warns instead of moving it. When `manifest.adf` is missing, registration is skipped with a warning to run `charter adf init`. The plan shows one `REGISTER` line per module, for example `REGISTER .ai/manifest.adf  (infra.adf → ON_DEMAND: deployment, docker [planned])`, and `--format json` adds `sources[].registrations[]` with `module`, `loadPolicy`, `triggers`, `triggerSources`, `reason`, `status` (`planned`, `added`, `already-registered` or `skipped`) and, when skipped, `skipReason`. A `--dry-run` across several sources reports each module once, and plans a later source on the modules and triggers that an earlier one would leave, as a real run does.

### charter adf fmt

Parses and reformats ADF files to canonical form. Enforces emoji decorations, canonical section ordering, and 2-space indent.

```bash
npx charter adf fmt .ai/core.adf --write   # reformat in-place
npx charter adf fmt .ai/core.adf --check   # CI: exit 1 if not canonical
```

A module that `adf fmt --write`, `adf patch`, `adf tidy` or `adf migrate` has just written passes `--check`.

In a section header, a key is one or more words of `A-Z`, `0-9` and `_`, the first starting with a letter, such as `SETUP NOTES`: `notes`, `SET-UP` and `2FA` are not keys. A decoration is one emoji: not a flag, a keycap, one with a skin tone or joined parts, or a symbol such as `→` or `★`. A weight, `[load-bearing]` or `[advisory]`, can follow the key. In a file edited by hand, any other header is read as text of the section above it, or not read at all if it comes first.

`--write` exits 2 and changes nothing when the file has text above its first section, such as a module written as Markdown, since it would delete that text ([#552](https://github.com/Stackbilt-dev/charter/issues/552)). The error names the lines and, for one that looks like a header, a form that is read. `adf patch`, `adf create` (for the manifest), `adf migrate`, `adf tidy`, `adf metrics recalibrate` and the MCP tool that updates metrics refuse too, before they write anything. In `charter bootstrap --yes`, the migration step fails with the same message and the other steps still run. Without `--write`, `adf fmt` warns on stderr. A header that is read as text of the section above gets a warning only, since `--write` keeps it.

### charter adf patch

Applies typed delta operations to ADF files. Agents issue patches instead of rewriting entire files — preventing silent memory corruption.

```bash
npx charter adf patch .ai/state.adf --ops '[{"op":"ADD_BULLET","section":"STATE","value":"Reviewing PR #42"}]'
npx charter adf patch .ai/state.adf --ops-file patches.json
```

**Operations:** `ADD_BULLET`, `REPLACE_BULLET`, `REMOVE_BULLET`, `ADD_SECTION`, `REPLACE_SECTION`, `REMOVE_SECTION`, `UPDATE_METRIC`.

`ADD_SECTION` takes only a key and decoration that can be read back as a [section header](#charter-adf-fmt). If an operation fails, the command exits with code 2, says why, and leaves the file as it was.

With `--format json`, the output includes a `changes[]` array showing per-op before/after values:

```json
{
  "file": ".ai/core.adf",
  "patched": true,
  "opsApplied": 1,
  "changes": [
    { "op": "UPDATE_METRIC", "section": "METRICS", "key": "total_loc", "before": 280, "after": 312 }
  ]
}
```

For bullet ops, `before` is the original item text (or `null` for `ADD_BULLET`); `after` is `null` for `REMOVE_BULLET`.

### charter adf bundle

Resolves manifest modules for a given task and outputs merged context with token estimate. Only loads modules whose trigger keywords match the task.

**How a trigger matches.** A word of the task matches a trigger that is equal to it, or that is its prefix stem or the reverse (`component` and `components`), in any case. Here, what only a `-`, `_`, `/` or `.` joins is one word: `pre-audit` does not match `audit`. A trigger that is not one plain word, such as `dependency graph`, `auto-route`, `DATA_AUTHORITY`, `node.js` or a single letter, also matches when the task names it as a whole ([#551](https://github.com/Stackbilt-dev/charter/issues/551)): its words, compared as above, follow each other in the task. Spaces, `-`, `_`, `/` and `.` between them are alike, so `data authority` in a task matches `DATA_AUTHORITY`. Words on two sides of a comma, a semicolon, a blank line or a new line that starts with `-`, `*`, `+` or `>` and a space do not follow each other, nor do words on two sides of `.`, `:`, `!`, `?` or a bracket with a space or line break next to it, unless the trigger has such a mark there too (`St. Louis`; any of these marks will do). Other marks, such as quotes or `|`, separate nothing. A mark before the first word of a trigger does not count, so `.net` also matches `net`. A `+` or `#` at the end of a word is part of it, so `c++` matches neither `c` nor `c++17`. Naming `react native` does not match the trigger `react native web`. The triggers that the task names as a whole are in `phrases` in the JSON, which is absent when there are none, and in the text output on the line `Phrases:`; `keywords` has the single words. Triggers match in the same way in `adf context --keywords`, `adf evidence --task` and the MCP tool `getProjectContext`; the last two load the modules but do not list the phrases in their answer; file names given with `--files` are compared only as single words.

Sections with the same name are merged into one. When their forms differ (a list in one module, `KEY: value` rows or text in another), or the text on their header lines does, the output has one after the other.

```bash
npx charter adf bundle --task "Fix the React login component"
npx charter adf bundle --task "Add REST endpoint" --format json
```

JSON output includes `triggerMatches` (with `matchedKeywords` and `loadReason`), `unmatchedModules`, `tokenEstimate`, `tokenBudget`, `tokenUtilization`, and `perModuleTokens`.

**Text that is not read.** `adf bundle`, `adf context`, `adf compile`, `adf evidence` and the MCP tools `getProjectContext`, `getProjectState` and `getArchitecturalDecisions` warn when the manifest or a module they load has text above its first section, which they leave out, or a line that looks like a section header but is read as text of the section above ([#552](https://github.com/Stackbilt-dev/charter/issues/552)). Each warning gives the file and the line, so you can read the text there and correct the header. With `--format json`, `adf bundle`, `adf context` and `adf evidence` have the warnings in `unreadText[]`, which is absent when there are none. `adf compile`, in every mode, and `adf context --bundle` print them on stderr. They do not change the exit code or the verdict, so `adf evidence --ci` can pass while a limit under an unread header is not checked; `charter doctor --ci` fails for text above the first section.

### charter adf sync

Verifies source `.adf` files match locked hashes, or updates the lock file.

```bash
npx charter adf sync --check               # CI: exit 1 on drift
npx charter adf sync --write               # update .adf.lock
npx charter adf sync --check --format json
```

Sync tracks only manifest `SYNC` sources. With none declared, it says so and points to `charter adf vendor status` (also in JSON `nextActions`), since a stale `adf compile --check` is about vendor modes, not SYNC.

### charter adf evidence

Validates metric constraints and produces a structured evidence report. The core of Charter's ADF governance pipeline.

```bash
npx charter adf evidence --auto-measure                     # full report
npx charter adf evidence --auto-measure --ci --format json  # CI gating
npx charter adf evidence --task "auth module" --auto-measure
npx charter adf evidence --context '{"entry_loc": 142}'
npx charter adf evidence --context-file metrics.json
```

**`--auto-measure`** counts lines in source files referenced by the manifest `METRICS` section and injects them as context overrides. A source whose path is a network path (`\\host\share\…` or `//host/share/…`) is never read, because on Windows that contacts the host. With `--ci`, the command exits 2 and names the metric when a loaded module checks it and `--context` does not supply its value. Otherwise the check uses the `--context` value, or else the number written in its module, with a warning on stderr and an `autoMeasured` entry with `lines: null` and `error: "network path, not read"`.

**Constraint semantics:** `value < ceiling` = pass, `value === ceiling` = warn, `value > ceiling` = fail.

**CI mode:** exits 1 on any constraint failure. Warnings (at boundary) surface in the report but do not fail the build.

**Repair block** ([#448](https://github.com/Stackbilt-dev/charter/issues/448)): when a constraint fails, with or without `--ci`, text output ends with how to repair it. Passing and warning runs print no block.

```
  Repair
  ------
  Source:      src/app.ts
  Measured:    app_loc 6/5 [lines]
  Declared in: .ai/core.adf
  Repair:      remove 1 line or extract it to another module (this file must end up 1 line shorter, counting any import you add)
  Run first:   pnpm exec vitest run src/app.test.ts (calls greet (2))

  Ceiling:     Changing a ceiling is the owner's decision, not a repair. Do not raise it to pass this gate.
  Rerun:       node node_modules/@stackbilt/cli/dist/bin.js adf evidence --auto-measure --ci
```

- There is one entry per measured file, however many of its ceilings fail, with the number of lines that meets all of them. `Source` and `Measured` are the file and number the gate used, so they match the verdict with any `--ai-dir` or working directory. From a subdirectory, `Source` also gives the path from the repo root.
- A number that did not come from measuring a file gets its own entry, which says `no file was measured` and why: the number is written in the module, it was supplied by `--context` or `--context-file`, its METRICS file was not found, or `--auto-measure` was not used. No line count is given for it.
- A value from inline `--context` is repeated in `Rerun` (and `Measure`), re-serialized on one line. A number JSON cannot hold, such as `1e400`, would re-serialize as `null`, which passes every ceiling, so then the JSON is repeated as given (line breaks become spaces) instead. When the failing number came from there, a `Note` says the command fails again as printed: after the repair, replace the old value with the real new one before running it. `--context-file` needs no such note, because `Rerun` reads the file again, so put the new value in the file. When both flags are given, `--context-file` wins and `--context` is ignored.
- When a METRICS file was not found, `Repair` shows the full path the gate tried. METRICS paths are read from the directory the command runs in. If a file with the same path exists under the directory that holds the `.ai/` directory, or under that directory's repo root, `Repair` says where and that the run probably looked from the wrong directory. It cannot prove that it is the same file, so it also says what to do if it is not. If different files exist in both places, it says to ask the owner which directory the gate runs from, and gives no `Measure` command.
- When a METRICS path exists but is not a regular file (a directory, for example), `Repair` says so instead of calling it missing. If no regular file is found in any of those places, it says to ask the owner which file METRICS should name, with no restore advice and no `Measure` command.
- `Measure` appears when `Rerun` would not measure the file: the run had no `--auto-measure`, or it looked from the wrong directory. It is the same command with `--auto-measure`. `Measure in` gives the directory to run it from when that is not the current one, with relative `--ai-dir`, `--context-file` and `--config` paths adjusted to match. A `Note` says that `Rerun` repeats the original run and can fail again. `Measure` is for the metric in its own entry. Another `Note` appears when other metrics could still make the command fail, or when a METRICS path that is not a regular file could stop it with exit 2. In JSON it is `measure` on the item (`null` when there is none).
- `Run first` uses the preflight answer's test ranking (see `charter adf context --files` below) and is `unknown (...)` without direct evidence. It gives a command only when the repo root has a `pnpm-lock.yaml` and its `package.json` depends on vitest. Otherwise it names the test file. A test whose runner is installed in a package below the root also gets no command: the line names the test and says `run it from <dir>`, and `firstTest` in the JSON has `commandDir`. The command is given only for a test file name that bash, PowerShell and cmd all read the same way, the same rule as the preflight's `Run first` (see `charter adf context --files` below). Any other name gets no command: the line reads `no command; the first test is "<name>" (<reason>; its file name has characters some shells or the test runner read specially)`, with the name shown as a plain-ASCII JSON string in which every character other than ASCII letters, digits, space and `_ . / : = + , @ -` is a `\uXXXX` escape (quotes, `$`, backticks, `%`, `!`, curly quotes, every non-ASCII letter, bidi and zero-width characters, line breaks). It is JSON, not a command or a usable path (on Windows its backslashes are path separators): pasted into bash, PowerShell or cmd it runs nothing, and `JSON.parse` gives the name back. A test known only by its folder (`test/merge.ts`), in a repository where no `package.json` names its runner, reads the same with that as the reason: `no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown`. JSON `firstTest.command` is `null`, and `firstTest.commandNote` says why; the text gives the same reason. So does a test placed by its name or its history for which Charter knows no command, with the reason `Charter knows no command for this test`. A first test with only weak evidence (thin git history, or the file's name alone on a test in another package, in a fixture folder, or beside a test that does use the file) has its reason start with `weak evidence:`, and `firstTest.weak` is `true`, as in the preflight answer.
- `Rerun` starts the CLI file that just ran, with `node`, so it needs no global `charter` and no particular package manager. It repeats the flags that affect pass or fail. It also repeats `--config` and `--stale-threshold`, which do not. `--format` is left out, and so is an inline `--context` that `--context-file` overrides. The path is relative to the current directory when the CLI is inside the repo, and absolute otherwise. Under Yarn Plug'n'Play it is `yarn charter` where `@stackbilt/cli` is a declared dependency. When Charter cannot tell how it was started, it says so and prints only the arguments. An argument is printed as is when it has only ASCII letters, digits and `_ + = : . / -` and does not start with `-` (PowerShell splits a bare `-fix.auth` into `-fix` and `.auth`), and in double quotes when it also has spaces, `,`, `@`, `[ ]` or `{ }`, or starts with `-` (`--task "-fix.auth"`, `--ai-dir "-pkg.v2/.ai"`); bash, PowerShell 5.1 and cmd were checked to read those the same way, typed or saved in a script file. Charter's own flags (`--ci`, `--ai-dir`, ...) stay bare. Any other argument (an inline `--context` JSON, a `--task` with `&`, `%`, `$`, `(`, a quote or a curly quote, any non-ASCII character in a `--task`, an `--ai-dir` or the path of the CLI itself, ...) is put in single quotes for a POSIX shell, and a `Note` says to run the command in sh, bash or Git Bash, because PowerShell and cmd read that quoting differently and can run part of an argument as a command. An argument with a line break, control character or invisible formatting character (a bidi override, a zero-width space) cannot be shown faithfully by any quoting, so then the command is not printed: `Rerun` shows the arguments as plain-ASCII JSON strings, and a `Note` says why. `Note` lines also cover anything else that affects the rerun, such as a missing `--ci`. Each command's notes follow it: a `Measure` command's notes come right after `Measure` (and `Measure in`), and the rerun's after `Ceiling`, just before `Run from` and `Rerun`. `Run from` appears when the command must run in a subdirectory. `Run from`, `Measure in`, `Source`, `Declared in` and the paths in a repair are printed as is or in double quotes when every shell reads them alike (with `./` before a relative path that starts with `-`, so `cd` does not take it as an option), and otherwise as plain-ASCII JSON strings, so a directory name cannot add a command or a fake line. The same goes for the file names, symbol names and metric units in a reason or a `[unit]` (`imports "x\u0024\u0028id\u0029.ts" directly ...`). The `Note` that Rerun does not measure a metric that `Measure` does is also in JSON `gateRepair.rerun.notes`.
- For a failing metric, the stale-baseline warning in text output no longer recommends a higher ceiling.
- JSON adds `gateRepair` on failing runs: `items`, `ceilingNote`, `rerun` and `lines` (exactly the text block). Every existing key and value is unchanged. That includes `staleBaselines[].recommendedCeiling` and the `metrics recalibrate` entry in `nextActions`, so for a failing metric `ceilingNote` says that neither is a repair.
- If the block cannot be built, it says so. The verdict and exit code do not change.
- A METRICS source that exists but cannot be read (a directory, for example) still stops the command with exit 2 and no verdict. The error now names the metric and the file.
- The CI workflow runs this command, so it prints the block. The generated pre-commit hook does too, unless `package.json` has a `verify:adf` script, which it runs instead. The script that `charter setup` and `charter bootstrap` now write runs this command with `--format text`, so it prints the same block. An older generated script with `--format json` has the same lines under `gateRepair.lines`. A custom script prints whatever it runs. If it does not run `charter adf evidence`, the hook prints no block and does not check ceilings. `charter setup` (except `--detect-only`) and `charter bootstrap` replace any other `verify:adf` script with the current one. That includes a custom script, and no backup is made.

Output includes constraint results, weight summary (load-bearing / advisory / unweighted), sync status, advisory-only warnings, and a `nextActions` array.

### charter adf metrics recalibrate

Recalibrates metric baselines and ceilings from current measured LOC. Requires a rationale for every recalibration to maintain audit trail.

```bash
npx charter adf metrics recalibrate --auto-rationale                   # auto-generate rationale
npx charter adf metrics recalibrate --reason "post-refactor baseline"  # custom rationale
npx charter adf metrics recalibrate --headroom 20 --dry-run            # preview with 20% headroom
npx charter adf metrics recalibrate --auto-rationale --format json     # machine-readable
```

- `--headroom <percent>` — percentage above current LOC for ceiling calculation (default: `15`, range: 1–200)
- `--reason "<text>"` — required rationale text (mutually exclusive with `--auto-rationale`)
- `--auto-rationale` — auto-generate rationale from headroom and metric count
- `--dry-run` — preview recalibration without writing files
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

**Behavior:** Parses all METRICS sections across manifest modules, measures current source file line counts, calculates new ceilings as `ceil(current × (1 + headroom / 100))`, and appends entries to the `BUDGET_RATIONALES` section with format:

```
{metric}_{ISO_DATE}: {old} -> {new}, ceiling {oldCeiling} -> {newCeiling}; {rationale}
```

One of `--reason` or `--auto-rationale` is required.

### charter adf compile

Outbound compiler: renders the `.ai/*.adf` source tree into flat vendor agent-config files. The inverse of `charter adf migrate` and `charter adf tidy`, which fold vendor content back into `.ai/`.

```bash
npx charter adf compile --target claude                 # print to stdout
npx charter adf compile --target all --write            # re-render targets in compiled mode (or absent)
npx charter adf compile --target all --write --mode compiled # also switch pointer/unmanaged files to compiled
npx charter adf compile --target all --check            # CI drift gate, by each file's mode
npx charter adf compile --target claude --write --force # overwrite hand-authored content (never changes mode)
```

- `--target <claude|agents|cursor|gemini|all>` — vendor target: `claude`→`CLAUDE.md`, `agents`→`AGENTS.md`, `cursor`→`.cursorrules`, `gemini`→`GEMINI.md`. `all` requires `--write` or `--check`.
- `--write` — write output to the repo root for each target in compiled mode or absent, subject to the overwrite guard below
- `--mode compiled` — with `--write`, also convert targets in `pointer` or `unmanaged` mode. The `VENDORS` record is set to `compiled` before the file is written; if it cannot be recorded, nothing is written (`refused-record`, exit 1). If the file write itself fails, that target's record is restored, the target is reported as `refused-record` with `writeError`, and the remaining targets are still processed (exit 1). `compiled` is the only accepted value: to make a file a pointer, run `charter adf vendor set <file> pointer`. `--mode` without `--write`, or another value, exits 2.
- `--check` — verify each target by its mode; exit 1 on drift (see below)
- `--force` — with `--write`, bypass the overwrite guard. It never changes a file's mode: a pointer or unmanaged target still needs `--mode compiled`.
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

Default with no `--write` or `--check` prints to stdout, single target only.

**Modes.** Each target's mode comes from the `VENDORS` record in `manifest.adf` (see [`charter adf vendor`](#charter-adf-vendor)). A file with no entry is classified by its markers: the compile banner means `compiled`, a pointer marker means `pointer`, anything else is `unmanaged`. A missing file with no entry is compiled as before.

`--write` per target:

| Mode | `--target all` | single `--target` | with `--mode compiled` |
|---|---|---|---|
| compiled, or absent and unrecorded | written | written | written |
| pointer | skipped (its `[skip]` line names the command), exit 0 | refused, exit 1 | record set to compiled, then written as `Written CLAUDE.md (mode: pointer -> compiled)` |
| unmanaged | skipped, exit 0 | refused, exit 1 | as pointer, but an existing hand-authored file also needs `--force` |

**Legacy `agents.md` key.** When `AGENTS.md` is recorded under the legacy name `agents.md` (one physical file on a case-insensitive filesystem), `--target agents|all --write --mode compiled` refuses that target as `refused-legacy-spelling` (exit 1): nothing is rendered and the record is not touched, because the git path is still lowercase. Its remedy is `charter adf vendor rename-legacy && charter adf compile --target agents --write --mode compiled`. Without `--mode`, the target is skipped or refused as before, and its remedy is that same rename-first command.

When every target is skipped, compile says that nothing was written and how to switch. JSON output keeps `written`, `refused` and `nextActions`, and adds `skipped` and `targets` (one row per target: `state`, `source`, `status`, `recordedMode`, `previousMode`, `remedy`, `writeError`, `retainedSections`, `retainedSource`, `retainedSkipped`, `retainedAmbiguous`). `previousMode` (`pointer` or `unmanaged`) is how a JSON consumer tells a conversion from a re-compile.

**Retained sections.** Compiled output keeps your own `## Environment` section and the other sections `adf tidy` retains (`## Session ...` other than `## Session Start`, and headings containing Protocol, Receipt, Provenance or Registration). They live in a block at the very end of the file, after the module index:

```markdown
<!-- charter:retained:start -->
<!-- Kept verbatim by charter adf compile. Edit freely between the retained markers. -->

## Environment
- Use WSL for builds
<!-- charter:retained:end -->
```

`--write` carries them from wherever they are:

- An existing block is copied as it stands, so an edit inside it survives every re-compile, and a section you delete from it stays deleted. Delete the whole block (both markers) to stop carrying anything.
- A compiled file with retained sections outside the block (for example a hand-added `## Environment`) gets them moved into the block. An all-caps heading the compiler could have produced, of one word or several (`## PROTOCOL`, `## DEPLOY PROTOCOL`), is never carried, whether it is a section since removed from `.ai/` or one you wrote, because the two look the same; neither is `## Module Index`. When the file has a section like that which the render does not account for (the render has no such heading, the file has more copies of it than the render, or it comes after the module index or the retained block), `--write` prints the `was not carried` warning below and lists it in `retainedSkipped`. `--check` and a `--write` that refuses say beforehand that it `will not be kept`, and list it in `retainedSkipped` too. One case gets no message: your section sits among or right after the compiled ones, before any module index or block, and `.ai/` later gains a section with the same heading. Charter then takes yours for an older version of that one, and `--write` replaces it. Two cases refuse instead and change nothing: `--write`, when a section such as `## Environment` follows an all-caps heading the render does not have (see `refused-ambiguous` below), and `adf vendor restore`, which names the section. To keep such a section, move it into the block, or give it a heading that is not all caps (`## Deploy Protocol`).
- A pointer converted with `--mode compiled` carries the retained sections that differ from its template.
- A hand-authored file converted with `--mode compiled --force` carries its retained sections; the rest is discarded.

A file with nothing to carry gets no block, so its output is byte-identical to the plain render. The block uses the HTML markers in every target, `.cursorrules` included. Sections keep their source order, and the output is LF. A carried section whose heading matches a compiled one (say `## CONTEXT`) is kept, with a warning on stderr. The written line names what was kept: `Written CLAUDE.md (kept ## Environment)`. `adf compile` without `--write` prints the plain render, with no block. `adf tidy`, `doctor` and `adf migrate` ignore the block, because it is a Charter sentinel.

A retained-looking section can really be rendered `.ai/` text: a `## Session notes` or `## Environment` line inside a `.ai/` text value, left in the compiled file after you edited or removed that value. Compile handles such sections as follows:

- If its heading appears in a current `.ai/` module, it is compiler output. It is not carried. Compile prints `<file>: <heading> was not carried: it looks like compiler output from .ai/. If it is yours, move it into the retained block.` (or `the file's first retained block`, when it has one) and lists it in the row's `retainedSkipped`.
- If it sits inside a generated section's span (from a `## KEY` heading to the next generated heading or the module index) that no longer matches the current render, and no `.ai/` module holds its heading, it could be stale output or your own text. `--write` will not drop it. That target is refused as `refused-ambiguous` (exit 1, nothing written, `VENDORS` unchanged), named in `retainedAmbiguous`. The first remedy keeps it: wrap it in place between `<!-- charter:retained:start -->` and `<!-- charter:retained:end -->` (the two lines are printed), then re-run `--write`. The second, `--write --force`, discards it and lists it in `retainedSkipped`. `--check` reads such a file as `stale` with `staleReason: "retained-ambiguous"` and gives the same two remedies.
- A section appended after the last rendered section is still carried when that section matches the current render.

Parsing follows Markdown. A `## ` line, a module index fence or a retained marker inside a ```` ``` ```` or `~~~` code fence is text, and an indented `    ## x` is code, not a heading. Marker lines match with the same loose whitespace that `stripCharterSentinels` accepts (`<!--charter:retained:start-->` works). A marker line that the render itself contains, quoted in a `.ai/` text value, never starts the block.

Converting a pointer refuses (exit 1, nothing written, `VENDORS` unchanged) when content the output would not carry would be lost. This also applies to a file recorded `compiled` that still looks like a pointer, under plain `--write`:

- `refused-bloated`: the pointer carries items `adf tidy` would extract. The first remedy is `charter adf tidy --source <file>` (moves them into `.ai/`, then re-run). The second is `--mode compiled --force`, which discards N item(s).
- `refused-would-drop`: other lines of yours (an extra note, an edited title, edited `## Session Start` text from an older pointer, or a line you added to or changed in the preflight block) would be lost. Charter pointer-template lines and the module index do not count. Move them under `## Environment` or into a `.ai/` module, or pass `--force`, which discards N line(s).

`--force` skips these refusals but never drops retained sections. `refused-retained` is retired: a pointer with notes under a retained heading is now written, with the notes carried.

Limitations:
- Outside the block, only retained-heading sections are kept. A non-retained section after the block, or the non-retained content of a second `charter:retained` block, is dropped, as before. So is a retained section in a second block whose heading is all caps, with the `was not carried` warning: put it in the first block.
- Edits to a compiled file's own `## Module Index`, preflight block or preamble are not kept. The banner says DO NOT EDIT, and that is by design.
- `--check` still compares bytes, so a CRLF checkout of a compiled file reads stale.

`--check` per target:

| Status | When | Exit |
|---|---|---|
| `fresh` / `stale` | compiled: the file equals / differs from what `--write` would write, which is the render plus the file's own retained block (remedy: `compile --target <t> --write`). `staleReason` is `retained-ambiguous` when a legacy section may be stale `.ai/` output or yours (see retained sections), `retained-unfenced` when retained sections sit outside the block (the remedy keeps them), else `content`. `retainedSkipped` lists sections `--write` would leave out, and the text output names them: if one is yours, move it into the retained block first | 0 / 1 |
| `missing` | no file on disk, and recorded, named with `--target`, recorded as legacy `agents.md` (for `AGENTS.md`), or not known to be unrecorded because the manifest does not parse, `VENDORS` is not a list, or it has an entry Charter cannot use for that file or a malformed one that names no file (the remedy is to fix the manifest; an entry for a file Charter does not know is ignored) (a recorded pointer suggests `adf vendor restore <file>` or `adf vendor set <file> unmanaged`) | 1 |
| `pointer-ok` | pointer with nothing `adf tidy` would extract | 0 |
| `pointer-bloated` | pointer carrying content that belongs in `.ai/` (remedy: `adf tidy --source <file>`) | 1 |
| `mode-drift` | recorded `compiled` or `pointer`, but the file looks like another mode. Both fixes are printed, the content-preserving one first; regenerating says how many items it would discard | 1 |
| `skipped-unmanaged` | unmanaged: not checked | 0 |
| `skipped-absent` | `--target all` only: not on disk and not recorded in a readable `VENDORS`, so not checked ([#497](https://github.com/Stackbilt-dev/charter/issues/497)). A file named with `--target` reads `missing` | 0 |

No `--check` remedy suggests `compile --write` for a pointer or unmanaged file. An edit inside the retained block never makes a file stale, unless you paste in an unedited copy of the preflight block, which `--write` removes. A compiled file with a hand-added `## Environment` outside the block reads `stale` (`retained-unfenced`) until one `--write` moves it into the block. The comparison is still byte for byte, so a CRLF checkout of a compiled file reads stale. JSON output keeps `stale` (stale, bloated and drifted files), `current`, `missing`, `upToDate` and `nextActions`, and adds `skipped` and `targets` (each row has `staleReason`, null unless stale, and `retainedSkipped`, empty unless stale).

**Overwrite guard.** With `--write` and no `--force`, compile writes an existing file only when it recognises it as Charter-owned — either compiler output (carrying the compile banner) or a Charter thin pointer. A hand-authored file with no Charter marker is refused (`refused-hand-authored`). A pointer is refused only over content the output would not carry (`refused-bloated`, `refused-would-drop`; see retained sections above).

These refusals happen before the record is touched, so a refused target never changes `VENDORS`.

#### The preflight block

Every pointer (`CLAUDE.md` thin and hybrid, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, both Copilot files) and every `adf compile` target carries the same short block, between `<!-- charter:preflight:start -->` and `<!-- charter:preflight:end -->` ([#448](https://github.com/Stackbilt-dev/charter/issues/448)). It says what `charter adf context --files <path>` tells you before you edit a file, and shows one trimmed example answer saved from Charter's own repo. It replaces the `## Session Start` section that told agents to call `charter_context` first. That MCP tool is still available, and the block mentions it as optional. Preflight is optional too: if the CLI is missing or too old, the block says to skip it.

- **Version.** Only a CLI that prints the preflight answer (3.0.0 or newer) writes the block. The block also names that version, because the file can outlive the CLI that wrote it: 2.1.0 accepts `adf context --files` but prints only keywords and modules.
- **Upgrading.** Existing pointers are not rewritten until you ask, or until `adf tidy` has other content to move out of them. To update one, run `charter adf vendor restore <file>`. It keeps `## Environment` and the other retained sections, refuses if any other line of yours would be lost, and records the file as `pointer` in `VENDORS` if it has no entry. Compiled files from older versions read `stale` in `--check` until you run `charter adf compile --target all --write`.
- **Your edits.** `adf tidy`, `adf migrate`, `doctor` and `score` ignore the generated lines, so they never move into `.ai/`, count as bloat or affect the score. If you edit a pointer's block, `adf tidy` keeps your version of the whole block in place, while `doctor` and `score` still check the lines you wrote. `vendor restore` and `compile --mode compiled` refuse to drop lines you added or changed. If you only deleted generated lines, they put the full block back. They also drop an unedited copy that was moved or pasted under a kept heading such as `## Environment`, so the file ends up with one; an edited copy there is kept, and so is one quoted in a closed code fence. `compile --force` and `bootstrap --force` still overwrite a Charter-managed pointer, edits included. A block pasted into a hand-written file does not make that file Charter's.

### charter adf tidy

Scans vendor config files for content added beyond the thin pointer, classifies it, routes it into ADF modules, and restores the pointer. Runs automatically in the generated pre-commit hook.

```bash
npx charter adf tidy                        # classify and route, restore pointers
npx charter adf tidy --dry-run              # preview without modifying files
npx charter adf tidy --dry-run --ci         # exit 1 if bloat found (pre-commit gating)
npx charter adf tidy --source CLAUDE.md     # single file
npx charter adf tidy --source CLAUDE.md --source GEMINI.md --dry-run --print-paths   # what the hook runs
```

- `--dry-run` — preview without modifying files
- `--ci` — exit 1 if bloat is found; combine with `--dry-run` for gating
- `--source <file>` — tidy this file instead of scanning all vendor configs. Repeat it to tidy several files, in argument order. Two names for one file (`AGENTS.md` and `agents.md` on a case-insensitive filesystem, or a hard link) are tidied once. A `--source` with no value is a usage error (exit 2).
- `--print-paths` — print one line per file tidy writes (or would write, under `--dry-run`): `vendor <path>` lines, then `module <path>` lines, repo-relative with `/`. Nothing else goes to stdout; warnings go to stderr. No lines means tidy writes nothing. Cannot be combined with `--format json` (exit 2).
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

Retained headings (`## Environment`, `## Module Index`, `## Session*`, and operational protocol headings) are kept in the vendor file verbatim rather than routed into `.ai/`.

Tidy moves your text or keeps it, but never drops it ([#448](https://github.com/Stackbilt-dev/charter/issues/448)):

- **Text that stays.** An item classified to stay in the vendor file (WSL, Windows and other environment notes, and lines that talk about the file itself) is kept under `## Environment`, first in that section, with code in its fences and a table as written. A header-style line you added to the pointer's opening lines (a `>` quote, an HTML comment, a `#` heading) that no Charter template has is kept there too when tidy rewrites the file.
- **One item each.** Prose of several lines becomes one list item for each heading, paragraph (its lines joined by spaces, but split at a hard line break), `*`, `+` or `1)` item, `>` line, row of a table without outer pipes, and line of `---`, `===` or `***`, so the section still reads back as a list ([#529](https://github.com/Stackbilt-dev/charter/issues/529)). Indented code is one item with its blank lines and nesting, without the indent its lines share; a `- ` or `1. ` line in it is still taken as an item of its own. Text that needs its line breaks but is not in a code block, such as a folder tree, front matter or an HTML comment, becomes one line, as markdown shows it: put it in a fence first. A section that holds code, fenced or indented, or a table reads back as text. `adf migrate` writes the same items.
- **Duplicates.** An item is dropped only when `.ai/` already holds the same text. Line endings never count.
  - Fenced code must match line for line; only the fence characters, trailing whitespace (which `parseAdf` trims) and the indent of the list item that holds it (at most the two spaces of `- `) are ignored, so code that differs in indentation, tabs or spacing is moved.
  - Prose of several lines is compared whole, before it is split: it is dropped when one `.ai/` section holds all of it, in order and with nothing between, as items of their own or as the one item earlier versions wrote.
  - Text is compared together with the code or table directly after it, and a heading with its text, or with a deeper heading directly under it. They are dropped only when one `.ai/` section holds them next to each other. So a heading that comes again over other text or code is kept, and code directly under another heading is written again with it. This looks only at what comes directly after the text: a second code block under a heading is compared on its own, so it is dropped when `.ai/` has it anywhere, and then it is missing under that heading.
  - A list item is compared on its own and never written twice in a section. A heading alone, or a single line of text, directly over it is kept when the item is new and goes to the same section. A heading with text under it is not kept over a new item, nor is a heading when only a later item is new: that item is then added at the end, without the heading. A heading over items that go to another section, such as rules in `CONSTRAINTS`, is compared on its own. When it cannot tell, Charter keeps the text: `.ai/` can then hold an item twice, also once more for text that an earlier version wrote without its repeated heading.
  - Text in `CONTEXT` never makes a rule bound for another section a duplicate. A sentence that is both a heading and a rule is then in `.ai/` twice, and so is a rule that is a list item in `CONTEXT` and comes again as a rule.
  - An item on more than one line (CommonMark indented code, a paragraph an earlier version wrote) must match with the indent of every later line; only line ends are trimmed.
  - One line of prose is compared with runs of whitespace made one space, except inside a `` `code span` ``.
  - One that differs by a word, a flag or punctuation is moved too, so `.ai/` can then hold both; prune them by hand.
  - In one run tidy writes the same text once (compared as above), from whichever vendor files, sections and modules it comes; `adf migrate --merge-strategy dedupe` does the same across every vendor file it migrates, and adds nothing the target module already holds, in a text section too.
  - Code that 2.x tidy wrote with its lines at column 0 (`  - ```py` followed by unindented code) is never a duplicate: reading the file back cannot tell how far those lines were indented. That code is moved again, so `.ai/` can hold it twice, and it may be moved once more when that vendor text is restored and tidied again; prune the copies by hand.
  - The generated `.ai/context.adf` is not compared against, also after `adf fmt --write` has decorated it.
  
  Because more is moved than before 3.0.0, `adf tidy --dry-run --ci`, `adf compile --check` and the doctor bloat check can report bloat in a vendor file they used to pass.
- **Later rewrites.** HTML comments and table rows in an `.ai/` text section are kept whenever the file is rewritten (`adf fmt --write`, another tidy, `adf patch`), and a fenced block keeps every line. A file with text above its first section header is not rewritten: the command exits 2 (see [charter adf fmt](#charter-adf-fmt)). As before 3.0.0, reformatting can change how metric numbers are written (`1.50` becomes `1.5`), whitespace, indentation and nesting: a line that starts with a tab instead of the section's two spaces, such as a Makefile recipe, loses that tab; trailing whitespace is trimmed from lines that hold text; and a later line of a list item that starts with `- ` becomes an item of its own when every line of the section is an item, with its text but not its nesting. Every later line of a multi-line list item or map value is written two more spaces in, and read back without them, so a line such as `IMPORTANT: run the full suite` is not read back as an `.adf` section. A later line of a map value that reads `KEY: value` comes back as an entry of its own, text kept. Text after the colon of a section header whose body is a list, map or metric is kept there, never added to the items. When `adf patch` replaces that section's content with text (`REPLACE_SECTION`), the text after the colon goes with the old body.
- **Order.** Tidy writes the `.ai/` modules first and rewrites the vendor files only after every module is written. When a module does not parse, or its section holds metric rows, tidy exits 2 before it writes anything, with `--dry-run` too. If writing a module fails, tidy stops before any vendor file changes: modules written before it keep the items moved into them, and the vendor files still hold them too; run tidy again, and those copies are dropped as exact duplicates.
- **Rows.** In a section of `KEY: value` rows, the rows become list items (`- OWNER: ann`) and the moved text goes after them.
- **Not kept.** The `## ` heading of a section whose items move into `.ai/` only decides where they go. Markdown markers can change: `### ` before a heading, and a number before a list item, are dropped, and a nested item's indent is not kept.

Tidy reads each vendor file's mode from the `VENDORS` record and processes only pointers. Compiler output is skipped. A file carrying the `GENERATED by charter adf compile` banner is not a thin pointer — it is the full ruleset rendered *from* `.ai/` — so tidy reports it and leaves it alone rather than folding `.ai/` back into itself ([#296](https://github.com/Stackbilt-dev/charter/issues/296)). Edit the `.ai/` modules and re-run `charter adf compile --write` instead. The banner wins whatever the record says. A file recorded `compiled` without a banner is also skipped (status `compiled`); its warning names the content-preserving fix first (`adf vendor set <file> pointer`, then `adf tidy --source <file>`) and says how many items regenerating would discard, and an `unmanaged` file (recorded, or hand-authored with no Charter marker; it used to report `not-found`) gets status `unmanaged`. A file recorded `pointer` that has no pointer marker is skipped rather than guessed at. JSON rows add `vendorFile`, `mode`, `source` and `skipReason`, and the JSON result adds `paths` (`vendor`, `modules`), the files `--print-paths` lists. A `--source` path that is not a repo-root vendor name keeps the marker logic. `AGENTS.md` and `agents.md` that are one file on disk are tidied once. Tidy never writes the record.

### charter adf populate

Auto-fills ADF files from codebase signals — `package.json`, README, and stack detection. Populates `CONTEXT` in `core.adf`, `backend.adf` and `frontend.adf`, and `STATE` in `state.adf`.

```bash
npx charter adf populate --dry-run   # preview
npx charter adf populate             # fill empty sections
npx charter adf populate --force     # overwrite existing custom content
```

- `--dry-run` — preview without writing
- `--force` — overwrite sections that already hold custom content. A section whose header has text after the colon over a text body (`CONTEXT: note` with more lines under it) is left as it is and reported `refused` (`could not be edited in place`), also from bootstrap: move that text below the header and run it again. Before 3.0.0 the body was replaced and the header text left stranded.
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

Without `--force` (or `--yes`), `CONTEXT` is filled only while it is absent, empty, or exactly the template's text, and `STATE` only while it is empty or exactly the template's text (an absent `STATE` is not added); one line of your own leaves it alone. Stack constraints (the ESM `.js` import rule, the Cloudflare Worker rule, the pnpm `workspace:` rule) go into `core.adf`'s `CONSTRAINTS` only while the section is untouched: the template's bullets, in order, followed by nothing but bullets populate itself added. A missing section is created (`[load-bearing]`) only while populate has no record for the file. It goes right after whichever of `GUIDE` and `CONTEXT` comes later (by each one's first occurrence), which in the scaffold's order (`CONTEXT`, `GUIDE`, `CONSTRAINTS`, `METRICS`) is its own place; when populate also adds a missing `CONTEXT` in the same run, that `CONTEXT` is appended at the end of the file and `CONSTRAINTS` follows it. A constraint populate has added or offered before is never added again, even after you delete it. A `CONSTRAINTS` you have edited in any way (a default deleted or reworded, a bullet of your own, every bullet removed) is left alone; a newly detected constraint for it is reported once (a `reason`, plus `notAdded` with `section`, `why` and `constraints`, on the `core.adf` result row) and recorded as offered, so later runs stay quiet. Add it by hand if you want it. Only the bullets are compared, not the header's weight or decoration. With `--force` (or `--yes`), any detected constraint not present is appended to a `CONSTRAINTS` list and an emptied one is filled; a deleted default is never restored. Edits are in place: only the filled section's lines, or an added `CONSTRAINTS` bullet, change, and line endings and the rest of the file are kept byte for byte. A file the edit cannot be applied to cleanly (re-parse check) is reported with `status: "refused"` and a reason naming the section that would not re-parse.

**`.ai/.populate.json`.** Populate's memory of which stack constraints it has added to or offered for each file: `{ "version": 1, "constraints": { "core.adf": { "added": [...], "offered": [...] } } }`, lists sorted, two-space JSON with a trailing newline. Keys are bare module file names (`.ai/core.adf` is read as `core.adf`); a key with no file name (empty, or ending in `/` or `\`) makes the record invalid. An entry whose lists are both empty counts as not recorded. Fields other than `version`, `constraints` and each entry's `added`/`offered` are ignored and dropped when populate rewrites the record. It is written only when it changes (never by a run with nothing to do, never by `--dry-run`), and the result lists it as a row with `status: "recorded"` (`Created .ai/.populate.json`); it is not counted as a populated module. Commit it with the rest of `.ai/`: without it, a constraint you deleted can come back on a fresh clone. Deleting it makes populate behave as on a repo it has never seen. A UTF-8 BOM is ignored. A record that is not valid JSON, is not version 1, or does not have this shape is never rewritten. While it stays invalid, or cannot be written (read-only), populate adds no stack constraints to any file (it still fills `CONTEXT` and `STATE`), since a constraint it cannot record could come back after you delete it. The record's row says so with `status: "refused"` and a one-line reason on every run, and the `core.adf` row carries `constraintsSkipped` (`stack constraints not checked: .ai/.populate.json is invalid (see its row)`). `adf init --reset-adf` and `bootstrap --reset-adf` drop the entry of each module they leave at the template (replaced, created, or already the template), after backing the record up to `.ai/.backup/` like the modules, and say so in the run's warnings; the reset module's stack constraints are then filled in again. An invalid record, or one that cannot be backed up or written, never stops the reset: the warning names the entries it could not drop (populate then treats their constraints as already handled) and asks you to fix the file and remove them by hand.

### charter adf context

Resolves which ADF modules apply to a set of file paths and/or explicit keywords. Keywords come from two path signals plus `--keywords`:

- **Extension and directory signals** — fixed mappings, for example `src/components/*.tsx` → `react`, `ui`, `frontend`.
- **Path tokens** — the path's own names, split on `/`, `\`, `-`, `_`, `.` and camelCase and lowercased: `packages/adf/src/manifest.ts` → `adf`, `manifest`, which matches a module triggered on `ADF`. A stop-list drops generic segments: layout roots (`packages`, `src`, `lib`, `dist`, `build`, `bin`, `vendor`, ...), checkout roots (`home`, `documents`, `desktop`, `repo`, `repos`), entry points (`index`, `main`, `mod`), test scaffolding (`test`, `tests`, `spec`, `fixtures`, `mock`, ...), extensions (`ts`, `js`, `json`, `md`, `yaml`, ...), `node_modules`, single characters and pure numbers. Words that are also common domain names (`users`, `projects`, `workspace`, `code`) are not stop-listed, so `src/users/` inside a repo still routes.

Both path signals read each path after it is made relative to the repo root (`git rev-parse --show-toplevel` from the `--ai-dir`'s parent, or that parent itself outside git; looked up once per run):

- Absolute POSIX and Windows paths (`C:\Users\x\repo\packages\adf\src\manifest.ts`), `./` and `../` are handled. On Windows, a Git Bash / MSYS path (`/c/Users/x/repo/...`, either case of drive letter) or Cygwin path (`/cygdrive/c/...`) is read as the drive path it names (`C:\Users\x\repo\...`). Only `--files` (and MCP `files`) get this conversion; an MSYS-spelled `--ai-dir /c/...` that reaches Charter unconverted is not, so pass it as `C:/...`. Symlinks and junctions are resolved on both sides, so a checkout opened through a link still matches the real path git reports.
- A relative path is resolved in this order (the same for the CLI and MCP `files`, where the current directory is the server's):
  - **Current directory inside the repo:** the path is read from the current directory first, whenever a file exists there, even if the `.ai/` parent also has one at that path. If none exists there, it is looked up under the directory that holds `.ai/` (where manifest METRICS paths are written from), then under the repo root, and read from the first one it exists under. So `--files packages/adf/src/manifest.ts` from `packages/cli` does not pick up `cli`, and with `.ai/` in `apps/web/` below the git root, `--files src/x.ts --ai-dir apps/web/.ai` from the git root reads `apps/web/src/x.ts` unless the git root has its own `src/x.ts`.
  - **Current directory outside the repo, path resolving into it:** from a directory above the repo, `--files repo/src/x.ts --ai-dir repo/.ai` is read as that file (`src/x.ts`).
  - **Current directory outside the repo, path resolving outside it** (for example an MCP server started from another project): the current directory is ignored, even if it holds a file at the same relative path. The path is read from the `.ai/` parent, else the repo root, wherever it (or, for a new file, its first segment) exists, and from the `.ai/` parent otherwise. So with `.ai/` in `apps/web/`, `src/x.ts` reads `apps/web/src/x.ts`, and a new top-level file such as `README.md`, which exists in neither, reads `apps/web/README.md` and picks up the `web` path token.
- A file that does not exist yet is ambiguous when the directory it starts with (its first path segment) exists under the `.ai/` parent or the repo root but not under the current directory: `--files packages/adf/src/new-file.ts` from `packages/cli` may be a new file at the root's `packages/adf/src/` or under `packages/cli/packages/adf/src/`. Its label, and the file the contract, first-test and freshness parts check, is the repo-relative reading (`packages/adf/src/new-file.ts`). It is routed (and matched to ceilings) on both readings, so the ambiguity can only add modules, never drop one. In a flat layout that leaves the keyword set what the cwd-relative reading alone gave (`scripts/gen.mjs` from `packages/cli` still loads a module triggered on `cli`), with the repo-relative reading's keywords listed first; with `.ai/` below the git root, the `.ai/` parent reading can add modules and ceilings. Any other new file stays relative to the current directory.
- The directories the checkout sits in (`Users`, `home`, or an `api/`, `test/` or `session/` folder above the repo) never become keywords. A path outside the repo adds no path tokens and no directory signals; only its extension signals count.

```bash
npx charter adf context --files "src/api/routes.ts,src/db/schema.sql"
npx charter adf context --keywords "auth,migration"
npx charter adf context --files "src/ui/Button.tsx" --bundle
```

- `--files <paths>` — comma-separated file paths to derive keywords from
- `--keywords <text>` — additional keywords, in addition to any derived. Accepts a comma-separated list or free text: the value is split on whitespace and `,;:()[]{}`, and single characters are dropped.
- `--bundle` — emit the merged ADF document instead of the resolution summary
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

Reports the derived keywords and each resolved module as `DEFAULT` or `ON_DEMAND`. With `--format json`, the output has `keywords`, `phrases` when the keywords name a trigger of several words (see [`charter adf bundle`](#charter-adf-bundle)), and `resolvedModules`, plus `triggerMatches`: one row per on-demand trigger (`module`, `trigger`, `matched`, `matchedKeywords`, ...), the same shape `--bundle` emits, so you can see which keyword or path token loaded which module. `triggerMatches` is additive; existing keys and exit codes are unchanged.

**Preflight answer (`--files`).** Before the module detail, text output starts with what binds the files:

```
$ charter adf context --files packages/cli/src/commands/adf-evidence.ts
Binds:     adf-dev.adf → "ADF package has zero runtime dependencies"  (.ai/adf-dev.adf:18)
           ...
Headroom:  adf_evidence_loc 261/313 → 52 lines left [pass] (core.adf)
Contract:  exit codes + --format json pinned by evidence-contracts.test.ts → breaking = major + migration note; additive = minor
Run first: pnpm exec vitest run packages/cli/src/__tests__/integration/evidence-contracts.test.ts
           (references adfEvidence (9); pins this file's contract; 2 more ranked in --format json)
Fresh:     HEAD fcd73f3 on main, tree clean, checked live
```

- `Binds` lists the `[load-bearing]` rules of each resolved ON_DEMAND module with its source line, the rule on a section's header line (`CONSTRAINTS [load-bearing]: Keep exit codes stable`, above a list) included. DEFAULT_LOAD modules apply to every file, so they are not listed. Without `--bundle`, a module the ADF parser rejects, or one the manifest lists but that is missing (or is not a readable file), is shown as `(unreadable: <reason>)` (`not found` for a missing file, `not a file`, `permission denied (EACCES)` or `(EPERM)`, or `read failed (<code>)`; never an absolute path) and the command still exits 0; with `--bundle` (and over MCP `getProjectContext`) a parse error or missing module fails the command as before (exit 2, or an MCP error result). A FIFO, or an endless device such as `/dev/zero`, named as any module in the manifest can make the command hang: with or without `--bundle`, when a queried file is listed under the manifest's METRICS; and with `--bundle` or over MCP `getProjectContext` (which then stops answering), whenever that module is loaded. With several files, a module that only some of them trigger ends each line with `for <file>, ...` (the files whose own path keywords trigger it). A module every file triggers has no suffix.
- `Binds` also lists, first, every rule that names the file, in any module the manifest lists, DEFAULT_LOAD ones included: `core.adf → "<rule>"  (.ai/core.adf:13, names packages/app/locales/*.json)`, with `, advisory` or `, no weight` after the path when the rule is not in a `[load-bearing]` section (it may describe the file more than it constrains it). A rule names a file when its text holds the file's path from the repo root; a glob that starts with a plain folder name and matches the whole path (`*` stays in one folder, `**` crosses folders, `{a,b}` and `?` work as in a shell; at most 64 brace combinations and 256 characters), when it matches at most a quarter of the repository's files, and, if it only says where (`src/**`, `docs/*`), only in a `[load-bearing]` section; the end of the path (`parser.ts`, `src/parser.ts`) when exactly one file in the repository ends that way and it is the file asked about (a `lib/parser.ts` that is still to be written is not named by the `parser.ts` of `src/parser.ts`); or, in a `[load-bearing]` section only, a folder the file is in (written with a `/`) that holds at most a quarter of the repository's files. A bare word, a file name several files share (`index.ts`, `package.json`), a glob without a leading folder (`*.json`, `**/*.ts`), a URL, a piece of a longer word (`packages/<pkg>/test`, `$OUT/x.js`) and a command in backticks name nothing. A path may be followed by `:`, a dash or other punctuation, stand in quotes (straight or curly), brackets or Markdown emphasis (`**src/a.ts**`; a path in backticks is taken as written, so `__tests__/__snapshots__` keeps its underscores, and outside backticks underscores around a path that has more of them are read both ways), be either part of a Markdown link, be one of several joined by `,` or `;`, or be on the section's header line. A path with a space in it counts only in backticks or double quotes, and names only the file with exactly that path (`"my dir/a.ts"` does not name `dir/a.ts`); a rule that wraps over several lines is quoted whole, with the line it starts on, and so is a block of text that is not a list (prose wrapped at the margin, a list with a code fence in it). Names in a rule are compared as git stores them, case and all, on Windows too: a rule that says `SRC/Parser.ts` does not name `src/Parser.ts`. The file asked about is read as asked and by its name on disk, so where the disk ignores case (Windows, macOS) `--files src/parser.ts` finds the rules of `src/Parser.ts`, as it finds its ceiling and tests. Such a rule makes `binds` true and is listed in `pathRules`. A module's other load-bearing rules are printed as well, also when they share a line with it; a rule that is both is printed once (with several files, only when it names every file the module is for). Matching globs against the repository has a work limit for one answer (about a second at worst; hundreds of globs over ten thousand files reach it): when it runs out and a glob that matches the file was left unchecked, the answer starts `Unknown whether a rule binds <files>: ...` instead of `Nothing binds` (or, when something else binds, has the line `unknown whether more rules bind: ...` under `Binds`), a `nextActions` entry names the glob, and the JSON gains `pathRulesUnchecked[]`.
- `Binds` lists only modules the files' own path keywords trigger. A module that only `--keywords` (or the MCP `task`) loads binds no file: its rules are listed after `Binds` under `For task:`, in the same form, and it does not make `binds` true. A module both a file and the task trigger stays under `Binds`.
- `Headroom` is the live line count of each file a manifest METRICS source points at, against its declared ceiling, measured the way `adf evidence --auto-measure` measures it. With several files, each line names its file. Files are matched to METRICS sources through the same repo-relative resolution as the path tokens, so a repo-relative path passed from a subdirectory still finds its ceiling. METRICS paths are read relative to the directory that holds `.ai/`, so with `.ai/` below the git root (`apps/web/.ai`) a file finds the same ceiling as in a flat layout; its `file` is still shown relative to the git root (`apps/web/src/x.ts`). Ceiling and rule locations are shown relative to the git root also when `--ai-dir` is reached through a symlink or junction.
- `Contract` says whether a contract test pins the file: a test file whose name or directory contains `contract`, which imports the file (a value import) or runs its command through the CLI binary. It names the surfaces those tests assert (exit codes, parsed `--format json` output) and the version rule: `breaking = major + migration note; additive = minor`. A file no contract test pins reads `not pinned by a contract test (...)`; in a repo with no `*contract*` test files it is `unknown (...)`, never a guess.
- `Run first` is the test to run first, ranked by direct evidence: a test that imports one of the file's exported symbols by name (through any module that reaches the file, or the file's own package name), then one that imports the file directly. The reason says which symbols it calls and how often (a default export counts as `default`), and notes when that test also pins the file's contract. A test that imports the file but uses none of its exported symbols says so in its reason (`imports <file> directly but none of its exported symbols`); one that imports only its types (`import type`) says `imports only types from <file>, so it may not run its code`, ranks after the others and is not turned into a next action. Names imported with `import type` are not symbol evidence. A test is a file named `*.test.*` or `*.spec.*`, or a source file under `test/`, `tests/`, `__tests__/`, `spec/` or `specs/` (outside helper, fixture, mock and util folders, and not `_`-prefixed) that declares a test at the start of a line (`test(`, `it(`, `describe(`), outside quotes and template literals. Imports that name the compiled file resolve to the source: `./x.js` to `x.ts` or `x.tsx`, `./x.jsx` to `x.tsx`, `./x.mjs` to `x.mts`, `./x.cjs` to `x.cts`. The command uses the runner that the nearest `package.json` (from the test up to the repo root) depends on: `pnpm exec vitest run <file>` for vitest, and `npx --no <runner> <file>` (`pnpm exec <runner> <file>` with a `pnpm-lock.yaml` at the root) for jest, ava or mocha; `--no` makes npx run only what is installed. When that `package.json` is below the repo root and the root does not depend on the same runner, the command is to be run from its folder: the path in the command is relative to it, the reason starts with `run it from <folder>`, and JSON has `commandDir`. With none of them, a `*.test.*` file keeps the vitest command and a test known only by its folder gets no command: the line reads `no command; the first test is "<name>"`, and `no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown` follows the reason, in `nextActions` and `commandNote` too. When no test references or imports the file directly it says `unknown (...)` and names the nearest transitive test as such; a file the import graph cannot contain (YAML, Markdown, ...) is `unknown (not a source file the import graph covers)`.
- A `Run first` command (also in `nextActions` and on a `nearest transitive` line) is given only for a test file name that bash, PowerShell and cmd all read the same way. A path of only ASCII letters, digits and `_ + = : . / -` is printed as is. One that also has spaces, `,`, `@`, `[ ]` or `{ }` is put in double quotes (checked in bash; PowerShell 5.1 typed and in a `.ps1` file with and without a byte-order mark, through a `.ps1` and a corepack-style `.cmd` shim; and cmd typed and in a UTF-8 `.cmd` file with LF line endings, at code pages 437 and 65001). A printed command never holds a non-ASCII character, so a name with one (`é`, `Д`, `日`, ...) gets no command: a script file is read in its code page, so PowerShell 5.1 reads a BOM-less `.ps1` as cp1252 (where a byte of `Д` is a curly quote that splits the argument), and cmd at code page 65001 misreads a UTF-8 `.cmd` file with LF line endings and can run part of the line. Either way, it must not start with `-`, which vitest would read as an option. Any other name gets no command, because some shell would read it differently: PowerShell takes curly quotes (`“ ” ‘ ’`) as quotes, a `.cmd` shim started from PowerShell drops the double quotes around a word with no space (so `&`, `|`, `<`, `>` and `^` run, and a `)` closes the shim's `IF` block), and cmd expands `%VAR%` even inside double quotes. That includes any other character, such as `$`, `'`, `;`, `(`, `!`, any non-ASCII character or a line break. The line then reads `no command; the first test is "<name>"` (`no command; the test is "<name>"` on a `nearest transitive` line), with the name shown as a plain-ASCII JSON string in which every character other than ASCII letters, digits, space and `_ . / : = + , @ -` is a `\uXXXX` escape (quotes, `$`, backticks, `%`, `!`, curly quotes, every non-ASCII letter, bidi and zero-width characters, line breaks). It is JSON, not a command or a usable path (on Windows its backslashes are path separators): pasted into bash, PowerShell or cmd it runs nothing, and `JSON.parse` gives the name back. `its file name has characters some shells or the test runner read specially` follows the reason. In `nextActions` it reads `The first test is "<name>", with no command shown because ...: <reason>`, never `Run ... first`.
- `Run first` also uses two kinds of evidence that need no import graph, so it answers in any language ([#437](https://github.com/Stackbilt-dev/charter/issues/437)). The order is: a test with the file's name (`merge.ts` and `test/merge.ts`, `_client.py` and `tests/test_client.py`, `Foo.java` and `FooTest.java`, `command.go` and `command_test.go`; the nearest one when several match, and a generic name such as `index` only with its folder's name), then the tests that changed in the same commits as the file (most regular first, and tests with the same history in the order of the import ranking), then the tests that use its symbols as above, then the tests that import it without using a symbol. Among tests with the file's name, one in the file's own package comes first. Weak evidence comes after all of these: first the tests that only thin history names (fewer than 3 commits together, or under a tenth of the file's commits; commits that change more than 30 files count on neither side), then a test that has the file's name, that Charter does not know to import the file, and that is in another package (a folder with its own `package.json`, `go.mod`, `Cargo.toml`, `pom.xml`, `pyproject.toml` and the like), is in a fixture or mock folder (`fixtures/`, `__fixtures__/`, `mocks/`, `__mocks__/`), or stands beside a test that does use the file's symbols while it reaches the file through no import Charter can follow. For JS and TypeScript the reason says what Charter found (`Charter found no import of it`; an import through a path alias or from built output is not followed). For other languages Charter does not read imports, so the reason names only the package or folder. Nothing under `vendor/`, `testdata/` or `node_modules/` is a test of the project, whether its name, its folder, its history or an import would make it one; only a file that is itself under a folder of that name finds tests there, also in a mirrored tree (`src/vendor/pricing.ts` and `test/vendor/pricing.test.ts`). `weak evidence: ...` in the text and `weak: true` in JSON always go together, and only for these cases. The next action names the first test that is not weak; when every test is weak there is none. A contract test that pins the file still comes first. The reason gives every kind of evidence the test has: `has the same name as merge.ts; changed together in 12 of this file's last 40 commits; calls validateAndMerge (10)`. A test file is known by its name in its language (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`, `*Test.java`, `*Tests.java`, `*_spec.rb`, `*_test.rb`, `test_*.rb`, `*Test.php`, `*Tests.cs`, ...) or, for JS/TS, Python and Rust, by a `test/`, `tests/`, `__tests__/`, `spec/` or `specs/` folder above it that is not a helper, fixture or data folder. A test known by its name is a test in any folder (`src/helper/accepts/accepts.test.ts`, `pkg/util/strings_test.go`), except under `vendor`, `testdata` and `node_modules` as above: helper and data folders rule out only the files known by their folder. A file that is not source code (Markdown, YAML, ...) keeps `unknown`.
- A test placed by its name or its history gets a command only when Charter knows the command for its runner; otherwise the line reads `no command; the first test is "<file>" (...; Charter knows no command for this test)` and `commandNote` says so. That is about Charter, not the repository: a `build.gradle` or a `"test": "node --test"` script does name a runner, and Charter still gives no command for it. The runner is known from: a `package.json` that depends on vitest, jest, ava or mocha (JS/TS, as above); pytest in `pytest.ini`, `pyproject.toml`, `tox.ini`, `setup.cfg`, a requirements file or a `conftest.py` (`python -m pytest <file>`); the nearest `go.mod` at or above the test (`go test ./<folder>` from the module's folder: Go runs tests by package; below the root the line adds `run it from <folder>` and JSON has `commandDir`); a `Cargo.toml` with `[package]`, for an integration test at `<crate>/tests/<name>.rs` (`cargo test --test <name>`, from the crate's folder; a workspace root without `[package]` has no tests of its own and gets no command); a `pom.xml` at the root (`mvn test -Dtest=<Class>`), or a module of a root `pom.xml` that lists modules (`-pl <module>`); a `Gemfile` (`bundle exec rspec <file>` when it or `.rspec` names rspec, `bin/rails test <file>` in a Rails app, else `bundle exec ruby -Itest <file>` for a test under `test/`). Gradle, node:test, tap and other runners get no command, and neither does any case where the command is not certain: the answer then names only the file. Charter never runs any of them.
- `Also changes` lists up to 3 files that changed in the same commits as the file: `Also changes: docs/api.md (changed together in 28 of this file's last 40 commits)`. It reads the file's last 200 non-merge commits with one `git log` (`--no-renames --full-diff`, the file name passed as a literal path). History starts again after a rename: commits made under the file's old name are not read, so a file renamed three commits ago has three commits. A companion is listed only when it changed with the file in at least 5 of those commits and in at least 0.7 of them when recent commits weigh more (the weight halves every 30 commits of the file); commits that change more than 30 files are no evidence, and deleted files are never listed. It says what the history shows, not that the other file must change now. When no file reaches that mark there is no line. A file that no commit touches yet says `unknown (new file: no commit touches it yet)`, a path with no file and no commit says `unknown (no such file, and no commit touches this path)`, and a shallow clone with fewer than 30 commits of the file says `unknown (shallow clone: 2 commits of this file are here, and older ones may be cut off (git fetch --unshallow fetches them))`; outside git and before the first commit `Fresh` already says why. Reading history never fetches and never starts another program: a clone made without its trees (`--filter=tree:0`) says `unknown (partial clone: the history is not all in this clone, and Charter does not fetch it)` (Charter does not start git there, and sets `GIT_NO_LAZY_FETCH=1`, which git 2.45 and later obey; a blobless clone has all this answer reads). The `git log` is run with `log.follow`, `log.showSignature` (which would run `gpg.program` once per commit), `diff.ignoreSubmodules`, `core.fsmonitor`, the pager, external diff and textconv switched off, so a user's git config changes neither the answer nor what runs; replace refs and grafts stay on, so the counts are those `git log` shows you. A file inside a submodule or a nested clone says `unknown (<folder> is a repository of its own ...)`: ask from inside it. If git fails for another reason, the line gives git's own first error line (`unknown (git log failed: fatal: ...)`, at most 160 characters, with every character outside printable ASCII and every `` ` `` and `$` as a `\uXXXX` escape). All the files of one answer share one 5 s budget for their `git log` calls (`adf evidence` included); a file that is not reached says so. The counts are every non-merge commit in the window, so `git log --no-merges --no-renames --full-diff --name-only -n 200 --format=%h -- <file>` (JSON `history[].reproduce`) shows them. With several files, each line names its file.
- **How often these lines are right.** They were replayed on past commits of nine public repositories that had no part in choosing the order or the thresholds: got, zustand and immer (TypeScript), jinja (Python), chi and viper (Go), reqwest (Rust), retrofit (Java) and sinatra (Ruby). The replay was run four times. The first run was made once, with the pass marks written down first, on the code before its review. The review then asked for changes (weak evidence listed last, named tests in helper folders, tests of other packages), and the replay was repeated once on the changed code, with the same script, settings and commits. A second review asked for more (no tests from `vendor/` and `testdata/`, a same-name test with no known import of the file listed after a test that uses it), and the replay was repeated once more in the same way. A third review asked for two corrections (tests in a mirrored `vendor/` tree, what is said about imports), and a fourth run gave the same numbers as the third. The numbers here are from those two runs, so they are a repeat on projects already seen and not a fresh test; nothing was tuned on any run. The second run gave the same numbers, but for one first test that moved from its name to its history, which no number here shows. Where the first run differed, its number follows in brackets. Each question was asked as of the parent of a commit that changed 1 to 30 files (the last 400 such commits per repository). The first `Also changes` line named a file that the commit did change in 0.77 of the cases where a line was shown (mean over the repositories, 0.61 to 0.98; 1,053 answers), and a line was shown for 13% of the files. For the first test, the parent commit was checked out and the whole shipped answer taken, on up to 100 commits per repository that changed a source file and a test that already existed (860 cases [861: which files count as tests changed]): its first test was one of the tests the commit changed in 0.49 of them (mean over the repositories, 0.33 to 0.73; one of the first three in 0.68 [0.67]), against 0.28 for a test with the file's name alone. In the three TypeScript repositories it was 0.49, against 0.22 for the import ranking alone, which was the whole answer before. A first test placed by its name was right in 0.63 of its cases, one placed by history in 0.39 [0.40], and one marked `weak evidence` in 0.33 (28 of 86 [21 of 63]). The `Also changes` numbers were the same in all four runs. Read these with two cautions. "Right" means "the commit changed that test", which is not the same as "the best test to run first", and it favours evidence taken from commits over evidence taken from imports. And a commit that changes one file counts against every `Also changes` line shown for it. Earlier figures from eight other repositories (ky, hono, fastify, httpx, cobra, clap, commons-lang, jekyll) are not given, because the order of the evidence, the one-commit minimum and the tie-break were chosen on them. History knows nothing about a file's first commits, and a repository whose commits each change many unrelated files gives weaker evidence.
- **No setup.** In a repository with no `.ai/` folder, `adf context --files <path>` (without `--bundle`, `--keywords`-only or an explicit `--ai-dir`) exits 0 and answers from what the repository itself shows: `Contract`, `Run first`, `Also changes` and `Fresh`, under one line that says no rules are written yet (`No rules are written for this repository yet (no .ai/manifest.adf; `charter adf init` adds them). From its git history and tests:`). The first line says what is true of the place: outside a git repository it says that there is no history to answer from; when git is not installed, or cannot read the repository (an owner git does not trust, a config it cannot parse), it says `git could not read this folder (<reason>)` and not that there is no repository; when another folder of the repository holds a `manifest.adf` (such as `rules/manifest.adf`) it says that those rules are not read and to pass `--ai-dir <folder>`, and JSON has `rulesWritten: "unknown"` and `rulesElsewhere[]`; a path with no file reads `Run first: unknown (no file at this path, and no commit touches it)`. `--keywords` given with `--files` is not dropped silently: a second line says `--keywords was not used: keywords load rule modules, and there are none.`, and JSON `keywords` holds them. Before 3.1 this exited 2 with `manifest.adf not found`; every other form of `adf context` still does, and so do an `.ai/` folder that has no `manifest.adf` (that setup is broken, and the error names `charter adf init`) and a run from a subfolder of a repository whose root has `.ai/manifest.adf` (pass `--ai-dir`). JSON has the same keys with `keywords`, `resolvedModules`, `triggerMatches`, `rules` and `ceilings` empty, `binds: false` and `rulesWritten: false`. This run writes nothing into the repository: no `.charter/telemetry/`, as with `--no-telemetry`, and nothing under `.git` (`git status` is told not to rewrite `.git/index`; see the git calls below). `charter serve` still needs `.ai/` to start.
- `Fresh` is read live from git on every call: short HEAD SHA, branch, and `tree clean` or `N dirty files` (Charter's own generated files excluded; `incl. this file` when the file itself is dirty). Outside a git work tree it is `unknown (not a git work tree)`.
- With several files, `Contract` and `Run first` give one entry per file, prefixed with the file.
- When the files' own path keywords resolve no on-demand module, no rule names the files, no ceiling tracks them and no contract test pins them, the output (without `--bundle`) starts with one line: `Nothing binds <files>: no on-demand module or ceiling applies. Default modules only.` It is about rules, ceilings and contract pins only. When direct evidence names a first test, a `Run first:` line and its reason follow, in the same form as above (a file whose only test imports its types adds none); then any `[warn]` lines about text that is not read. When `--keywords` loads an on-demand module of its own, the first line is instead `Nothing binds <file> itself (no module its path triggers, no ceiling, no contract pin). The task loads:` (`<files> themselves (no module their paths trigger, ...)` for several), the `For task:` lines follow, and then (without `--bundle`) the `Keywords:` and `Resolved modules:` detail. Since nothing binds the files, there are no `Headroom`, `Contract` or `Fresh` lines; the JSON still carries `contract`, `tests` and `fresh`.
- Everything is local: one `git rev-parse` (memoized), one `git ls-files`, one `git status`, one `git log` per file (about 0.1 s each here; it stops after 5 s and says `unknown`), and a regex scan of the repo's import graph (built once per call, skipped when no file is source code). No network. Each of these git calls, with or without `.ai/`, is started with `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `safe.bareRepository=explicit` and `GIT_OPTIONAL_LOCKS=0`: a program that the repository's git config names as fsmonitor does not run, no hook runs, `git status` does not rewrite `.git/index`, and a bare repository that sits in the work tree as plain files (which a clone does bring along) is not taken for the repository, so its config is never read. One program can still run: a clean filter (git-lfs is one) that your own git config or the repository's own `.git/config` defines, when `git status` has to compare a changed tracked file, as it does for your own `git status`. A clone does not bring a `.git/config`, but a repository that was copied or unpacked from an archive has the one it was given. This is new in a repository without `.ai/`: before 3.1 Charter stopped there with exit 2 and started no git command. Every path in the answer is printed with `/`, on Windows too. The time depends on the platform and on how many source files the scan reads: on Linux this repo answers in well under a second; on Windows it takes 1.5 to 2.5 seconds on this repo and on a repository of 850 source files, most of it in starting `git` and in the link checks made for each file read, and the first run after a clone or a restart takes longer while the system reads the files for the first time.
- Locations are relative to the repo root, so a file that exists gives the same answer whether it is named from the repo root, from a subdirectory (cwd-relative or repo-relative, with `--ai-dir ../.ai`), by an absolute path, or over MCP. A new file named from a subdirectory with two possible readings (see above) is routed on both, so it can resolve more modules there than from the repo root.
- With `--bundle`, the block goes to stderr so stdout stays a pure ADF document.

With `--format json` and `--files`, these additive keys follow the existing ones, in this order (list and `--bundle` output):

- `ceilings[]` (`file`, `metric`, `value`, `ceiling`, `headroom`, `status`, `module`)
- `rules[]` (`module`, `section`, `rule`, `file`, `line`): the load-bearing rules of every resolved on-demand module, including those in `taskModules`; a rule on a section's header line comes before the section's items
- `unreadable[]` (`module`, `file`, `reason`)
- `binds`: `false` when nothing binds the files (no on-demand module their own path keywords trigger, no rule that names them, no ceiling, no contract pin); a module in `taskModules` never makes it `true`
- `contract`: `pinned` (`true`, `false` or `"unknown"`; `true` when any file is pinned, `false` only when every file is known not to be), `by[]` (contract test files), `surfaces[]`, `guidance`, and `files[]` with the same fields per file plus `evidence[]` (`test`, `kind`: `import` or `cli`, `detail`)
- `tests[]`: ranked first tests, each with, in this order, `file`, `rank`, `tier` (`seed`, `name`, `history`, `symbol`, `import`, or `transitive` when a file has no direct evidence), `reason`, `depth`, `command` (`null` for a name that gets no command, as above), `refs` (how often the test uses each of the file's symbols: on every test that uses them, whichever tier placed it), `commandNote` (only when `command` is `null`: `Not shown as a command: the file name has characters some shells or the test runner read specially.`, or `Not shown as a command: no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown.`, or `Not shown as a command: Charter knows no command for this test.`), `typeOnly: true` (import tier only, when the test imports nothing but types from the file), `weak: true` (history tier when thin history is its only evidence; name tier when Charter does not know the test to import the file, and it is in another package or a fixture folder, or another test uses the file's symbols; such a test is never the next action), `commandDir` (only when `command` is to be run from a folder below the repo root: that folder), and `for[]` (the requested files it is evidence for)
- `testsUnknown`: why a file has no direct first-test answer (`<file>: <why>` per file when several), or `null`
- `fresh`: `available`, `reason` (only when `available` is `false` although there may be a repository: `git is not installed, or not on PATH`, or git's own first error line; the `Fresh` line then reads `unknown (<reason>)` and not `unknown (not a git work tree)`), `head` (full SHA), `branch`, `dirty`, `dirtyCount`, `dirtyFiles[]` (at most 20), `dirtyRequested[]` (the requested files that are dirty), `checkedLive: true`
- `nextActions[]`: what to do next, in order: stay within a ceiling or extract first, follow the binding rules, follow the rules of each `taskModules` module (worded `Follow the N load-bearing rules in <module> (<file>), loaded for the task (they do not bind these files)`), fix each unreadable module (`Fix <module> so its rules can be read: <reason>`, with ` (loaded for the task; it does not bind these files)` before the colon for a `taskModules` module), treat a pinned surface as a contract change, run the first test
- `taskModules[]`: the resolved on-demand modules that only `--keywords` (or the MCP `task`) loaded, which no file's own path keywords trigger (the text answer's `For task:` modules); empty when there are none. Filter `rules[]` by `module` to tell their rules from the binding ones
- `pathRules[]` (`module`, `section`, `weight`, `rule`, `file`, `line`, `names`, `kind`, `for[]`): the rules that name one of the files, in any module the manifest lists. `names` is the path, folder or glob in the rule's text, `kind` is `file`, `name`, `glob` or `folder`, `weight` is the section's weight or `null`, and `for[]` holds the requested files it names. Most exact first; empty when there are none
- `pathRulesUnchecked[]`: present only when Charter reached its work limit for glob matching: the globs in rules that match one of the files but were not checked to the end, as written. Whether they bind is unknown
- `history[]`: per requested file, in the order given: `file`, `status` (`ok` or `unknown`), `reason` (why it is unknown, else `null`), `commits` (non-merge commits that touch the file, at most 200), `counted` (those that change at most 30 files), `alsoChanges[]` (`file`, `together`, `of`, `confidence`: the weighted share, 0 to 1; empty when no companion is strong enough) and `reproduce` (the `git log` command that shows the commits, or `null`)
- `rulesWritten`: `false` when there is no `.ai/manifest.adf` (see **No setup** above), `"unknown"` when there is none but another folder of the repository holds a `manifest.adf` (`rulesElsewhere[]` then lists up to 3 such folders), else `true`

Without `--files` none of them appear. With or without `--files`, `unreadText[]` comes last when Charter does not read some text as meant (see [`charter adf bundle`](#charter-adf-bundle)). Existing keys, their order and exit codes are unchanged.

### charter adf suggest

Diagnostics over `.charter/telemetry/events.ndjson`: dead modules, recurring unmatched keywords, and modules that load while a downstream command still fails. Report-only — no module attribution is guessed and nothing is applied automatically.

Recurring unmatched keywords and `--emit-ops` candidates need the words that matched no trigger, which are recorded only when `.charter/config.json` sets `"telemetry": { "keepUnmatchedKeywords": true }` (see [charter telemetry](#charter-telemetry)). Without it, the report says how many were left out (`unmatchedKeywordsOmitted` in JSON), counting a word once for each task it was in.

A use of a word counts as unmatched if no trigger matched it when it was recorded and no on-demand trigger in `manifest.adf` would match it now. So a word that a trigger added since covers is not reported (a trigger that is not one plain word covers only tasks recorded after it was added), and removing a trigger does not turn its earlier matches into unmatched words. Likewise, a word is proposed only for a module with a current trigger that matches another word of the same tasks. If the manifest is missing or cannot be parsed, a warning on stderr says so, the triggers that matched something in the log are used instead, and no ops are proposed. There is also a warning if the manifest has no on-demand triggers but the log was recorded with some, because a damaged `ON_DEMAND` section reads as empty.

```bash
npx charter adf suggest
npx charter adf suggest --min-occurrences 5
npx charter adf suggest --emit-ops /tmp/ops.json
```

- `--min-occurrences <n>` — threshold before a signal is reported (default: `3`)
- `--window-minutes <n>` — time-window fallback for joining a resolution to a later command outcome when no `sessionId` is set (default: `60`)
- `--emit-ops <file>` — write non-ambiguous candidates as `REPLACE_BULLET` ops for review, then apply with `charter adf patch --ops-file <file>`
- `--ai-dir <dir>` — custom `.ai/` directory (default: `.ai`)

Also reports co-occurrence trigger candidates — a weaker, non-failure-backed heuristic where a keyword often appears alongside one that already triggers a module.

### charter adf vendor

Show or record each vendor file's mode: a thin `pointer` to `.ai/`, `compiled` output of `charter adf compile`, or `unmanaged` (hand-authored, left alone). The record is a `VENDORS` list in `<ai-dir>/manifest.adf`. Vendor files are read from the repository root.

```bash
npx charter adf vendor status                       # recorded or inferred mode of each vendor file
npx charter adf vendor status --all --format json   # include absent names
npx charter adf vendor set CLAUDE.md compiled       # record one file's mode
npx charter adf vendor set CLAUDE.md pointer --dry-run
npx charter adf vendor init                         # record inferred modes for unrecorded files
npx charter adf vendor restore CLAUDE.md            # rewrite one pointer from its template
npx charter adf vendor rename-legacy --dry-run      # plan renaming a pre-#297 agents.md to AGENTS.md
```

```
🏷 VENDORS:
  - CLAUDE.md: pointer
  - AGENTS.md: compiled
```

- `status`: read-only. A file with a valid entry shows its recorded mode, plus `(recorded; file looks compiled)` when the markers on disk disagree. A file without one shows the mode inferred from its markers, the way `adf tidy` classifies it: the compile banner means `compiled`, a pointer marker means `pointer`, and anything else is `unmanaged`. Malformed, duplicate (the last entry wins), unknown-file and not-allowed entries are reported and ignored. A missing manifest exits 0 with a warning.
- `set <file> <mode>`: records or replaces one entry, editing only that line. Only `CLAUDE.md`, `AGENTS.md`, `.cursorrules` and `GEMINI.md` may be `compiled`. `agents.md`, `.github/copilot-instructions.md` and legacy root `copilot-instructions.md` have no compile target, so `compiled` is refused with exit 1. An unknown file or mode, or a missing manifest, exits 2. The file does not have to exist yet.
- `init`: records the inferred mode of every vendor file on disk that has no entry. It never changes an existing entry, and a second run writes nothing.
- `restore <file>`: rewrites one file as its thin pointer template (`CLAUDE.md` gets the hybrid template with the module index filled in, as bootstrap writes it). It runs only when the file's mode is `pointer` (recorded or inferred), or the file is absent with no entry, and it refuses (exit 1, file untouched) whenever content would be lost: `mode-not-pointer` (record the intent first with `vendor set <file> pointer`), `hand-authored` (run `adf migrate --source <file>`), `pointer-bloated` (run `adf tidy --source <file>`), and `compiled-differs` (a compiled file that differs from what `.ai/` compiles to now, checked in memory; keep it with `vendor set <file> compiled`). A compiled file's retained block, and retained sections outside one, are not a difference: they are carried into the pointer as plain sections and listed in `keptSections`. An all-caps one outside the block (`## DEPLOY PROTOCOL`) reads as compiler output, so it is a difference: the refusal names it and lists it in `retainedSkipped`. The `retained-divergent` refusal is retired. A block holding anything a pointer cannot keep as a retained section is refused as `would-drop`, naming it, and the file is left as it is. That covers a non-retained heading such as `## My Notes`, and text before the first heading (`adf tidy` would move it out of the pointer). The first remedy is `vendor set <file> compiled`, which keeps the file compiled. Otherwise, move that content under `## Environment` or into a `.ai/` module first. For a pointer, every non-blank line must survive: a line that is not from a Charter pointer template (current or earlier) or the generated module index, and that the new pointer would not carry, is refused as `hand-authored` with the first few lines named. Retained sections of a pointer are carried over verbatim and listed. It is the fix for a recorded pointer that now holds compiled output. A file with no entry gets `pointer` recorded before the file is written; if that cannot be recorded, nothing is written (`record-write`), and if the file write fails, the manifest is put back byte for byte (`write-failed`, with `writeError`). A result identical to the file on disk is `unchanged` and writes nothing. `--dry-run` reports `planned`. An unknown file name exits 2. JSON output: `file`, `status` (`restored`, `planned`, `unchanged`, `refused`), `refusal`, `keptSections`, `retainedSkipped`, `remedy`, `writeError`; text lines go to stderr under `--format json`.

One physical file has one entry. When two vendor names are the same file (`AGENTS.md` and `agents.md` on a case-insensitive filesystem, or a hard link), every writer records it under the spelling already recorded, or `AGENTS.md` when neither is. `status` shows it once. `set` names the spelling it used.
- `rename-legacy`: renames a lowercase `agents.md` (written by bootstrap before #297) to `AGENTS.md`, and moves its `VENDORS` key with it. The record moves first, through the same text-level writer and re-parse guard as `set`: `agents.md: <mode>` becomes `AGENTS.md: <mode>`, or, when `AGENTS.md` is already recorded with the same mode, the `agents.md` line is removed. The rename is two steps through `agents.md.charter-rename`, because a one-step case-only rename is a no-op or an error on a case-insensitive filesystem.
  - **Index effect.** When git tracks `agents.md`, both steps are `git mv`, so the rename is **staged** (`git diff --cached` shows `R agents.md -> AGENTS.md`) and no other path is. `manifest.adf` is left unstaged, and the output names the command: `git add .ai/manifest.adf && git commit`, with `AGENTS.md` added to the `git add` when its title line was rewritten. A plain `git commit` also records anything you had already staged, and the output says so. An untracked `agents.md`, or a directory outside git, is renamed on disk only (`method: fs`). When the file is already `AGENTS.md`, only the key moves (`record-only`).
  - **Content effect.** The only content edit is a first line that is exactly `# agents.md` (the old template title), rewritten to `# AGENTS.md` and left unstaged with the manifest. Mentions of `agents.md` in `.ai/*.adf` and root `*.md` files are listed, never edited.
  - **Refusals** (exit 1, nothing changed): `both-distinct` (git tracks both spellings, or the disk has two different files: Charter never merges or deletes them), `dirty` (`agents.md` has staged or unstaged changes, so commit or stash first), `tmp-exists`, `record-conflict` (both keys recorded with different modes, or more than one `agents.md` line), `index-unreadable` (inside a git work tree but `git ls-files` failed: it never falls back to a plain rename of a file git may track), `not-repo-root` (run below the repository root, or outside git with an `--ai-dir` above the current directory: run it from the root, so a nested `docs/agents.md` is never renamed), `record-write` (the record cannot be read or edited safely). If either rename step fails, the completed step is undone and the record put back (`rename-failed`).
  - Nothing renames `agents.md` automatically: bootstrap, tidy, compile and the pre-commit hook never call this. `--format json` prints one result: `status`, `method`, `from`, `to`, `staged`, `record`, `titleUpdated`, `references`, `refusal`, `remedy`, `error`.
- `set AGENTS.md compiled` on a file recorded as `agents.md` exits 1 and names `rename-legacy` first. `pointer` and `unmanaged` still write through the recorded `agents.md` spelling.
- `--dry-run`: with `set`, `init`, `restore` or `rename-legacy`, report the change without writing
- `--all`: with `status`, also list vendor names that are absent and unrecorded
- `--ai-dir <dir>`: custom `.ai/` directory (default: `.ai`)

`bootstrap` and `adf init --emit-pointers` create Copilot pointers at `.github/copilot-instructions.md` (creating `.github` when needed), with links relative to that file. Existing root `copilot-instructions.md` files and their vendor records remain supported and are never moved or deleted automatically. Existing hand-authored or recorded-unmanaged canonical files are preserved under bootstrap, including `--force`; use the explicit migration command to move their rules into ADF. `adf init --emit-pointers` skips any existing pointer file.

`adf compile --target all` covers the four compilable targets (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `GEMINI.md`). Copilot is pointer-only, so a fresh scaffold has five vendors but four compile targets; `adf vendor status`, `doctor`, `adf tidy` and `adf migrate` include it. No Copilot compile target is added. Re-run `charter hook install --pre-commit` to refresh an existing generated hook's staged-vendor list.

`bootstrap` and `adf init --emit-pointers` record `pointer` for each pointer file they write. `adf migrate` records `pointer` for each source it replaces with a pointer, and `adf compile --write` records `compiled` for each target it writes (with `--mode compiled`, replacing the entry). The other writers only add missing entries. If a file is already recorded with another mode, the entry is kept and a warning names `adf vendor set` as the way to change it. Nothing is recorded under `--dry-run`, and a failed record write is only a warning, except under `adf compile --write --mode compiled`, where the target is refused (`refused-record`) and its file is not written. Every manifest edit is text-level and keeps line endings and every other byte, and the block it writes is already in `adf fmt` canonical form. It is re-parsed before writing, and if the result would change anything else, nothing is written.

`adf compile` (`--check` and `--write`), `adf tidy`, `doctor`, `score`, `bootstrap` and `adf migrate` act on the record; see their sections. The pre-commit hook passes each staged vendor file to `adf tidy --source`, so it acts on the record too. Its compile-banner check only saves the CLI call on commits that stage compiled output alone. `score` skips the section when it checks manifest path references.

### charter blast

Compute the blast radius of a change: which files transitively depend on the given seed files?

```bash
npx charter blast src/kernel/dispatch.ts                    # default depth 3
npx charter blast src/a.ts src/b.ts --depth 4               # multi-seed, custom depth
npx charter blast src/foo.ts --format json                  # structured output
npx charter blast src/foo.ts --root ./packages/server       # scan a subdirectory
```

- `<file>` — one or more seed file paths (required, positional)
- `--depth <n>` — max BFS depth through the reverse dependency graph (default: `3`)
- `--root <dir>` — project root to scan (default: `.`)
- `--format json` — emit structured JSON instead of the text summary

**How it works:** Walks the source tree under `--root`, extracts imports from every TS/JS file (ES modules, CommonJS, dynamic `import()`, re-exports; comments stripped), builds forward and reverse adjacency maps, and BFS-traverses the reverse graph from each seed up to `--depth`. Auto-detects tsconfig path aliases (including `extends` chains) so monorepo `@scope/package` imports resolve correctly.

**Output includes:**
- `affected` — relative paths of files that transitively import the seeds (excludes seeds themselves)
- `hotFiles` — top 20 most-imported files in the graph (architectural hubs)
- `summary.totalAffected`, `summary.seedCount`, `summary.depthHistogram`

**Governance signal:** blast radius ≥20 files triggers a `CROSS_CUTTING` warning in text mode. Use this as a gate to escalate wide-reaching changes to architectural review.

**Semantics:** zero runtime dependencies, no LLM calls, no TypeScript compiler API. Regex-based import extraction — trades some precision for universality across JavaScript/TypeScript/ESM/CommonJS projects.

### charter serve

Expose ADF project context as an MCP server over stdio, for use with Claude Code, Codex, and Cursor.

```bash
npx charter serve                             # stdio MCP server (default)
npx charter serve --ai-dir /abs/path/.ai      # explicit ADF directory
npx charter serve --name "my-project"         # override the server name shown in MCP clients
```

- `--ai-dir <dir>` — path to the `.ai/` ADF directory (default: `.ai`). **Always resolved to an absolute path at startup**, relative to the working directory the server was spawned in. When wiring in `.mcp.json`, use the repo-relative `.ai` — `.mcp.json` is a committed, shared file, so an absolute path breaks it for every other clone and for CI.
- `--name <name>` — override the MCP server name (default: inferred from `core.adf` `PROJECT` section or directory name).

#### Wiring in `.mcp.json`

```json
{
  "mcpServers": {
    "charter": {
      "command": "npm",
      "args": ["exec", "--no", "--package=@stackbilt/cli", "--", "charter", "serve", "--ai-dir", ".ai"]
    }
  }
}
```

This npm example resolves the project's installed `@stackbilt/cli`; `--no` refuses an implicit install when it is missing. Install project dependencies before starting the MCP client. Bootstrap uses `pnpm` with `args: ["exec", "charter", "serve", "--ai-dir", ".ai"]` for pnpm projects and `yarn` with `args: ["run", "charter", "serve", "--ai-dir", ".ai"]` for Yarn projects. Existing entries, including older `npx` entries and custom AI directories, stay unchanged without `--force`; a forced replacement is backed up first.

Use the repo-relative `.ai` — this is what `charter bootstrap` generates. `.mcp.json` is committed and shared, so an absolute path here leaks your local directory layout and breaks the server for every other clone and for CI.

`.ai` resolves against the working directory the MCP client spawns the server in, which is normally the project root. If your client spawns it somewhere else, set the client's `cwd`, or pass an absolute `--ai-dir` and keep the whole file out of version control — add `.mcp.json` to `.gitignore` (and `git rm --cached .mcp.json` if it is already tracked). An absolute path is only a problem in a file other people clone. A wrong working directory fails loudly rather than silently: `charter serve` emits a startup error naming the path it resolved (see [Startup errors](#startup-errors)).

`charter bootstrap` warns about an absolute `--ai-dir` only when git actually tracks `.mcp.json`, so a deliberately machine-local config stays quiet.

#### Startup errors

If startup validation fails (missing `.ai/` directory or `manifest.adf`), `charter serve` emits a structured JSON-RPC error to stdout before exiting so MCP clients can surface a human-readable message:

| Condition | Error message | Fix |
|-----------|--------------|-----|
| `.ai/` directory missing | `No .ai/ directory found.` | `charter init` |
| `manifest.adf` missing | `.ai/manifest.adf not found.` | `charter adf init` |

#### Registered MCP tools

| Tool | Description |
|------|-------------|
| `charter_brief` | **Call first.** Pre-digested repo brief — routes, hotspots, governance. |
| `charter_context` | Session continuity snapshot reader/refresher (`.ai/context.snapshot.json`). Use `refresh=true` to run `context-refresh` before reading. |
| `getProjectContext` | ADF bundle resolved for a given task or trigger keywords. With `files: string[]`, it also returns the `adf context --files` preflight answer: the bundle, the preflight text, then `{ rules, ceilings, unreadable, binds, contract, tests, testsUnknown, fresh, nextActions, taskModules, pathRules, history, rulesWritten }` JSON, with `pathRulesUnchecked` when the glob work limit was reached (the same values as `adf context --files --format json`; a module only the `task` loads is in `taskModules` and under `For task:`, and does not make `binds` true). When nothing binds the files and no `task` is given, it returns only the short answer (the `Nothing binds` line, and `Run first:` when a test is known) and that JSON, without the bundle; with a `task`, the task's bundle comes first as usual. When Charter does not read some text of the loaded modules as meant, a warning follows: at the end of the preflight text and in the JSON (`unreadText`), or without `files` as an item of its own. |
| `getProjectState` | Constraint validation results across all loaded modules, and a warning when text that is not read as meant could hide a limit. |
| `getArchitecturalDecisions` | Load-bearing constraints from `core.adf`, and a warning when it or the manifest has text that is not read as meant. |
| `getRecentChanges` | Recent git commits classified by type. |
| `charter_blast` | Blast radius for one or more source files. |
| `charter_surface` | API surface — HTTP routes and D1/SQLite schema tables, each with its source file and `scope` (`implemented`, `generated`, `fixture`, `example`, `template`). |
| `updateEvidence` | **Write-back.** Measures metric source files, patches ADF with current values, returns before/after diff + live constraint status. |

##### `updateEvidence` — keeping ADF metrics accurate

Call after code changes that affect tracked metrics (e.g. after adding files to a module that has a `LOC` ceiling):

```json
// MCP call — no args needed for a full refresh
{ "tool": "updateEvidence" }

// Preview first without writing
{ "tool": "updateEvidence", "dryRun": true }

// Update specific metrics only
{ "tool": "updateEvidence", "metrics": ["total_loc", "test_count"] }
```

Returns:

```json
{
  "measured": [{ "metricKey": "total_loc", "sourcePath": "src/core.ts", "measured": 312 }],
  "changes": [{ "file": "core.adf", "metricKey": "total_loc", "section": "METRICS", "before": 280, "after": 312 }],
  "skipped": [],
  "written": ["core.adf"],
  "constraints": { "allPassing": true, "failCount": 0, "warnCount": 1, "items": [...] },
  "hint": "Run `charter adf sync --write` to update .adf.lock"
}
```

`updateEvidence` does **not** update `.adf.lock`. Run `charter adf sync --write` separately if you need lock hygiene (this preserves the drift-detection signal for CI).

### charter context

Pre-digested repo brief for AI agents. Composes routes (surface), hotspots (blast), sensitivity tags, and governance posture into a single bounded markdown document.

**The fastest way to orient an AI agent in a Charter-governed repo.** Reading the brief replaces 15-30 cold-boot discovery tool calls.

#### Usage

```bash
npx charter context                   # print brief + write .charter/context.md
npx charter context --stdout-only     # print only, no file write
npx charter context --verbose         # no token ceiling (for human reading)
npx charter context --write           # write .charter/context.md only (for hooks)
```

#### Brief sections

| Section | Source | Always present |
| ------- | ------ | -------------- |
| Identity | `.charter/config.json`, `manifest.adf` (`PRESET`/`STACK`), and `package.json` | Yes |
| Surface | `charter surface` (implemented routes + D1 tables, each with its source) | Yes |
| Hotspots | the `charter blast` import graph (top hot files by importer count) | Yes |
| Sensitivity | `.charter/config.json` tags + ADF `SENSITIVITY` sections (manifest + referenced modules) | Yes |
| Governance | `.ai/manifest.adf` module routing | Yes |

**Identity.** `Stack` and `Preset` come from `.charter/config.json`, then the manifest's `STACK`/`PRESET`. When neither sets them, the brief says they are guessed: `Stack: <preset> (detected)`, or `Stack: cli (detected: bin in <package.json>)` when a package declares `bin` and there is no frontend, backend or worker signal, and `Preset: none configured (setup would suggest <preset>)`. `vite` next to `vitest` with no `index.html` or `vite.config.*` is not a frontend signal (vitest runs on vite).

**Surface.** Routes and D1 tables whose `scope` is `implemented` (see `charter surface` below) are listed, each with its source (`| Method | Path | Framework | Source |`, where Source is `<file>:<line>`; tables as `` `name` (<file>:<line>): columns ``). The other scopes are heuristics for "likely not served": a registration inside a string literal (code a scaffold or generator emits), or a file in a fixtures, examples or templates directory at the repo root or a package root. Those are not listed; one line counts them by scope, names up to three of their files, and points to `charter surface`, which lists every route:

```markdown
## Surface
0 implemented routes across 0 frameworks · 0 D1 tables
Excluded as likely not served (`charter surface` lists them): 17 generated routes in packages/scaffold-core/src/codegen/files.ts, packages/scaffold-core/src/codegen/routes.ts, packages/scaffold-core/src/materializer/project.ts

_No implemented routes or D1 tables detected._
```

**Hotspots.** Hot files are ranked over the whole import graph under the repo root (tsconfig path aliases resolved), so every repo with JS/TS source gets them, a monorepo without a root `src/` included. `Hotspots: analysis unavailable (<reason>)` appears only when there is no JS/TS source to scan or the scan fails, and says why in one line (the repo root written as `.`, other absolute paths shortened to `<path>` on a best-effort basis; part of a path after a character such as a space, quote, bracket, comma or semicolon can still show).

#### Token budget

The brief is capped at **2000 tokens** (~8000 characters). When content exceeds the budget, sections are truncated in this order: hotspots tail → D1 tables → routes → governance ON_DEMAND entries. A `## Truncated` section is appended listing what was reduced.

Use `--verbose` to remove the ceiling for interactive sessions.

#### MCP tool

`charter serve` registers `charter_brief`. Agents should call this first:

> "CALL THIS FIRST when entering a Charter-governed repo. Returns routes, hotspots, sensitivity tags, and governance in a single pre-digested brief — replaces 15-30 discovery tool calls."

#### Post-commit hook (keep brief fresh)

```bash
echo 'charter context --write' >> .git/hooks/post-commit
chmod +x .git/hooks/post-commit
```

Or use `charter bootstrap` — it adds this as a suggested next step.

#### Coverage check

`node scripts/eval-brief-coverage.mjs` (run in CI) checks the brief on this repo. A heading alone never passes: the route question needs an implemented-route count equal to the number of `implemented` routes in `charter surface --format json`, a source for every listed route, every listed route to be `implemented` there, and the excluded line whenever the surface has generated, fixture, example or template routes. Because those compare the brief with the same classifier, a ground-truth check also requires that no implemented route (in the surface JSON or the brief) comes from `packages/scaffold-core/`, which only emits route code. The hotspot question needs at least one hot file with an importer count, and `analysis unavailable` fails it.

### charter context-refresh

Generates a live session snapshot and writes it to `.ai/context.adf` plus `.ai/context.snapshot.json`.

Supports `git`, `github`, and `repo-intel` sources with fail-closed behavior for missing GitHub credentials and graceful skip when the `gh` CLI is unavailable.

```bash
npx charter context-refresh
npx charter context-refresh --sources git
npx charter context-refresh --sources git,github
npx charter context-refresh --sources repo-intel
npx charter context-refresh --output CONTEXT.md
npx charter context-refresh --ai-dir .ai
npx charter context-refresh --once --ttl-minutes 30
npx charter context-refresh --format json
```

#### Flags

- `--sources <csv>` — context sources to include. Supported: `git`, `github`, `repo-intel`.
- `--output <path>` — optionally mirror a markdown snapshot to a file (for session briefs/docs).
- `--ai-dir <dir>` — target ADF directory (default: `.ai`), output file is `<dir>/context.adf`.
- `--once` — skip refresh when an existing snapshot is newer than TTL.
- `--ttl-minutes <n>` — TTL window used by `--once` (default from config or `30`).
- `--force` — bypass TTL skip and refresh immediately.

#### Output

- Always writes:
  - `.ai/context.adf` (or `<ai-dir>/context.adf`)
  - `.ai/context.snapshot.json` (or `<ai-dir>/context.snapshot.json`)
- Context payload includes:
  - `STATE` metadata (`GENERATED_AT`, source set)
  - `OPEN_WORK` (branch + working tree status)
  - `RECENT_ACTIVITY` (recent commits / issue updates)
  - `PENDING_DECISIONS` (derived issue prompts)
- In `--format json`, prints a machine-readable summary including `status`, `reason`, `generatedAt`, `expiresAt`, `files`, `warnings`, and `errors`.

#### Config file

Optional config path: `.charter/context-sources.json`

- `defaults.sources` — default sources when `--sources` is omitted
- `defaults.ttlMinutes` — default TTL for `--once`
- `defaults.maxItems` — source-specific result caps
- `sources.github` — repo + strict label filter setup

If `github` is enabled but `GITHUB_TOKEN` is missing, refresh continues without hard failure and records `sources.github.available = false` plus warnings.

If `repo-intel` is enabled but the `gh` CLI is not installed or has no GitHub remote, refresh continues without hard failure and records a warning. When available, `repo-intel` writes a full payload to `.charter/repo-intel/snapshot.json`.

#### Sources reference

| Source | Description |
|--------|-------------|
| `git` | Local git branch, working tree, and recent commit log. |
| `github` | Open issues from the GitHub API (requires `GITHUB_TOKEN`). |
| `repo-intel` | GitHub history via the `gh` CLI — open/closed issues, PRs, releases, and a computed summary (`openIssueCount`, `mergeVelocity`, `stalledIssues`, `recurringLabels`, `releaseCadence`). Writes `.charter/repo-intel/snapshot.json`. Skips gracefully when `gh` is unavailable. |

For active implementation status and next-session handoff details, see [Context Refresh Resume Guide](/context-refresh-resume).

### charter surface

Extract the API surface of a project: HTTP routes and database schema tables.

```bash
npx charter surface                                 # text summary
npx charter surface --format json                   # machine-readable
npx charter surface --markdown                      # for .ai/surface.adf injection
npx charter surface --root ./packages/worker        # scan a subdirectory
npx charter surface --schema db/schema.sql          # explicit schema path
```

- `--root <dir>` — project root to scan (default: `.`)
- `--schema <path>` — explicit schema SQL file (default: auto-detect `*schema*.sql` under root)
- `--markdown` / `--md` — emit markdown suitable for `.ai/surface.adf` or AI mission brief injection
- `--format json` — emit structured JSON

**Detects:**
- **Routes** — Hono, Express, itty-router via regex. Requires path arguments to start with `/` to avoid false positives from unrelated method calls. Strips block and line comments before scanning so jsdoc examples don't match.
- **Schema** — D1/SQLite `CREATE TABLE` statements, column types (including parameterized like `VARCHAR(255)`), column flags: `PRIMARY KEY`, `NOT NULL`, `UNIQUE`, `DEFAULT`. Skips table-level constraints (`FOREIGN KEY`, `CHECK`).
- **Prefixes** — `.basePath('/api/v1')` annotations on Hono routers

**Ignores:** `.claude/`, `__tests__/`, `__mocks__/`, `__fixtures__/`, and any `*.test.*` / `*.spec.*` files — test fixtures contain route-like strings that aren't real routes.

**Scope:** every route and table carries a `scope`, a heuristic for whether the project serves it. Anything other than `implemented` means "likely not served", not proof, which is why nothing is dropped.
- `generated`: the registration is inside a string or template literal, so it is code the file emits (a scaffold or code generator). This is a lexical heuristic, not a parser, and it leans towards `implemented`, since calling a real route "not served" misleads more than listing an emitted one. The whole registration must sit in a string that opens and closes on its own line, or in a multi-line template literal that the scan closed cleanly, that holds no other registration, that opens where an expression starts (after `=`, `(`, `,`, `:`, `return`, ..., including a tagged template such as ``dedent`…` `` there), and whose closing backtick is followed by what can follow an expression (`;`, `)`, `,`, `.`, an operator or a line break). A template the file never closes, or one that holds several registrations, stays `implemented`. The quote in JSX text such as `It's` is not read as a string, and a line that starts with `/` gets no same-line claim. JSX text that holds quotes or backticks on the same line as a route can still be misread.
- `fixture`, `example`, `template`: the file sits in a `fixtures`/`fixture`/`testdata`, `examples`/`samples`/`demo`, or `templates` directory at the scan root or a package root (`examples/`, `packages/x/templates/`), or directly inside a test directory there (`test/fixtures/`), or its name has a singular `.fixture.`, `.example.`, `.sample.`, `.template.` or `.tmpl.` infix, at any depth (`email.templates.ts` stays `implemented`). A package root is `<container>/<name>/` for `packages`, `apps`, `libs`, `services`, `modules` and `plugins`, or any directory under `--root` that holds a `package.json` (`workers/api/`). The same names inside an app's source tree (`src/routes/templates/`, `src/fixtures/`) are resource names and stay `implemented`. A `--schema` file outside `--root` is judged by its file name only.

JSON keeps every route (`routeCount` is unchanged) and adds `scope` to each route and table and `summary.routesByScope`; text and markdown output print the implemented count (`likely not served: 17 generated`) and mark the others, e.g. `POST /auth/login — packages/scaffold-core/src/codegen/routes.ts:230 (generated)`. `charter context` lists only `implemented` results.

**Exit codes:** returns `2` with a usage error if no routes or schema tables are detected (surface is designed for Cloudflare Worker / Hono / Express projects with a `schema.sql` file; falling through silently on a non-Worker project would be misleading).

**Use cases:**
- **Breaking-change detection** — diff the JSON output before and after a PR to identify removed endpoints or dropped columns. Feeds into version-bump automation.
- **Auto-generated AI context** — pipe `--markdown` output into `.ai/surface.adf` so LLM agents always know the API shape.
- **Mission brief fingerprinting** — inject the markdown output into autonomous task runner prompts so agents don't burn turns exploring project layout.

## Global Flags

| Flag | Effect |
|---|---|
| `--config <path>` | Path to `.charter/` directory (default: `.charter/`) |
| `--format json` | Machine-readable output with stable schemas |
| `--ci` | Non-interactive, deterministic exit codes |
| `--yes` | Accept all prompts (for automation). It never means "overwrite": `bootstrap --yes` and `init --yes` keep existing `.charter/` files and `.mcp.json`'s charter entry |
| `--preset <name>` | Stack preset (`worker`, `frontend`, `backend`, `fullstack`, `docs`, `rust-wasm`, `minimal`) |
| `--detect-only` | Setup mode: detect stack/preset and exit |
| `--no-dependency-sync` | Setup mode: do not rewrite `@stackbilt/cli` devDependency |
| `--force` | Overwrite existing files; what that covers depends on the command. `hook install --force` replaces a non-Charter hook. `bootstrap --force` rewrites Charter thin pointers and `.mcp.json`'s charter entry (backing `.mcp.json` up to `.charter/.backup/` first), replaces a hand-edited or permission-widening `charter-governance.yml` under `--ci github` (backed up the same way) and merges `.ai/*.adf` (it never replaces them, never overwrites `.charter/` files, and never overwrites a hand-authored or compiled vendor file; `bootstrap` never installs hooks). `init --force` and `setup --force` replace `.charter/` templates, backing each up to `.charter/.backup/` first. `adf init --force` merges like `bootstrap --force`; `adf init --reset-adf` replaces. `adf create`, `adf populate` and `adf compile --write` document their own `--force` |

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Success / pass |
| `1` | Policy violation (CI mode: governance threshold breached) |
| `2` | Runtime / config / usage error |
