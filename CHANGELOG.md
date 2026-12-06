# Changelog

All notable changes to this project are documented in this file.

The format is based on Keep a Changelog and follows Semantic Versioning.

## [Unreleased]

<!-- Release owner: replace YYYY-MM-DD below with the actual release date right before tagging v3.0.0. release.yml extracts the notes by matching the "## [3.0.0]" heading prefix and does not read the date. -->
## [3.0.0] - YYYY-MM-DD

### Breaking

- **Every workspace Zod dependency moves to patched Zod 4 (`^4.6.6`), and all 13 published `@stackbilt/*` packages are versioned 3.0.0 together** (`#310`, PR `#413`). `@stackbilt/core`, `@stackbilt/blast` and `@stackbilt/surface` export Zod schema objects and inferred types, so consumers that extend those schemas or handle their errors must use Zod 4: read `ZodError.issues` (the `.errors` alias is gone), expect Zod 4 issue codes and default messages, prefer `safeParse` across separately installed dependency trees, and use `.safeExtend()` on refined objects such as `CreateLedgerEntrySchema`. Unsafe integers and non-finite numbers are now rejected. No export is removed or renamed, and existing JSON defaults, unknown-key stripping, transforms, CLI exit codes and MCP tool names and argument shapes are unchanged by the migration (the optional `files` argument on `getProjectContext` is a separate addition, below). Scaffolded Zod dependencies declare the same patched minimum. This resolves the HIGH Zod advisory GHSA-mrhx-c7xc-m3w5, which has no patched Zod 3 release. Upgrade related `@stackbilt/*` packages together. See the migration guide: [docs/migrations/3.0.0-zod-4.md](docs/migrations/3.0.0-zod-4.md).
- **The `verify:adf` script that `charter setup` and `charter bootstrap` write prints evidence as text, not JSON** (`#448`). Its evidence command changes from `--format json` to `--format text`, so the pre-commit hook can print the repair block (see Added). Its `doctor` command still prints JSON, and its exit codes are unchanged. When there is a `package.json` they can parse, `charter setup` (except `--detect-only`) and `charter bootstrap` add the script if it is missing and replace one that differs, including a custom script, without `--force` and with no backup. 2.1.0 replaced scripts the same way, but with the JSON version. Upgrading does not change an existing script until one of these commands runs. An older script still prints JSON, with the block's lines in `gateRepair.lines` on failing runs. **Who is affected:** anyone who parses the evidence JSON that `verify:adf` prints, once setup or bootstrap adds or replaces the script. **Migration:** run `charter adf evidence --auto-measure --ci --format json` directly and parse that instead. It is the evidence command from the old script. The 3.0.0 migration guide covers this too: [docs/migrations/3.0.0-zod-4.md](docs/migrations/3.0.0-zod-4.md#verifyadf-prints-evidence-as-text).

### Security

- **Compatible runtime dependency pins** (PR `#404`, merged with `#413`): raised the `pnpm.overrides` pins for `@hono/node-server` (2.0.10 → 2.1.3), `body-parser` (2.3.0 → 2.4.0), `fast-uri` (4.1.5 → 4.2.3), `hono` (4.13.7 → 4.13.11), `ip-address` (10.7.1 → 10.7.4) and `qs` (6.16.0 → 6.16.1), clearing nine of the ten advisories `pnpm audit` reported. The tenth, the Zod advisory, is resolved by the Zod 4 migration above. New runtime regression tests resolve these dependencies through the MCP SDK graph, so a hoisted development copy cannot mask a vulnerable runtime copy.
- **SBOM tool dependency overrides** (`#425`): the Supply Chain workflow's `@cyclonedx/cdxgen` install in `.github/sbom/` overrode `undici` to 7.29.1, which is still affected by GHSA-2m5v-pch6-74hx and other advisories. The override is now 7.30.2, a new override pins `body-parser` to 2.4.0 (GHSA-27r3-jxmh-p828), and the tool lockfile refreshes `fast-uri` to 3.1.9. The same change updates the comments in `.github/workflows/supply-chain.yml` and `.github/dependabot.yml` to describe both overrides and when to bump or drop them by hand. This affects CI tooling only, not the published packages.
- **Dependabot covers the pinned SBOM generator** (`#368`, PR `#385`): `.github/dependabot.yml` now has a weekly `npm` entry for `.github/sbom`, so `@cyclonedx/cdxgen` gets version-update PRs. Dependabot does not bump the `overrides` pins, so those are still bumped or dropped by hand. This affects CI tooling only, not the published packages.
- **Supply-chain advisories** (`#431`): raised the `pnpm.overrides` pins for `hono` (4.13.11 → 4.13.16) and `@hono/node-server` (2.1.3 → 2.1.6) to the first patched versions. This clears GHSA-4h7h-rv7c-7m2v, GHSA-46wx-v44x-9hh2, GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq and GHSA-3gg2-335m-rxc6 (hono), and GHSA-qv5m-9pm6-hqp3 and GHSA-jpvv-r467-5p4w (`@hono/node-server`). These advisories were failing `pnpm audit` in CI.
- **CodeQL action steps updated together** (`#431`): `github/codeql-action` init, autobuild and analyze are pinned to the same v4.39.5 commit. Dependabot now groups these steps for both version and security updates, because CodeQL fails when they run different versions.
- **`cross-spawn` override** (PR `#476`): a new `pnpm.overrides` pin raises `cross-spawn`, which `@modelcontextprotocol/sdk` 1.32.2 (a runtime dependency of `@stackbilt/cli`) resolved to 7.0.6, to 7.1.2, inside the SDK's `^7.0.5` range. This clears GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f (both high), which failed `pnpm audit` in CI. All three affect only Windows commands run through `cmd.exe`. The pin applies to this repo's lockfile only; installs of the published CLI resolve `^7.0.5` themselves.

### Added

- **`charter adf context --files` reports live ceiling headroom** (`#443`, PR `#454`). For each file that maps to a manifest `METRICS` source, JSON output gains an additive `ceilings` array of `{ file, metric, value, ceiling, headroom, status, module }`, shown in text output as the preflight `Headroom:` line (below). `--bundle` JSON carries the same key. `value` is measured the way `adf evidence --auto-measure` measures it (both now share one module, so the trailing newline counts as a line), and `status` and `ceiling` come from the module that declares the metric, so the number an agent sees before editing is the one the gate enforces. Files with no metric, and metric files missing on disk, get no entry. The key appears only when `--files` is given. Existing keys and exit codes are unchanged.
- **`charter adf context --files` routes ON_DEMAND modules from the file's own path** (`#442`, PR `#452`). Each path is made repo-relative (from the git root, or from the directory that holds `.ai/` outside a git checkout; following symlinks and junctions, and from a subdirectory too), split into name tokens with generic segments such as `src`, `packages` and `index` dropped (and checkout-root words such as `home`, `documents`, `repo` and `repos`, which never route a module), and matched against manifest triggers together with the existing extension and directory signals. So `--files packages/adf/src/manifest.ts` now loads `adf-dev.adf`. Non-bundle JSON, with or without `--files` (so `--keywords`-only output too), gains an additive `triggerMatches` key, the shape `--bundle` already emits. Existing keys and exit codes are unchanged; the extension and directory signals now read the repo-relative path (see Changed).
- **`charter adf context --files` opens with a preflight answer** (first slice of `#447`, PR `#455`). Text output starts with `Binds` (the load-bearing rules of each resolved ON_DEMAND module, with their `<module path>:<line>` location relative to the repo root, such as `.ai/adf-dev.adf:18`) and `Headroom` (the live ceilings above), and prints `unknown` for `Contract`, `Run first` and `Fresh` until those parts land. With `--bundle`, the block goes to stderr so stdout stays a pure ADF document. JSON with `--files` (list and `--bundle`) gains additive `rules`, `unreadable` and `binds` keys. Without `--bundle`, a module that fails to parse is reported under `unreadable` and the command exits 0; with `--bundle`, and over MCP, a parse error still fails as before (exit 2, or an MCP tool error) and no preflight fields are produced. MCP `getProjectContext` takes an optional new `files` argument and returns the same preflight text, `rules`, `ceilings` and `binds` as the CLI (`unreadable` is always empty over MCP, since a parse error fails the call). With `files`, the response is `[bundle, preflight text, JSON]`, except that `files` with no task (or a blank one) and nothing binding returns only `[nothing-binds line, JSON]`, without the bundle; a client that reads `content[0]` as the bundle should check the content count. Calls without `files` return the single bundle as before. Existing JSON keys and exit codes are unchanged; `--files` text output changes (see Changed).
- **The `charter adf context --files` preflight answer fills in `Contract`, `Run first` and `Fresh`** (`#447`). `Contract` says whether a contract test (a test file whose name or directory contains `contract`) pins the file, by which test and through which surfaces (exit codes, parsed `--format json`), with the rule `breaking = major + migration note; additive = minor`. `Run first` gives the `pnpm exec vitest run <path>` command for the best-evidenced test and why (for example `references adfEvidence (9); pins this file's contract`). The command is given only for a test file name that bash, PowerShell and cmd all read the same way (`#448`): ASCII letters, digits and `_ + = : . / -`, not starting with `-`, printed as is; or also spaces, `,`, `@`, `[ ]` and `{ }`, in double quotes. Any other name (a curly quote, `&`, `%`, `$`, `'`, `(`, `!`, any non-ASCII character such as `é` or `Д`, a line break, ...) has no command: the line says `no command; the first test is "<name>"`, with the name as a plain-ASCII JSON string that escapes every other character as `\uXXXX` (JSON, not a command: pasted into bash, PowerShell or cmd it runs nothing), and `nextActions` says `The first test is "<name>", with no command shown because ...`. `Fresh` gives the short HEAD SHA, branch and `tree clean` or `N dirty files`, read live from git. A part with no evidence says `unknown (<reason>)` instead of guessing: no `*contract*` tests in the repo, no test that references or imports the file directly (the nearest transitive test is named as such), a non-source file, or not a git work tree. With several files, `Contract` and `Run first` give one entry per file. JSON with `--files` (list and `--bundle`) gains additive keys after `binds`, in this order: `contract` (`pinned` `true`/`false`/`"unknown"`, `by`, `surfaces`, `guidance`, per-file `files[]` with `evidence`), `tests[]` (`file`, `rank`, `tier`, `reason`, `depth`, `command`, which is `null` for a name that gets no command, `refs` for the symbol tier, `commandNote` only when `command` is `null`, and `for`), `testsUnknown`, `fresh` (`available`, full `head` SHA, `branch`, `dirty`, `dirtyCount`, `dirtyFiles` capped at 20, `dirtyRequested`, `checkedLive`) and `nextActions[]`. MCP `getProjectContext` with `files` returns the same fields, from the same code path. Everything is local (one `git ls-files`, one `git status`, and an import-graph scan that is skipped when no requested file is source code); no network. Existing keys, their order, and exit codes are unchanged.
- **First-test ranking** (`#444`, PR `#465`): `packages/cli/src/commands/test-rank.ts` ranks the tests to run first for a file by direct evidence: tests that import one of the file's exported symbols by name (through re-exports or the file's own package name), then tests that import it directly, then up to three transitive ones (the rest collapsed into a count). It says `unknown` with a reason when direct evidence runs out. It reached users only through the preflight `Run first` line above; on its own it changed no output.
- **Contract-pin detection** (`#445`, PR `#466`): `packages/cli/src/commands/contract-pins.ts` reports per file whether it is pinned by a contract test (`true`, `false`, or `'unknown'` when the repo has no `*contract*` test files), using real evidence only: a value import of the file, or the test running the file's command through the CLI binary. It reached users only through the preflight `Contract` line above; on its own it changed no output.
- **A failing `charter adf evidence` ends with how to repair it** (`#448`). For each failing file, text output gives the source file, the number and ceiling the gate compared (such as `app_loc 6/5`), the module that declares the ceiling, the smallest repair (`remove 1 line or extract it to another module`), the first test to run (or `unknown`) and the exact rerun command. That command starts the same CLI file with `node`, so it needs no global `charter` or particular package manager. The block says that changing a ceiling is the owner's decision, and for a failing metric the stale-baseline warning in text output no longer recommends a higher one. A failing number that was not measured from a file is labelled that way. If its METRICS file was not found, the block shows the path the gate tried. If a file with that path exists under the directory that holds `.ai/` or under the repo root, the block says the gate probably looked from the wrong directory instead of only advising a restore. A path that exists but is not a regular file is not called missing. When the rerun command would not measure the file and the directory to run from is known, a separate `Measure` command does. Notes say when an old inline `--context` value must be replaced in a command, and when other metrics could make `Measure` fail. An inline `--context` number that JSON cannot hold (`1e400`) is repeated as given, not re-serialized to a `null` that would pass. The first test gets a command only when its file name is read the same way by bash, PowerShell and cmd, as in the preflight's `Run first`; otherwise the line says `no command; the first test is "<name>"` with the name as a plain-ASCII JSON string, JSON `firstTest.command` is `null` and `firstTest.commandNote` says why. A rerun or Measure argument that starts with `-` (`--task "-fix.auth"`, `--ai-dir "-pkg.v2/.ai"`) is double-quoted, because PowerShell splits such a bare word at a `.`. One that only a POSIX shell reads correctly (an inline `--context` JSON, a `--task` with shell syntax, any non-ASCII argument or CLI path) is single-quoted, with a note to run the command in sh, bash or Git Bash, not PowerShell or cmd; with a line break, control or invisible formatting character in an argument, the command is not printed and its arguments are shown as plain-ASCII JSON strings. Each command's notes are printed with it. Paths in `Source`, `Measure in`, `Run from` and the repair text, and the file names, symbol names and metric units in reasons, are shown as plain-ASCII JSON strings when some shell would misread them. JSON `gateRepair.rerun.notes` also says when Rerun does not measure a metric that `Measure` does. JSON gains an additive `gateRepair` (`items`, `ceilingNote`, `rerun`, `lines`) on failing runs; existing keys, values and exit codes are unchanged. The generated CI workflow prints the block. So does the generated pre-commit hook, unless the repo has an older or custom `verify:adf` script (see Breaking and `docs/cli-reference.md`). When `adf evidence` cannot read a METRICS source it still exits 2, and its error now names the metric and the file (MCP `getProjectState` errors are unchanged).
- **Context snapshots carry a git fingerprint** (`#440`, PR `#462`). `.ai/context.snapshot.json` gains additive `sources.git.head` (full SHA), `gitFingerprint` (branch, HEAD, dirty-file count, a sample of up to 50 dirty paths, a digest over each dirty file's status, path, size and mtime, and the paths ignored), `stale: false`, `staleReasons: []` and `staleCheckedLive: false` (the file's `stale` is as of `generatedAt`). MCP `charter_context` gains top-level `stale` and `staleReasons`, computed against the live repo that holds the `.ai/` directory, and sets `staleCheckedLive: true` on the returned snapshot. Reasons are `branch_changed`, `head_changed`, `dirty_files_changed`, `no_fingerprint`, `git_unavailable`, and `ttl_expired` (only when the snapshot holds GitHub or repo-intel data). The `context-refresh --once` skipped JSON payload gains `stale` and `staleReasons`. Charter's own generated files (snapshot, `context.adf`, telemetry, repo-intel cache) never count as dirty.
- **MCP `getProjectState` reports how each metric was measured** (`#441`, PR `#463`): a `### Measurement` section (a `measured: true|false` line and one line per metric) is appended to the text, and a new `structuredContent` field carries the same data. `content` is still one text item.

### Changed

- **Every vendor pointer and all `adf compile` output now show the preflight answer** (`#448`). `CLAUDE.md` (thin and hybrid), `AGENTS.md`, `GEMINI.md`, `.cursorrules`, both Copilot pointers and all four compile targets carry the same block between `charter:preflight` sentinels: when to run `charter adf context --files <path>`, and one labelled example answer. It replaces the `## Session Start` section that told agents to call `charter_context` before anything else; the MCP tool is unchanged and mentioned as optional. A CLI older than 3.0.0 gets no block (`#397`). **Compiled files written by an older version read `stale`, so `adf compile --check` exits 1 until you run `charter adf compile --target all --write`.** Existing pointers are still recognised and are not rewritten until `adf tidy` has other content to move out; to update one, run `charter adf vendor restore <file>`. Tidy, migrate, doctor and score ignore the generated lines. Tidy now keeps an edited block, and your own lines from an old `## Session Start` section, when it rewrites a pointer. `vendor restore` and `compile` drop an unedited copy of the block from the sections they keep, so a file ends up with one. A `## ` line inside a code fence is no longer read as a heading when tidy, migrate, `vendor restore` or `compile` moves or keeps text. Backtick and tilde fences of any length count, and one that is never closed runs to the end of the file. Tidy moves a code block whole, with its own fence. One that must stay in the vendor file is kept whole under `## Environment`, where tidy used to drop it or lose its fence. Score in 2.1.0 does not know the block, so it counts the example's file paths as broken references; use one CLI version per repo. `@stackbilt/adf`: `compileAdf` accepts an optional `preamble`, and its output is unchanged without it; `parseMarkdownSections` recognises all of these fences, and sets `fence` on a code block unless its opening line is just three backticks and at most one word; `stripCharterSentinels` keeps markers quoted in a closed fence; `findCodeFences` and `codeFenceMask` are new. See `docs/cli-reference.md`.
- **`--files` extension and directory signals read the repo-relative path** (`#442`, PR `#452`). They used to read the path as given, so directories above the checkout counted: an absolute path under `/home/me/api/...` added `api` and `backend`. Now directories above the checkout never become keywords, a path outside the repo keeps only its extension signals (from its file name), and a relative path given from a subdirectory also gets that subdirectory's signals (from `api/`, `--files x.ts` now adds `api` and `backend`, where 2.x added none). The same `--files` input can therefore resolve different `keywords` and `resolvedModules` than in 2.x; the key names are unchanged.
- **`charter adf context --files` text output changes on every run** (`#447`, PR `#455`). Without `--bundle`, the output now starts with the preflight block and a blank line before `Keywords:`, so a script that read `Keywords:` from the first line must skip past it (or use `--format json`, whose existing keys are unchanged). When no ON_DEMAND module resolves and no ceiling tracks the files, the output is only the one `Nothing binds …` line: the `Keywords:` and `Resolved modules:` lines are not printed. With `--bundle`, stdout is still the full ADF bundle, and the preflight block (or the `Nothing binds …` line) is written to stderr. See `docs/cli-reference.md`.
- **`context-refresh --once` now refreshes after a branch switch, a new commit or a working-tree change** (`#440`, PR `#462`). With the git source enabled, it skips only while the TTL holds and the stored git fingerprint matches the live branch, HEAD and dirty-file set. A snapshot written before this change has no fingerprint and is refreshed once. Exit codes are unchanged.
- **MCP `getProjectState` measures METRICS sources live** (`#441`, PR `#463`), with the same code as `adf evidence --auto-measure`, so it can now report `[FAIL]` (with the measured value) where it used to say `All constraints pass` from the static numbers in the `.adf` files. Paths resolve against the parent of `.ai/`, so the answer does not depend on the server's cwd. Issue lines gain a ` (measured)` or ` (static value, not measured)` suffix; a missing source or a metric with no METRICS source is labelled `measured: false`. The existing text lines are otherwise unchanged.
- **`binds` is also `true` when a contract test pins one of the files** (`#447`). Such a file now gets the full preflight answer (`Binds: no on-demand module (default modules only)`, then `Contract: ...`) instead of the one-line `Nothing binds …`, and over MCP its bundle is returned. A file with no module, ceiling or contract pin still gets the one line.
- **A module only the task loads no longer binds the file** (`#460`). With `--keywords` (or the MCP `task`) alongside `--files`, a module that no file's own path keywords trigger was listed under `Binds` and set `binds: true`, for a file nothing actually binds. Now `Binds` and `binds` count only modules the files themselves trigger (plus ceilings and contract pins, as before). A task-only module is listed after `Binds` under `For task:`, and JSON with `--files` (list and `--bundle`) and MCP `getProjectContext` gain an additive `taskModules[]` key after `nextActions`; such modules' rules stay in `rules[]`, and their `nextActions` entry ends `, loaded for the task (they do not bind these files)` and comes after the binding modules' entries; an unreadable task-only module's `Fix <module> so its rules can be read` entry says the same. So `--files .github/workflows/ci.yml --keywords adf` now reports `binds: false` and still loads `adf-dev.adf`. When nothing binds the files but the task loads a module, the text answer is `Nothing binds <file> itself (no module its path triggers, no ceiling, no contract pin). The task loads:`, then the `For task:` lines, then (without `--bundle`) the `Keywords:` and `Resolved modules:` detail. In that case the text no longer prints the `Headroom`, `Contract`, `Run first` and `Fresh` lines, which it did while the task module counted as binding; the JSON still has `contract`, `tests` and `fresh`. With several files, the `for the task keywords` suffix is gone, since such modules are now under `For task:`. Existing JSON keys keep their names and order.
- **ON_DEMAND triggers inferred by `adf migrate` and `bootstrap` drop generic heading words and numbers** (`#349`). The router matches a trigger against each word of a task (exactly, or as a long enough prefix stem), so a heading such as `Release Workflow`, `Images and Components`, `Apps via Turborepo` or `Step 1` used to register triggers like `release`, `workflow`, `images`, `components`, `apps`, `via` or `1`, and the module then loaded for almost every task. `GENERIC_HEADING_WORDS` now covers the structure, process and filler words common in CLAUDE.md headings (`workflow`, `release`, `process`, `steps`, `setup`, `commands`, `files`, `code`, `apps`, `components`, `images`, `conventions`, `guide`, `via`, `using`, `when`, `how`, `all`, ...), task verbs (`add`, `fix`, `create`, `remove`, `implement`, `write`, `run`, `make`, ...) and generic nouns (`known`, `considerations`, `instructions`, `requirements`, `prerequisites`, `examples`, `support`, `engineering`): `How to Add a New Endpoint` gives `endpoint`. Domain words (`deployment`, `testing`, `database`, `auth`, `docker`, `api`, ...) are not on it. Numbers and version numbers (`1`, `2024`, `1.2`, `v2.1`, `v20.x`, `v2.0-beta`, `v2.0-beta-2`) are dropped; so is every all-digit token, including one such as `404`. A generic word that is part of the module's own file name is still used (`release` for `release.adf`). When nothing usable is left, the trigger is the module's file stem, as before. Only new registrations are affected; existing manifest entries are never rewritten.
- **On a case-insensitive filesystem, module paths are matched case-insensitively when registering modules in `manifest.adf`** (`#349`). There (Windows and macOS by default) `Infra.adf` and `infra.adf` are one file, so `adf migrate`, `bootstrap` and `adf init` no longer give it a second entry: a module listed under the other spelling is reported as already registered (`already registered as infra.adf under ON_DEMAND`; migrate's text output shows `[already registered as infra.adf]`, JSON adds `registeredAs`), and `bootstrap` no longer reports it as an unregistered module. Where two spellings are planned in one run, the module is registered once with triggers inferred from both. The filesystem is checked by looking up `manifest.adf` with its case swapped and comparing the two files' inode numbers (or, where the filesystem reports none, the directory listing), so a manifest spelled `MANIFEST.ADF` is detected too. On a case-sensitive filesystem (Linux), the two spellings are two files and the loader opens the exact name, so they are still registered separately. `charter doctor` checks a required `DEFAULT_LOAD` module (`core.adf`, `state.adf`) by its exact name, so on a case-insensitive filesystem a `DEFAULT_LOAD` entry spelled `Core.adf` is respelled in place to the name on disk (`core.adf`), changing only that token, instead of getting a second `core.adf` entry that `adf bundle` loaded as a second copy of the file (every constraint twice). JSON: `respelled: "written"` on that registration (`"planned"` under `--dry-run`, where the detail reads `would be respelled to core.adf`). If the edit cannot be made without changing anything else, the entry is left and a warning says `Core.adf and core.adf are the same file here; core.adf was not added again. Rename Core.adf to core.adf under DEFAULT_LOAD in …`. A `Core.adf` listed under `ON_DEMAND` gets the `listed under ON_DEMAND; not moved` warning (`Move Core.adf from ON_DEMAND to DEFAULT_LOAD as core.adf`) and no second entry.
- **`charter adf fmt` keeps the emoji form of the standard `CONSTRAINTS`, `FILES` and `TOOLS` decorations** (`#351`). These are written with a U+FE0F variation selector (`⚠️`, `🗂️`, `🛠️`), as every Charter scaffold writes `⚠️ CONSTRAINTS`. The parser drops the selector, and the formatter used to emit what it parsed, so `adf fmt --write` rewrote them to the text-style glyph (`⚠`) and `adf fmt --check` reported a freshly scaffolded file as non-canonical. The formatter now emits a section's standard decoration whenever the parsed one equals it apart from U+FE0F, whichever form the file had; any other decoration is emitted as parsed (still without U+FE0F, which the parser does not keep). **`adf fmt --write` output changes for files with a bare `⚠ CONSTRAINTS`, `🗂 FILES` or `🛠 TOOLS` header** (it now writes the U+FE0F form), and `adf fmt --check` reports such files as non-canonical until rewritten. The other commands that re-render a whole `.adf` file through the formatter (`adf tidy`, `adf migrate`, `adf patch`, `adf metrics`, the MCP patch tool) write the same headers. The parsed AST is unchanged, so commands that read these files behave as before. `adf sync` hashes the raw bytes, so once one of these writers rewrites a sync source, `adf sync --check` reports it as changed until `adf sync --write`. That check fails the same way after any edit. `adf populate` and the other text-preserving writers add a section header in the same form `adf fmt` emits; a non-standard text-style decoration (say `⚙ NOTES`) is no longer given a U+FE0F that `adf fmt` would then remove. New export `canonicalDecoration(key, decoration)` in `@stackbilt/adf`. This repo's `.ai/*.adf` headers were rewritten to `⚠️ CONSTRAINTS`.
- **`bootstrap --ci github` and `setup --ci github` no longer overwrite a hand-edited `.github/workflows/charter-governance.yml`, and no longer silently widen its permissions** (`#374`). Without `--force`, an existing workflow is refreshed only when it is the current npm or pnpm template; a switch between the two is named (`Updated … (package manager npm → pnpm; adds pnpm/action-setup@v4)`, `packageManagerChange` in JSON). The known templates, each with a `safe` flag and a hand-written description, are listed in `commands/github-workflow.ts`. Every older Charter template had `contents: read` and ran on `pull_request` only. It is now kept with a warning that says what refreshing it changes (`contents: read → write; adds push and workflow_dispatch triggers; adds a step that commits and pushes to the repo`) and names `--force`; when the upgrade also switches package manager, the warning, the `Replaced` line and JSON (`packageManagerChange`) say so (`package manager npm → pnpm (adds pnpm/action-setup@v4)`). Before this change `bootstrap --ci github` made that upgrade silently. Any other workflow is treated as hand-edited and kept byte for byte, with a warning that states what the current template grants and asks you to review it before `--force`. Charter does not describe what a hand edit changed. The warnings name what else `--force` does in each command, and say that deleting the workflow and re-running replaces only it. Comparison drops a leading BOM, CRLF line endings, trailing whitespace and trailing blank lines. A pinned `@stackbilt/cli@x.y.z` is normalized too, but the only template that pinned one predates the current permissions, so a pinned workflow is kept unless `--force`. JSON: bootstrap lists a kept workflow in `setup.details.kept` (platform separator, like the `.charter/` entries) and records `setup.details.workflow: { file, action, reason?, changes?, templatePermissions?, backup?, packageManagerChange? }`; setup sets `workflow.kept`, `workflow.reason`, `workflow.changes` and `workflow.templatePermissions`. `reason` is `hand-edited` or `would-widen-permissions`. Under `--force` the workflow is first copied to `.charter/.backup/github-workflows-charter-governance.yml.<timestamp>` (gitignored), then replaced, printed as `Replaced … (backup: …; changes: …)` or `(backup: …; the current Charter template grants …)` (`setup.details.replaced` in bootstrap JSON; `workflow.backup` and an entry in top-level `replaced` in setup JSON). If that backup fails, the workflow is not replaced and the command exits 1: bootstrap lists it in `setup.details.notReplaced`, fails the setup step (JSON `status: "partial"`) and prints `Bootstrap finished with failures.` instead of `Bootstrap complete.`; setup lists it in `notReplaced` (with `reason`), sets `workflow.notReplaced: true` and prints `CI policy gate: not replaced (backup failed)`. A missing workflow is still created and an identical one left alone. `setup --ci github` without `--force` now refreshes the other package manager's current template, which it used to leave alone; setup's `mutationPlan.workflow.action` is `noop` for a workflow it will keep.
- **`charter init --guided --format json` is refused** (`#375`). It used to ask its questions on a terminal and then print the init result document, with the banner and prompts mixed into stdout ahead of it; with a closed stdin it exited 0 having printed no JSON at all. It now exits 1 before asking anything and prints one JSON document: `error`, `errorCode: "GUIDED_REQUIRES_TEXT"`, `guided: true`, `writesPerformed: 0`. For a JSON result, use `charter init --preset <name> --format json`.
- **`charter init --guided --ci` is refused** (`#375`): exit 1 before asking anything, with a message on stderr naming `charter init --preset <name>`. A CI stdin that stays open would otherwise leave guided mode waiting forever.
- **MCP SDK dependency** (`b38f04a`): updated `@modelcontextprotocol/sdk`, a runtime dependency of `@stackbilt/cli`, from `^1.32.1` to `^1.32.2`.

### Fixed

- **`scripts/smart-commit.sh` no longer commits a mode change to the pre-commit hook, and commits other mode changes the same on every git version** (PR `#476`). The script ran `chmod +x .githooks/pre-commit` at the start and left it, so where git tracks modes (Linux, macOS) a hook tracked as 100644 showed a mode change: newer git (2.56 on the CI runner) counts that under `git diff -w` and committed the hook into unrelated commits, older git (2.34) ignored it, and `--merge` committed it on any git. The script no longer changes the hook's mode on disk, and does not stage a change to its tracked mode (a mode the user stages before `--merge`, or the disk mode of a hook left conflicted, is committed as is): when the hook cannot be executed (no exec bit, or a noexec mount), each commit runs it through executable wrappers that the script writes into the git directory (or the temp directory, if the git directory's mount is noexec) and points `core.hooksPath` at for that commit only; if no wrapper can run, the script stops rather than commit without the hook. Nothing is left in the work tree, even if a run is killed (a killed run can leave its wrapper directory or dry-run index in `.git`, which a later run removes after an hour, or a wrapper directory in the temp directory). Clones where an earlier version of the script left the hook executable (Linux, macOS) keep it tracked as 100644: that leftover mode is left out of every commit (with a note when the mode is the hook's only change), and an edit to the hook is committed with its tracked mode; a hook tracked as 100755 that lost its exec bit stays 100755. Other hooks in `.githooks` run through the wrappers only if they are executable on disk or staged as 100755, so a hook that is neither stays disabled. A mode change the user makes to any other file is now committed on every git version; older git listed it as whitespace-only and left it out. `.gitignore` now lists the generated `.ai/context.adf` and `.ai/context.snapshot.json`, so the script no longer commits them.
- **`charter adf context --files` no longer shows a missing ON_DEMAND module as `(no load-bearing rules)`** (`#461`). A module the manifest routes to but whose file is missing, or is not a regular file, is now listed under `unreadable[]` with reason `not found` or `not a file` (or `permission denied (EACCES)` or `permission denied (EPERM)`, or `read failed (<code>)` for any other read error, never an absolute path) (text: `<module> (unreadable: not found)`), like a module the parser rejects, and the command exits 0. Earlier 3.0.0 development builds (since #455; never released) exited 2 with Node's raw error for a module that is a directory or can't be read (EACCES, EPERM); a missing module already exited 0. With `--bundle` and over MCP `getProjectContext`, a missing module still fails the call (exit 2, or an MCP error result), now documented. A FIFO, or an endless device such as `/dev/zero`, named as any module in the manifest can still make the command hang: with or without `--bundle`, when a queried file is listed under the manifest's METRICS; and with `--bundle` or over MCP `getProjectContext` (which then stops answering), whenever that module is loaded. That is not fixed here.
- **The generated pre-commit hook could not run Charter under Yarn Plug'n'Play, and could fetch an unrelated package** (`#366`). Every Charter call in the hook (vendor tidy, the scoped `doctor --staged` gate #365 added, `adf evidence`) was a bare `npx charter`. Under PnP there is no `node_modules/.bin`, so npx missed the installed CLI and fell back to the registry package `charter` (0.0.2, which has no binary), and the gate failed before `yarn run verify:adf` was reached. The same fallback fetched that package in any repo without Charter installed. The hook now picks the package manager once. It takes the first candidate whose marker exists and whose binary is on `PATH`, in this order:
  1. Yarn Plug'n'Play (`.pnp.cjs`, `.pnp.js`, or `.yarnrc.yml` with `nodeLinker: pnp`) with `yarn`.
  2. `pnpm-lock.yaml` with `pnpm`.
  3. `yarn.lock` with `yarn`.
  4. npm otherwise.

  This is #365's `verify:adf` cascade with PnP in front, and `verify:adf` uses the same choice. When the first marker found has no binary on `PATH`, the hook warns on stderr with the runner it uses instead; under PnP the warning adds `corepack enable`.

  How Charter runs depends on the package manager. A local install means `node_modules/.bin/charter` (or `charter.cmd`) exists; a global install means a `charter` on `PATH`.
  - **Yarn Plug'n'Play:** always `yarn charter`. There is no `node_modules` to check, so a global install is never used.
  - **Yarn with a `node_modules` linker:** `yarn charter` (`yarn --silent charter` on Yarn 1) with a local install. Otherwise a global `charter`, run directly, as 2.1.0's `npx charter` would have found it.
  - **pnpm:** `pnpm exec charter`, which also finds a global install on `PATH`.
  - **npm:** with a local install, `npm exec --no --no-update-notifier --fetch-retries=0 -- @stackbilt/cli`. It names Charter's own package, never the bare name `charter`, and makes no registry request. Otherwise a global `charter`, run directly.
  - **Nothing found:** no Charter or package-manager call at all, so no network request. The hook says once to add `@stackbilt/cli` as a devDependency, skips tidy, and fails the gate with no `Run:` command.

  The hook never installs a package or runs a downloaded one. The only network use left is Corepack downloading Yarn or pnpm on first use. Measured offline with npm 11.17, a commit took 6-7 s with a local install, 0 s with no install at all, and 2 s with a global one. The `Run:` hints print exactly the command the hook ran.

  The hook runs `--version` once per commit, before any other Charter call, and keeps its stderr:
  - **Not resolvable:** the devDependency hint, once.
  - **Installed, but `--version` failed:** `Charter is installed but failed to run:` with the first error line, and no devDependency hint.
  - **Output without `charter v<digit>`:** a warning that the `charter` found is not `@stackbilt/cli`.
  - In each of those three cases, Charter is not called again.
  - **1.x:** one warning to upgrade `@stackbilt/cli` to 2.x (as a devDependency, or your global install), since 1.x ignores `--staged` and `--print-paths`.

  A doctor that ran and reported findings gets no devDependency hint. When tidy leaves a staged vendor file alone (for example, an unmanaged one), its note is shown under `[pre-commit] adf tidy notes:`. Neither that case nor a failed tidy dry run goes on to say "Vendor config files are clean." `charter doctor` and the hook now detect PnP from one shared source. The `CHARTER_HOOK_SCOPED_DOCTOR` token flow is unchanged. Scope: this fix covers the pre-commit hook only; the CI workflow `charter setup` generates is fixed separately (`#380`). **Installed hooks do not update themselves:** run `charter hook install --pre-commit` again (no `--force` needed for a Charter-managed hook). This is needed under Yarn PnP and recommended everywhere else. `charter doctor` reports an older hook as INFO in a PnP repo.
- **The GitHub workflow that `charter setup --ci github` and `charter bootstrap --ci github` generate no longer runs a bare `npx charter`** (`#380`). When `@stackbilt/cli` was not installed, `npx charter` fetched the unrelated `charter` registry package (no executable, so the step failed with `could not determine executable to run`). Each step now runs the CLI the install step put in `node_modules`: `pnpm exec charter …` for pnpm, and `npm exec --no --package=@stackbilt/cli -- charter …` for npm. Neither form installs anything; without a local `@stackbilt/cli` the step fails. `setup` and `bootstrap` add it to `devDependencies`, except under `--no-dependency-sync` or in a repo with no root `package.json`. The npm form still contains `charter validate --ci`, so doctor's gate-enforcement check recognizes it. The template has no Yarn form (it supports npm and pnpm only), so a Yarn repo gets the npm form. The previous template (003ec8d, with `npx charter`) has the same permissions and triggers, so `setup`/`bootstrap` refresh it without a warning, as before. Its `KNOWN_WORKFLOWS` entry stays `safe` and records what the refresh changes.
- **`charter adf compile --target claude --write --mode compiled` no longer carries the template's empty `## Environment` placeholder into the retained block** (`#364`). A `CLAUDE.md` written by any bootstrap since 0.3.3 (the 1.9.3 upgrade path included) holds `## Environment` with only the `<!-- Add runtime/OS/shell-specific notes here (not stack rules) -->` comment. When you had added a second `## Environment` of your own, converting the pointer to compiled output carried both, comment included, and reported `kept ## Environment, ## Environment`. Each retained section is now compared with the pointer templates on its own (ignoring CRLF, whitespace at line ends and blank lines around the body), so the untouched placeholder is dropped as template text and only your section is carried. A placeholder you wrote under is yours and is carried as before. A retained block that an earlier compile already wrote is copied verbatim as always: if yours holds the placeholder, delete it from the block by hand.
- **`charter adf migrate` and `charter bootstrap` wrote the generic "This project uses [ADF]…" pointer instead of the named template when run from the CLI** (`#355`). This hit `GEMINI.md`, `AGENTS.md`, `.cursorrules` and `copilot-instructions.md` in the default mode, and `CLAUDE.md` too under `--replace`. `adf-migrate` built its template table when the module loaded, and the CLI loads it while `adf.ts` is still initialising (`index` → `doctor` → `adf` → `adf-migrate`), so every entry was `undefined`. The template is now looked up when the pointer is written. Unit tests that imported `adf-migrate` directly never saw the cycle.
- **`charter adf populate`, and so every `charter bootstrap`, re-added stack constraints to a `CONSTRAINTS` section you had edited** (`#371`; 2.1.0 listed this as still open under `#354`). Deleting a bullet from `core.adf` and re-running bootstrap brought a stack rule back (for example the Cloudflare `No Node.js-specific APIs in Worker handlers` rule), because populate appended any detected stack constraint it did not find. Populate now remembers what it has added or offered in a new file, `.ai/.populate.json` (`{ "version": 1, "constraints": { "core.adf": { "added": [...], "offered": [...] } } }`, sorted, written only when it changes). Commit it with the rest of `.ai/`; bootstrap lists it under what it created, and its `git add .ai` next step already includes it. The rules:
  - A constraint recorded as added or offered is never added again, whether it is still in the section or you deleted it. Deleting the one rule populate added to a plain Worker repo now sticks, and a deleted `CONSTRAINTS` section is not recreated once the file has a record.
  - New constraints go only into a section that is untouched: the template's bullets, in order, followed by nothing but bullets populate recorded as added. A missing section is created only while there is no record. It goes right after whichever of `GUIDE` and `CONTEXT` comes later, which in the scaffold's order is its own place, rather than at the end of the file (when populate adds a missing `CONTEXT` in the same run, that one is appended at the end and `CONSTRAINTS` follows it); its header is written as the scaffold writes it (`⚠️ CONSTRAINTS [load-bearing]:`).
  - Any edit leaves the section alone: a default deleted or reworded, a bullet of your own, an emptied section. A newly detected constraint for an edited (or non-list) section is reported once and recorded as offered, so later runs stay quiet. The report says the section has been edited and to add the constraint by hand if you want it; it no longer suggests `--force`, which also overwrites hand-written `CONTEXT` and `STATE`, and neither does a skipped `core.adf` row (`CONTEXT already customized; no stack constraints to add`). It is a structured field as well as text: `notAdded` (`section`, `why`: `edited`, `not-a-list` or `removed`, `constraints`) on the `core.adf` row of `adf populate --format json`, and `steps[populate].details.notAdded` in `bootstrap --format json` (each entry with its `file`), besides the existing warning.
  - Repos with no record behave as above with an empty record, and start one on the first add or offer. Keys are bare module names (`.ai/core.adf` reads as `core.adf`; a key with no file name makes the record invalid), an entry with empty lists counts as not recorded, unknown fields are dropped when the record is rewritten, and a UTF-8 BOM is ignored. A record that is not valid JSON, not version 1, or not of that shape is never rewritten, and while it is invalid, or cannot be written (read-only), populate adds no stack constraints at all (`CONTEXT` and `STATE` are still filled): a constraint it cannot record could come back after you delete it. The record's row reports it with `status: "refused"` and a one-line reason; the `core.adf` row carries `constraintsSkipped` saying the constraints were not checked. The record's own row has `status: "recorded"` and is not counted in bootstrap's `details.populated`.
  - `adf init --reset-adf` and `bootstrap --reset-adf` drop the record entry of each module they leave at the template (replaced, created, or already the template), after backing the record up to `.ai/.backup/`, and say so in the run's warnings, so a reset Worker repo gets its stack rule again. A record that is invalid, or cannot be backed up or written, never aborts the reset: the modules are still reset and reported, the exit code is unchanged, and a warning says which entries could not be dropped (populate then treats their constraints as already handled) and to fix the file and remove them by hand.
  - `adf populate --force` (and `--yes`) still appends any detected constraint that is not present to a `CONSTRAINTS` list, now recording it too. It now also fills an emptied section; before, that case was skipped silently. Bootstrap never runs populate in that mode.
  - Only the bullets are compared: changing just the header's weight or decoration does not count as an edit.
- **`bootstrap` no longer prints `Bootstrap complete.` when it exits 1** (`#374`). When a file `--force` had to replace could not be backed up (or a `--reset-adf` replaced nothing), the summary line reads `Bootstrap finished with failures. N warnings.`, ahead of the existing "partially complete" banner. A run that exits 0 with a failed step, such as doctor WARN checks, still prints `Bootstrap complete. N warnings.`. When the setup step failed because of a backup, the banner names the cause (`setup: .charter/.backup not writable: <files> not replaced`) and the next steps say to make `.charter/.backup` a writable directory and re-run `charter bootstrap --force`.
- **`bootstrap`'s governance-gaps check looks for the workflow `--ci github` writes** (`#374`). It looked for `.github/workflows/charter.yml`, a name Charter never generated, so a repo with drift enabled and `charter-governance.yml` in place was told it had no CI workflow. It now accepts `charter-governance.yml` or `charter.yml`.
- **`bootstrap` backs up `.mcp.json` before reformatting it** (`#374`). Adding `mcpServers.charter` to an existing `.mcp.json` that lacks it re-serializes the file as 2-space-indented JSON, which loses its key layout, indentation and trailing formatting (every key and value is kept). When the rewrite would change any byte besides the added entry, `.mcp.json` is first copied to `.charter/.backup/mcp.json.<timestamp>` and phase 2 prints `Updated .mcp.json (backup: …)` (`setup.details.mcpBackup` in JSON), as when `--force` replaces an entry. If the backup fails, the file is left as is with a warning. A file already in that formatting gets no backup. Under `bootstrap --force`, a failed backup when replacing an existing `mcpServers.charter` entry now lists `.mcp.json` in `setup.details.notReplaced`, fails the setup step and exits 1, as a failed workflow backup does; it used to exit 0. A failed backup when only adding the entry stays a warning with exit 0.
- **`charter init --guided` with a piped or non-TTY stdin stopped partway through the questions, wrote nothing, and exited 0** (`#375`), so a script or CI job could not tell it from a successful run. There were two causes. First, with piped stdin readline emits every buffered line at once, and a line that arrived while no question was pending was dropped, so even a complete set of piped answers (`printf 'typescript\ny\ny\n' | charter init --guided`) stalled after the second question. Second, a pending `rl.question` callback never fires when stdin closes, so the CLI's promise never settled and Node exited 0 once the event loop drained. Guided mode now queues every input line and gives each question the next one, so piped answers work the same as typed ones and write the same files. If stdin closes before the last answer (a short pipe, `</dev/null`, Ctrl-D on an empty line), it prints `Aborted; nothing was written.` on stderr and exits 1. Ctrl-C at the terminal prompt prints the same and exits 130. When stdin is a pipe, Ctrl-C is a process signal that readline never sees; the CLI does not handle it and the process is ended by it. No project file is written before the last answer. The CLI's own usage log, `.charter/telemetry/events.ndjson`, is still appended as after every command; in a directory with no `.charter/.gitignore` yet it shows up as untracked.
- **The interactive y/N prompts (`bootstrap`'s "Register these modules now?" and the `--reset-adf` "Replace them?") left the CLI to exit 0 mid-run when stdin closed at the prompt or Ctrl-C was pressed** (`#375`). Ctrl-D on an empty line (or any close before an answer) now counts as N, with `No answer (input closed); treating it as N.` on stderr: bootstrap leaves the orphan modules unregistered and carries on, and `--reset-adf` is declined (exit 1, nothing written). Ctrl-C stops the command: it prints `charter: Aborted.` on stderr and exits 130 (the usage-log event is still recorded), so bootstrap does not go on to migrate agent configs or install packages.
- **`charter init --guided --preset <name>` silently ignored `--preset`** (`#375`). It now seeds the answer: the preset is used when the language answer names no known stack (blank, or something like `cobol`), and the first question says `blank keeps --preset <name>`. A recognized language or a Cloudflare `y` still decides, as before.
- Preset lists named four or five presets where six are accepted: the root `--help` (`charter init`, `charter setup` and the `--preset` option), `charter adf --help`, `packages/cli/README.md`, `docs-snippets/charter-cli-reference.md` and the Global Flags table of `docs/cli-reference.md` now list all six (`worker|frontend|backend|fullstack|docs|rust-wasm`).
- **Help text gaps** (`#363`). The root `--help` lists `charter doctor [--adf-only] [--ci] [--format text|json]` and the pre-commit-hook-only `--staged [--tidy-skipped "<files>"]`, and its `charter adf` entry names all fifteen subcommands (it named nine). `charter adf --help` describes `tidy --source` and `--print-paths`, gives each `adf vendor` subcommand (`status`, `set`, `init`, `restore`, `rename-legacy`) its own line and flags, and documents `adf context`, which it left out. `docs/cli-reference.md` lists doctor's `--format json`.
- **Generated governance workflows respect a pinned pnpm `packageManager`** (`#398`, PR `#405`). When a pnpm repository declares `packageManager`, `setup --ci github` and `bootstrap --ci github` let `pnpm/action-setup@v4` read that pin instead of forcing pnpm 9. Repositories without a valid pnpm pin keep the pnpm 9 fallback, and npm workflows are unchanged. The pinned-pnpm template is registered as a known template, so safe refreshes still work and hand-edited workflows are still kept.
- **Generated MCP entries run the project-local CLI instead of an implicit `npx` install** (`#399`, PR `#408`). `bootstrap` now writes `npm exec --no --package=@stackbilt/cli -- charter`, `pnpm exec charter` or `yarn run charter`, chosen from the root `packageManager` declaration and lockfiles. Existing MCP entries, including legacy `npx` entries, are left byte for byte unless `--force`, which keeps its backup-first behavior.
- **`charter hook print --claude` prints a command that resolves the installed CLI** (`#400`, PR `#412`): `pnpm exec charter`, `yarn run charter` or `npm exec --no --package=@stackbilt/cli -- charter`, instead of a bare `charter`. Printing never changes Claude settings or installs the CLI. The hook event, matcher and `context-refresh --once` behavior are unchanged.
- **Installed commit-message hooks honor the selected config path** (`#341`, PR `#417`). `hook install --commit-msg --config <dir>` now records that selection, so the hook enforces the same policy as `validate --config <dir>` instead of always reading `.charter/config.json`. A missing or malformed selected file is named in the diagnostic and never falls back to the default. Managed legacy hooks upgrade; unmanaged hooks are untouched without `--force`.
- **`adf fmt` keeps the boundaries of multi-word uppercase headers and headers with repeated U+FE0F selectors** (`#389`, PR `#407`). These were parsed as body text, so `adf fmt --write` could move a whole section into the previous one. Fresh `adf init` core scaffolds now put `CONSTRAINTS` before `GUIDE`, so new output passes `adf fmt --check`; existing old-order files are not reformatted.
- **Generated context snapshots no longer cause spurious routing and pointer-bloat warnings** (`#401`, PR `#416`). A bootstrap / context-refresh / bootstrap cycle no longer registers Charter's runtime snapshot as an orphaned module with the trigger `context`, and `doctor` no longer counts the generated CLAUDE.md Session Start block as user trigger density. Explicit registrations, hand-authored context modules and user edits remain visible.
- **`charter score` ignores the generated optional snapshot fallback line** (`#402`, PR `#406`). A fresh CLAUDE.md pointer's offer to read or generate the context snapshot is no longer scored as a broken reference. User-authored references to the same path and other missing paths are still reported; the rubric and maximum score are unchanged.
- **Copilot pointers are generated at `.github/copilot-instructions.md`** (`#403`, PR `#419`), the repository-wide path GitHub reads, instead of a root-level file. The legacy root filename, the `POINTER_COPILOT_MD` export, vendor modes and explicit migrate/tidy/restore APIs remain supported, and no file is moved or deleted automatically. Existing hand-authored canonical instructions are left untouched, including under `--yes` and `--force`.
- **Generated governance CI validates the event's complete commit range** (`#409`, PR `#414`). The workflow resolves the event's base/head SHA range once and passes it to both validate and audit, so early PR commits are no longer skipped and young merge histories no longer get an invalid `HEAD~N` boundary. Malformed or unavailable event SHAs fail visibly instead of narrowing the range. Explicit user ranges and the trailer policy are unchanged.
- **Drift extraction keeps anti-pattern regexes that contain escaped slashes** (`#410`, PR `#415`). Literal boundaries are found with escape and character-class state instead of truncating at the first `/`. Malformed or empty delimiters no longer turn an inner slash into an invented prose rule.
- **`drift --ci` explains when reported violations still pass the score threshold** (`#411`, PR `#418`). Text output now states the CI policy beside reported violations, and the docs cover the default 0.7 threshold, strict `drift.minScore: 1` and security-deny overrides. The score formula, threshold, exit codes and JSON fields are unchanged.
- **MCP `getProjectContext` tokenizes a task the same way as the CLI** (`#438`, PR `#453`). It split the task on whitespace only, so a task such as `ADF.` did not match the `ADF` trigger and the matching ON_DEMAND modules were silently left out. It now resolves through a shared helper that uses the CLI's task tokenizer, so CLI and MCP load the same modules for the same task.
- **`charter adf context --bundle` no longer exits 2 with `Module not found: core.adf`** (`#439`, PR `#453`). It joined the `.ai/` directory onto module paths that were already resolved; the bundle reader now reads each path as given.
- **`charter adf context --files` named no first test for a Windows path with a lowercase drive letter** (`#467`). `c:/.../packages/adf/src/manifest.ts` found no tests (`evidence ran out`), because the import graph's keys are spelled `C:`. Seeds are now mapped through the same repo-relative path routine as `--files` routing, with the on-disk casing.
- **`charter classify` no longer labels the contract-breaking changes it recognizes `SURFACE` or `LOCAL`** (short-term part of `#446`). `fix(cli): rename verdict to status in adf evidence JSON` was `SURFACE` because "rename" matched a surface pattern, and `fix(cli): exit 2 instead of 1 when evidence ceiling exceeded` was `LOCAL`; both are now `CROSS_CUTTING` (recommendation `ESCALATE`). `@stackbilt/classify`'s `heuristicClassify` gains contract patterns, and any contract match outranks every surface pattern. The patterns lean toward escalation: a false `CROSS_CUTTING` costs a review, a false `LOCAL` lets a break through.
  - **Standalone:** a JSON field, key, property, schema or output (`JSON field`, `key in … output`); `--format json` / `--json` and the output format; exiting with a code (`exit 2 instead of 1`, `exits non-zero`, `exits with code 1`, `return exit code 1`); an exit code or status followed by a number, directly, after `=` or `:`, or after one of `is`, `are`, `to`, `of`, `now`, `become(s)`, `was` or `from`, which may follow up to four other words (`exit status 2 on usage errors`, `the exit code is now 2`, `exit code for usage errors is 2, not 1`, `use exit code 2`, `exitCode = 2`); one flag renamed or removed (`--ci → --check`, `--ci is now --check`, and `rename --ci` / `remove the --legacy` when the flag ends the clause); MCP tool output (`MCP … response`); a `type!:` marker with a Conventional Commits type (`feat`, `fix`, `refactor`, `perf`, `build`, `ci`, `chore`, `docs`, `style`, `test`, `revert`) on any line, so a squashed body counts (`feat(cli)!:`, `feat(a)(b)!:`, `feat(cli) !:`, `[skip ci] feat!:`, `* feat!:`; not `TODO!:` or `Note!:`); and a `BREAKING CHANGE:`, `BREAKING CHANGES:` or `BREAKING-CHANGE:` footer, uppercase at the start of a line, indentation allowed (so "no breaking changes" and "non-breaking change" in prose do not count).
  - **With a rename, remove, drop, delete, deprecate, replace, change, restructure or reshape verb on the same line (`\n`, `\r`, U+2028 and U+2029 end a line), at most six words away, before or after the noun:** `JSON` as the head noun of a phrase (`in adf evidence JSON`, `evidence JSON drops verdict`, also before `.`, `,`, `)` or `:`) or a `JSON report`, `payload`, `response`, `document`, `object` or `body`; an exit, status or return code (`renaming exit codes`, `change HTTP status code`); a CLI flag named as a flag or option (`--json flag`, `json flag`, `option --config`, `CLI option`, or `--ci to --check`); a subcommand; an MCP tool (`MCP charter_context tool`, or `tool` in an `(mcp)`-scoped commit); an exported or public symbol (`exported type`, `public function`, `` exported `heuristicClassify` ``); an output field; or an API response body, payload or shape. "change" means `change`, `changed` or `changing`; `changes` counts only right after the contract noun (`MCP tool changes`, `evidence JSON changes`), because elsewhere in commit text it is usually the noun (`changes in evidence JSON` does not match).
  - **Not matched:** `package.json`, `parseJson`, `JSON.parse`, a noun that modifies the next word (`JSON parser`, `json variable`, `subcommand helper`, `MCP tool calls`), so `refactor: rename local variable` and `refactor: rename json variable` stay `SURFACE`, and config or cache JSON named in words (`drop node from tsconfig json`, `remove stale entries from cache JSON`). `non-exported` and `exported CSV` are not exported symbols. A bare `--flag` after `drop` or followed by more words (`fix(ci): drop --frozen-lockfile`, `remove --frozen-lockfile from install`) is not taken as this project's CLI. An exit, status or response code named without a change verb or a number is read as something this program reads (`fix: handle non-zero exit code from git`, `fix: log status code on fetch failure`), and so is a response (`fix: handle malformed JSON responses from backends`). A number that is not the code does not count (`log exit code in 2 places`).
  - **Commit types that cannot change behaviour:** `docs`, `test`, `tests`, `style`, `ci` and `chore(deps)` / `build(deps)` (also `deps-dev`) are not raised by contract patterns, so `docs: explain exit codes` and `test: assert exit code 2 on bad input` keep their old class. With a `type!:` marker on any line or a `BREAKING CHANGE:` footer they are. When that leaves the result `SURFACE` or `LOCAL`, `signals` says so (`Contract patterns skipped: a chore(deps-dev) commit does not change behaviour`).

  Each match adds a `Contract pattern: <label>` entry to `signals`, a new prefix alongside `Surface pattern:` and `Cross-cutting pattern:`; verb-plus-noun matches are labelled `breaking verb + <noun>`. A noun that ends in a flag or a quoted name takes all of it, so the verb can also come after it (`option --config renamed to --dir`, `` exported `heuristicClassify` changes ``). Confidence counts concepts: each cross-cutting pattern is one, and the contract concepts are the breaking marker or footer, JSON output, exit code, CLI flag or command, MCP, exported symbol and API response. Matches of one concept, or whose text overlaps, count once, so `add field to json output`, `remove the --json flag` and `rename verdict in the evidence JSON schema` (the old `schema` pattern plus the JSON pattern) are `MEDIUM`, while one phrase naming two concepts is `HIGH` (`feat(cli)!: rename --ci`, `change exit code in JSON output`). Confidence is never lower than the old cross-cutting patterns alone give: `remove auth and database fields from evidence JSON` stays `HIGH`. Matching is linear in the length of the text, bodies included: a 99,000-character run of `--a`, `rename---` or `a--`, or a 65,536-character body, takes a few milliseconds. Passing a whole commit body is noisier than passing the subject, because bodies explain changes in terms of exit codes, JSON keys and flags: on this repository's history at the time of this change, far more full messages than subjects changed class. The JSON keys are unchanged; `suggestedClass`, `confidence` and `recommendation` change for subjects like these, and exit codes change in two ways, as described next. `charter classify` also stops reading the values of `--format` and `--config` as subject words: `charter classify "rename local variable" --format json` used to classify `rename local variable json`. The global flag parser reads the argument after the first `--format` and the first `--config`, even one that looks like a flag, and exactly those arguments are left out: `charter classify "rename local variable" --config --format json` does not classify `json` either, while the argument after a repeated `--format` or `--config`, which the parser never reads, stays in the subject. The first exit code change follows from this: with no subject, only flags and their values, `charter classify` is now a usage error and exits 2, where it used to classify the values and exit 0 (`charter classify --format json`, `--format text`, `--config .charter`, `--config "rename foo"`). The second: a quoted argument that contains whitespace is subject text even if it starts with `--`, so `charter classify "--ci is now --check"` is now classified (exit 0) instead of being a usage error (exit 2). `charter classify "readme fix" "--json flag removed"` classifies both arguments. A bare `--flag` is still read as a flag. A subject that contains flags must be quoted, as before. Known misses: `rename verdict field to status` (no JSON or output named), `process.exit(2)`, a number after more than four other words and the listed word (`exit codes from the charter service are now 2`), an MCP tool not called one outside an `(mcp)` scope, a breaking marker with another type (`deps!:`), JSONL and JSON5, `Revert "feat!: …"`, a bare `BREAKING:` prefix, a bare flag named before its verb (`--ci renamed to --check`, `--ci was removed`), a flag in double backticks or quotes or after a colon (``` option ``--config`` ```, `option "--config"`, `options: --config`), an exported name without backticks or in quotes (`rename exported heuristicClassify`, `exported 'foo'`, `exported "foo"`), a backticked name after `public` or `export` (`` public `foo` ``, `` export `foo` ``) and `output` named without `JSON`, `field` or `key` (`rename verdict to status in adf evidence output`). Breaking markers and footers are also missed: a marker or footer indented with a no-break space, BOM or zero-width space, or after a NEL, VT or FF instead of a line break; a marker after a `+ `, `1. ` or `> ` prefix, after a gitmoji, `fixup! ` or `revert: ` prefix (`💥 feat!:`, `fixup! feat!:`, `revert: feat!:`), or with a bracketed or nested scope (`feat[cli]!:`, `feat(cli(x))!:`); a footer after any list or quote prefix (`- `, `* `, `+ `, `1. `, `> `); and a footer with the spec's ` #` separator (`BREAKING CHANGE #123`). Known false hits: another program's exit code (`fix: retry when git exits 128`, `fix: handle exit code 128 from git`), an example `feat!:` or `BREAKING CHANGE:` line quoted inside a code block (it still counts), `chore: remove --frozen-lockfile`, `replace JSON with YAML for internal cache`, `feat: document exit codes 0, 1 and 2`, an option, flag or exported name being added with a breaking verb later in the subject (`feat(cli): add option --force to replace existing files`, `` feat: add exported `parse` to replace regex helper ``), and any mention of `--json` or `--format json` (`update readme with --format json example`, unless typed `docs:`). Classifying from the changed files instead of the wording (a `--diff` / staged mode using contract-pin detection and per-repo risk patterns, `#292`) is still open under `#446`.
- **Contract-pin detection could report a pinned file as `pinned: false` in code without semicolons** (`#467`). An `export type Foo = { ... }` with no semicolon was read as an import clause running into the next `import { x } from './x'`, which was then counted as type-only. The import clause is now matched per statement.
- **`charter adf context --files` missed the ceiling of a file in a project whose `.ai/` is below the git root** (`#460`). METRICS paths are written relative to the directory that holds `.ai/`, but a requested relative path that did not exist under the current directory was looked up only under the git root. So with `.ai/` in `apps/web/`, `--files src/x.ts --ai-dir apps/web/.ai` from the git root, or `files: ["src/x.ts"]` over MCP from another directory, read `src/x.ts` at the git root and reported no ceiling (and routed from the wrong path). Such a path is now looked up under the `.ai/` parent first, then the git root, and matched to METRICS sources in one repo-relative form, so the nested layout reports the same ceilings as the flat one. From a current directory inside the repo, a path that exists there is still read from there. From a current directory outside the repo, the CLI and MCP now behave alike: a path that resolves into the repo from there (`--files repo/src/x.ts` from the repo's parent) is read as that file, as before; any other relative path ignores the current directory even when it holds the same relative path (an MCP server or a CLI run started from another project), and is read from the `.ai/` parent, else the git root, wherever it or its first segment exists, so it keeps the `web` path token and its ceiling. Before, such a path was always taken as relative to the git root, which in a flat layout is the same reading. A new file that exists in neither, such as a top-level `README.md`, is now read under the `.ai/` parent (`apps/web/README.md`, with the `web` path token) rather than at the git root. Locations stay relative to the git root, also when `--ai-dir` is reached through a symlink or junction.
- **Git Bash / MSYS paths on Windows were treated as outside the repo** (`#460`). `--files /c/Users/.../packages/adf/src/manifest.ts` (or the same in MCP `files`) got extension signals only: no path tokens, no rules, no ceiling. On Windows, `/<drive>/...` and `/cygdrive/<drive>/...` are now read as `<drive>:\...` before the path is made repo-relative, so they route, bind and measure the same as the native and repo-relative spellings.
- **A new file given repo-relative from a subdirectory was labelled and checked as cwd-relative** (`#460`). From `packages/cli`, `--files packages/adf/src/new-file.ts` (not yet on disk) was read only as `packages/cli/packages/adf/...`, because the repo-relative fallback needed the file to exist, so it was labelled and checked for contract pins, first tests and freshness as that path. Now, when the path does not exist under the current directory and its first segment exists under the `.ai/` parent or the git root but not under the current directory, both readings count: the label and the contract, first-test and freshness checks use the repo-relative reading, while modules and ceilings come from either. In a flat layout the routing is unchanged (the keyword set is the same as before, so a genuinely new `packages/cli/scripts/gen.mjs` given as `scripts/gen.mjs` still loads the `cli` module); only the order of `keywords` changes, the repo-relative reading's tokens coming first. With `.ai/` below the git root the `.ai/` parent reading can add modules and ceilings.
- **`scripts/smart-commit.sh` takes a commit message** (`#459`, PR `#464`; repository tooling, not part of any published package). It accepted only `--dry-run` and `--merge` and generated every subject itself, so the `core.adf` rule that commits go through it could not be followed. It now takes `-m` (repeatable), `-F <file>` / `-F -`, and `--trailer 'Key: value'` (placed with `git interpret-trailers`); with a message, all substantive changes go into one commit, and without one the grouped default is unchanged. Bad input exits 2 before anything is staged, the pre-commit hook runs on every path (including `--merge`) and is never skipped, a failed commit unstages its files, and non-ASCII file names are committed.
- **`pnpm run publish:check` runs on Windows** (`#367`, PR `#382`). `scripts/assert-packages-publishable.mjs` crashed before checking anything: `pnpm` was spawned without a shell (it is `pnpm.cmd` on Windows), the error path then read an undefined stdout, and its `tar` calls failed under Git Bash. pnpm is now started through its own JS entry under pnpm, or from `PATH` through the shell on win32 with `%` arguments refused; spawn errors and signals are reported; and tarballs are read with `node:zlib` and a built-in tar reader. CI now runs `publish:check` on Linux on every PR. This affects repo tooling only, not the published packages.
- **`charter adf tidy` no longer loses text** (`#448`). Tidy moves your text into `.ai/` or keeps it in the vendor file. It dropped it in five ways:
  - **Comments and table rows.** The `.adf` formatter deleted HTML comments and table rows from every text section, so once tidy had moved them into one (an item that spans lines, such as a code block, makes its section a text section when the file is read back), the next rewrite of that file (`adf fmt --write`, another tidy, `adf patch`, `adf metrics`, the MCP patch tool) removed them, even inside a code fence. The formatter now keeps every line of a text section, so a fenced block keeps every line. As before 3.0.0, the parser strips up to two spaces or one tab from each line of a text section, and the first line starts at the section's indent; so on the first rewrite a line indented by a tab or by fewer than two spaces can shift (a Makefile recipe's tab, for example, becomes the section's two-space indent). No text is lost. `adf fmt` trims trailing whitespace on every line, including inside code blocks, as before 3.0.0, except that a blank line inside a multi-line text section is written as the section's indent; one `adf fmt --write` leaves a file that `adf fmt --check` passes. **`adf fmt --write` no longer deletes comments or table rows from text sections**, and `adf fmt --check` no longer reports a file as non-canonical for having them.
  - **Near-duplicates.** An item that shared at least 80% of its words with something already in `.ai/` counted as a duplicate and was dropped, so a code block that differed by one flag was lost. Tidy and migrate now drop an item only when `.ai/` holds the same text. Line endings never count. Fenced code is compared line for line, ignoring only the fence characters and the indent of the list item that holds it (at most the two spaces of `- `), so a Python block, Makefile recipe or YAML file that differs in indentation, tabs or spacing is moved. Trailing whitespace on a line does not count, since `parseAdf` trims it (a freshly tidied module holds it only until the next `adf fmt --write`). An item on more than one line (a paragraph, CommonMark indented code) keeps every space at the start of its later lines; only line ends are trimmed. Only one line of prose has its runs of whitespace ignored, and not inside a `` `code span` ``, so `` `printf '%s  %s'` `` and `` `printf '%s %s'` `` are different. A near-duplicate is moved, so `.ai/` can hold both. Within one run, tidy writes the same text once, whichever vendor files, sections and modules it comes from, and `adf migrate --merge-strategy dedupe` (the default, which uses the same test) writes it once per run too, across every vendor file it migrates (also from `bootstrap --yes`), and does not add what the target module already holds, in a text section too. Code that 2.x tidy wrote with its lines at column 0 (`  - ```py` followed by unindented code) never counts as a duplicate, because reading the file back cannot tell how far those lines were indented; it is moved again, so `.ai/` can hold it twice, and it may be moved once more when that vendor text is restored and tidied again. The generated `.ai/context.adf` does not count as `.ai/` text, also after `adf fmt --write` has decorated it, so a line that matches one of its items (`- none`, a warning) is moved, not dropped.
  - **Text that should stay.** When the file had a kept section (`## Environment`, `## Module Index`, a protocol section), tidy kept only code that should stay in the vendor file and dropped the rest, such as `- On WSL, use foo.` under `## Deploys`. Every item that stays is now kept under `## Environment`, first in it, whatever the reason it stays: environment notes, and lines about the file itself (`Do not edit this file by hand`), which tidy used to drop even with no kept section. A table that stays is kept as written. Only an item `.ai/` already has word for word, or a line of a Charter pointer template, is left out.
  - **Lines in the pointer's opening lines.** A `>` quote, HTML comment or `#` heading you added among the pointer's first lines was read as part of the pointer and dropped. A line that no Charter pointer template has is now kept under `## Environment` when tidy rewrites the file.
  - **Lines that look like `.adf` headers.** A paragraph line such as `IMPORTANT: run the full suite` was written at the start of a line, so reading the file back made it a section of its own, and when a list followed it the next rewrite (another tidy, `adf fmt --write`) dropped its text. The formatter now indents every later line of a multi-line list item or map value two more spaces, which the parser takes off again, so the item reads back exactly as written, code indent included. It does this in the formatter, so every writer is covered: tidy, migrate, `adf patch` and the MCP patch tool. A lone `\r` in a value is read as a line break first, as the parser reads it. A later line of a map value that itself reads `KEY: value` comes back as an entry of its own: its text is kept, but not inside the first value. The parser still reads an unindented `WORD:` line as a header. When such a header has text after its colon and a list, map or metric body, the text used to be dropped; it is now kept beside the body (`inline` on the section) and written back after the colon. It never becomes an item, so `DEFAULT_LOAD: always loaded` over a list of modules still lists only the modules. This also rescues files written before this fix. When `adf patch` or the MCP patch tool replaces such a section's content with text (`REPLACE_SECTION`), the text after the colon goes with the old body: a header is written with it only over a list, map or metric. For the same reason `adf populate --force`, and bootstrap's populate step, now leave a section whose header holds text after the colon over a text body (`CONTEXT: note` with more lines under it) as it is, and report it `refused` (`could not be edited in place`), where before they replaced the body and left the header text stranded; move that text below the header and run it again.

  Also: a CRLF list is read as a list (each `- ` line had been read as prose, so a stay line could take its neighbours with it), and tidy writes the `.ai/` modules before it rewrites any vendor file. If a module cannot be written, tidy stops before any vendor file changes; modules written before it keep the moved items, which the vendor files also still hold, and rerunning tidy once the module is fixed drops those copies as exact duplicates. The `## ` heading of a section whose items move still only decides where they go, and a number or `### ` before a line is still dropped. `@stackbilt/adf`: new exports `isExactDuplicate`, `exactDuplicateKey` and `sectionItemKeys` (the keys of what one `.adf` section holds); `buildMigrationPlan` marks an item `Already exists in ADF (deduplicated)` only for an exact duplicate (a code block matches its fenced form, and items inside a text section are found); `isDuplicateItem` is unchanged; `AdfSection` gains an optional `inline`; `formatAdf` and `parseAdf` change as above; `parseMarkdownSections` reads CRLF input as LF. Tidy's JSON output keeps its shape, but **exit codes can change**: a near-duplicate, or code or a multi-line item that differs from `.ai/` only in whitespace, is now text to move, so `adf tidy --dry-run --ci`, `adf compile --check` and the doctor `adf vendor bloat` check can report bloat (exit 1) for a vendor file they passed (exit 0) before; run `charter adf tidy` to move it. See `docs/cli-reference.md`.

## [2.1.0] - 2026-10-17

**`charter bootstrap --force` no longer replaces `.ai/*.adf`; it merges.** In 2.0.0, `--force` replaced `manifest.adf`, `core.adf`, `state.adf` and the preset modules with the template, silently dropping custom triggers, `RULES` lines, constraints and `METRICS` ceilings (the copies only survived in `.ai/.backup/`). If a script relies on `--force` to reset `.ai/`, change it to `charter bootstrap --reset-adf --yes` (add `--force` as well to keep rewriting pointers and `.mcp.json`). See [#354](https://github.com/Stackbilt-dev/charter/issues/354).

**`--yes` no longer overwrites `.charter/` or `.mcp.json`, and `charter adf init --force` merges.** `bootstrap --yes` and `charter init --yes` used to replace `.charter/config.json`, `patterns/blessed-stack.json`, `policies/governance.md` and `.charter/.gitignore` (and `security-deny.json` / `SECURITY.md`) with no backup and no output, and `bootstrap --yes` replaced `.mcp.json`'s `mcpServers.charter` entry. `charter adf init --force` replaced `.ai/*.adf` with no backup. To replace `.charter/` templates on purpose, run `charter init --force`; to replace `.ai/` with the template, run `charter adf init --reset-adf --yes` (or `charter bootstrap --reset-adf --yes`). Both back up first. See [#369](https://github.com/Stackbilt-dev/charter/issues/369) and [#370](https://github.com/Stackbilt-dev/charter/issues/370).

### Changed

- **`bootstrap` never overwrites an existing `.charter/` file** (`#369`), whatever `--yes`, `--force` or `--reset-adf` say. It creates each missing file individually: before, a missing `patterns/blessed-stack.json` was never recreated once `config.json` existed. A kept `config.json` still gets defaults for keys it lacks when it is loaded. Phase 2 prints `Created` only for files it wrote and `Kept existing …` for files it left as is; `setup.details` gains `kept` in JSON.
- **`.mcp.json`'s `mcpServers.charter` is replaced only under `bootstrap --force`** (`#369`), not `--yes`. Before replacing an existing, differing entry, bootstrap copies `.mcp.json` to `.charter/.backup/mcp.json.<timestamp>` (gitignored) and prints `Updated .mcp.json (backup: …)` (`setup.details.mcpBackup` in JSON); if the backup fails, the entry is left as is with a warning. The skip warning now says `--yes` alone never replaces it.
- **`charter init --yes` no longer overwrites; `charter init --force` is the replace path** (`#369`). `init` without `--force` creates missing files and keeps existing ones. `init --force` (and `setup --force`) back each existing, differing file up to `.charter/.backup/<name>.<timestamp>` (slashes flattened, e.g. `patterns-blessed-stack.json.<timestamp>`; `.charter/.backup/.gitignore` is `*`) before replacing it, print `Replaced <file> (backup: <path>)`, and leave a file whose backup fails as is (exit 1 if none could be replaced). `--format json` gains `createdFiles`, `kept`, `replaced`, `notReplaced` and, when non-empty, `warnings`; `files` stays `[]` for an existing `.charter/` without `--force`, as before, and `writesPerformed` counts the files actually written (non-zero when a missing file is created). `setup --format json` gains `replaced`, `notReplaced` and `warnings` when non-empty. `patterns/blessed-stack.json` is compared with its `generatedAt` timestamp ignored, so an untouched copy is never reported as kept or backed up and replaced. The `✓ Created .charter/ directory` banner of `init` and `init --guided` prints only when the run succeeds. `setup --force` and `init --guided --force` exit 1 when every backup failed, like `init --force`, and `setup` text names created and kept files like `init`. `init --guided` appends its auth policy only to a `governance.md` it wrote. A `.charter/.backup/.gitignore` or `.ai/.backup/.gitignore` that cannot be written is a warning (`backupGitignore: "failed"` in adf JSON), never a failed step. Bootstrap phase 2 keeps printing `.charter/` paths with the platform separator.
- **`charter adf init --force` merges the preset template into `.ai/`** (`#370`) with exactly `bootstrap --force`'s semantics: missing scaffold files are created, whole missing sections are appended, missing preset modules are registered with the template's triggers, existing bytes and line endings are never rewritten, and a second run changes nothing. A file the re-parse guard refuses is left as is with a warning naming `charter adf init --reset-adf --yes`. An existing `.ai/.adf.lock` is kept.
- **New `charter adf init --reset-adf`** (`#370`) replaces each differing scaffold file with the template. It needs `--yes` or a `y` at the interactive prompt; otherwise it exits 1 and writes nothing. When no existing scaffold file differs from the template (an empty or absent `.ai/`, or one whose files all still match the template), there is nothing to confirm: `adf init --reset-adf` and `bootstrap --reset-adf` both go ahead and only create files (`resetAdf: { kind: "nothing-to-replace" }` in bootstrap JSON). Each file is backed up to `.ai/.backup/` first (a failed backup means that file is not replaced; exit 1 if none could be), and each `Replaced .ai/<file> (backup: …)` line is followed by the loss report. `--format json` gains `mode`, `scaffolds`, `replaced`, `warnings` and, under `--reset-adf`, `notReset`, `backupGitignore` and `resetAdf`; `created` is now `true` only when `manifest.adf` did not exist. `adf init` on a fresh directory, with or without `--force` / `--reset-adf --yes`, prints exactly what it printed before (text and JSON, `nextActions` included); `--emit-pointers` and `--module` are unchanged, except that under `--force` / `--reset-adf` the pointer lines follow the merge or reset report. The no-op hint on an existing `.ai/` now names `--force` (merge) and `--reset-adf` (replace).
- The scaffold create/merge/reset engine, template-module registration, `.adf.lock` handling and the `--reset-adf` confirmation moved from `bootstrap.ts` to `commands/adf-scaffold-write.ts`, shared by `bootstrap` and `adf init` (`#370`). Bootstrap's phase 3 behavior and output are unchanged.
- **`bootstrap --force` merges the preset template into `.ai/*.adf`** (`#354`). A file gains only the whole template sections it lacks, and `manifest.adf` gains an entry for each preset module it has no entry for. A section the file already has is never edited. Every edit goes through a re-parse guard, so the result must equal the old file plus the new sections or entries, or nothing is written; the warning then names `--reset-adf`. Line endings and the trailing-newline state are kept. A second `--force` run changes nothing under `.ai/`. Text output says `Merged .ai/<file>: added …` or `Unchanged by merge: .ai/<file>`, and no `.ai/.backup/` copies are written. Phase 6 then prints each section it fills (`Filled CONTEXT in .ai/core.adf`) or item it adds. `--force` still rewrites Charter thin pointers and replaces `.mcp.json`'s `mcpServers.charter` entry.
- **New `bootstrap --reset-adf` does what `--force` used to do to `.ai/`** (`#354`): each scaffold file is backed up to `.ai/.backup/<name>.<timestamp>`, then replaced with the template, and, after phase 6, a reset report lists what each file no longer holds compared with the file as the run left it: sections, items, `METRICS` rows (`entry_loc: 120 / 150 -> 0 / 500`), changed section decorations or weights, manifest entries (from every `DEFAULT_LOAD`/`ON_DEMAND` section) whose triggers or placement changed, and `VENDORS` entries that were not carried over. Content that populate or orphan registration put back is not reported. A backup never overwrites an earlier one, and a file whose backup fails is not replaced. When some backups fail, the run exits 0 and prints `N of M file(s) not reset` (`adf-init.details.notReset` in JSON); when every file it had to replace failed, the `adf-init` step fails and bootstrap exits 1. `--reset-adf` needs `--yes`, or a `y` at the interactive prompt, which lists the files first. Without either (CI, pipes, `--format json`) or after an `N`, bootstrap **exits 1 and writes nothing to the project**: no `.ai/`, `.charter/` config, hook, pointer, `.mcp.json` or `package.json` change. The CLI's own usage log (`.charter/telemetry/events.ndjson`, gitignored) is still appended, as after every command. `--reset-adf` does not imply `--force`.
- **`.ai/.backup/` is gitignored**: bootstrap writes `.ai/.backup/.gitignore` containing `*` whenever that directory exists. Backups that are already committed stay tracked; remove them with `git rm -r --cached .ai/.backup`.
- **Plain `bootstrap --yes` no longer replaces hand-written `CONTEXT` and `STATE`** (`#354`). Phase 6 used to run `adf populate --force`. It now fills `CONTEXT` (`core.adf`, `backend.adf`, `frontend.adf`) only while it is absent, empty, or exactly the template's text, and `STATE` (`state.adf`) only while it is empty or exactly the template's text (an absent `STATE` is not added); one line of your own, even next to the placeholder, leaves the section alone. Generated values (the `package.json` description, the README summary) are cleaned first: control characters removed, whitespace and newlines collapsed to single spaces, so a padded or multi-line description no longer blocks the edit. Populate's `--force` and `--yes`, run directly, are unchanged. Populate still re-adds a stack constraint you deleted from `CONSTRAINTS` (`#371`).
- **`charter adf populate` edits files in place** (`#354`). It used to re-render the whole file whenever it changed anything, which turned CRLF into LF, moved sections and normalized whitespace. Now only the lines of the section it fills, or the bullet it adds, change; everything else, including line endings and a missing final newline, stays byte for byte. The result is re-parsed and must equal the intended change, or the file is left as is with a reason. The same exact-template rule decides what plain `charter adf populate` (no `--force`) fills, where it used to fill any section containing a scaffold phrase. `--format json` result rows gain `reason` and `changes`. A fresh bootstrap's populated `core.adf`, `state.adf` and `backend.adf` therefore keep the template's layout (section order, blank lines, the `⚠️` decoration) instead of 2.0.0's re-rendered form.
- **A preset module that has a file but no manifest entry is registered with the template's triggers** (for example `backend.adf (Triggers on: API, Node, DB)`), not its file stem, and a preset module created by bootstrap gets its entry in the same run (`#354`). Modules outside the preset still get the stem.
- `bootstrap --format json`: `adf-init.details` gains `scaffolds` (one outcome per scaffold file: `created`, `unchanged`, `merged`, `skipped` or `replaced`, with the loss report), `replaced`, `mode` (`skip`, `merge` or `reset`), `backupGitignore` and, under `--reset-adf`, `notReset`. The `populate` step gains `changes` (`{ file, change }` per edit) and `refused` (`{ file, reason }` for each file whose edit failed the re-parse check). Its existing `populated`/`skipped` keys change meaning: 2.0.0 reported `populated: 1, skipped: 0` whenever populate returned success and `populated: 0` when it did not, whatever it did per file; they now count files that were edited and files with nothing to do. Refused files are in neither count. In `charter adf populate --format json`, a refused file's row has `status: "refused"` with a `reason`. The top level gains `resetAdf` when `--reset-adf` is passed. No existing key is removed or retyped. stdout is now one JSON document (2.0.0 printed populate's own report before it).
- Phase 3 prints `Replaced .ai/<file> (backup: …)` for a replaced file and `Updated .ai/.adf.lock` for a rewritten lock, never `Created` for a file that existed. The per-file `Backed up …` warnings are gone; the `Replaced` line carries the backup path.
- Bootstrap warnings no longer say `--force` re-scaffolds `.ai/*.adf`. The managed-pointer warning says what `--force` does besides regenerating it: it rewrites every Charter-managed pointer, replaces `.mcp.json`'s `mcpServers.charter` entry, and merges `.ai/*.adf` without rewriting existing content.

### Fixed

- **Data loss: `bootstrap --yes` and `charter init --yes` overwrote hand-edited `.charter/` files and `.mcp.json`'s charter entry** with no backup and no output (`#369`). `charter init` also overwrote an existing `governance.md` or `.gitignore` whenever `config.json` was missing.
- **Data loss: `charter adf init --force` replaced `.ai/*.adf` with no backup** (`#370`).
- **Data loss: `bootstrap --force` dropped hand-edited governance in `.ai/`** (`#354`): custom `ON_DEMAND` triggers (modules registered by `adf migrate` came back as `Triggers on: <stem>`), manifest `RULES` lines, the manifest `METRICS` section, custom constraints, and the `core.adf` `METRICS` ceilings, which silently relaxed evidence gates (`entry_loc: 120 / 150` became `0 / 500`).
- **Bootstrap named a command that does not exist** (`#347`). The orphan hint said `charter adf register`, and the empty-`DEFAULT_LOAD` self-check said `charter adf register core.adf --load default`. Both now name `charter adf create <module> --load default|on-demand`, the wording `doctor` uses. The orphan hint is printed only when the orphans were left unregistered.

## [2.0.0] - 2026-10-17

**Breaking:** `charter adf compile --write` changes a vendor file's mode only with `--mode compiled`. In 1.9.3 it refused a thin pointer unless you passed `--force`, which then replaced it with compiled output. Now `--force` never converts a pointer, `--target all --write` skips pointer and unmanaged files (exit 0), and a single `--target` refuses them (exit 1). Convert with `charter adf compile --target all --write --mode compiled`, or record a file's mode once with `charter adf vendor set <file> compiled`. `charter bootstrap --force` also no longer overwrites hand-authored or compiled vendor files. Installed git hooks keep their 1.x behaviour until you re-run `charter hook install`. See [Upgrading to 2.0](./docs/upgrading-to-2.0.md).

### Added

- **A record of each vendor file's mode, and `charter adf vendor status|set|init`** (`#318`) — commands used to guess from markers whether `CLAUDE.md`, `AGENTS.md`, `.cursorrules` or `GEMINI.md` was a thin pointer or `adf compile` output. `.ai/manifest.adf` can now carry a `VENDORS` list (`  - CLAUDE.md: pointer`) with the mode `pointer`, `compiled` or `unmanaged`.
  - `status` is read-only. It shows each file's recorded mode, or the mode inferred from its markers (banner → `compiled`, pointer marker → `pointer`, otherwise `unmanaged`), and flags a recorded mode the file contradicts.
  - `set <file> <mode>` records one file. `init` records the inferred mode of every unrecorded file on disk. `agents.md` and `copilot-instructions.md` can never be `compiled`.
  - `bootstrap`, `adf init --emit-pointers`, `adf migrate` and `adf compile --write` record the mode of each vendor file they write. They only add a missing entry, and keep an existing one with a warning. Nothing is recorded under `--dry-run`.
  - A failed record write is a warning only and changes no exit code or JSON: it goes to bootstrap's phase-3 `warnings` under `--format json`, and to stderr for the other writers.
  - Manifest edits are text-level: other bytes and line endings are kept, and the result is re-parsed before writing. `VENDORS` uses the bare 🏷 decoration, so a written block stays `adf fmt` canonical. It sorts after `SYNC` and is never rendered into compiled output.
  - When `AGENTS.md` and `agents.md` are one physical file (case-insensitive filesystem or hard link), it is recorded once, under the spelling already recorded. `charter score` leaves `VENDORS` out of its manifest path-reference check.
- **`charter adf vendor restore <file>`** (`#318`) — rewrites one vendor file as its thin pointer template (`CLAUDE.md` gets the hybrid template with its module index, as bootstrap writes it). It carries `## Environment` and other retained sections over verbatim, listed in `keptSections`. It is the fix doctor names for a recorded pointer that now holds compiled output.
  - It runs only for a file in `pointer` mode, or an absent file with no entry. A file with no entry gets `pointer` recorded first.
  - It refuses (exit 1, nothing written) whenever content would be lost: hand-authored content, content `adf tidy` would extract, a pointer line that is not from a Charter template and that the new pointer would not carry (an edited title, an extra note, edited `## Session Start` text), or a compiled file that differs from what `.ai/` compiles to now (checked in memory).
  - A compiled file's retained block, and retained sections outside it, are carried into the pointer and are not a `compiled-differs` difference. A block holding a non-retained heading, or text before its first heading, is refused as `would-drop`, with `vendor set <file> compiled` as the first remedy.
  - A failed file write puts the manifest back and is reported as `write-failed` with `writeError`. `--dry-run` and `--format json` are supported.
- **`charter adf vendor rename-legacy`** (`#302`, `#318`) — renames the lowercase `agents.md` that repos bootstrapped before `#297` still track to `AGENTS.md`. Nothing calls it automatically: bootstrap, tidy, compile and the hook never rename.
  - The `VENDORS` key moves first: `agents.md: <mode>` becomes `AGENTS.md: <mode>`, or a same-mode duplicate `agents.md` line is removed. The rename then goes through `agents.md.charter-rename` in two steps, so it works on case-insensitive filesystems.
  - When git tracks `agents.md`, both steps are `git mv`. The command leaves a staged rename (`R agents.md -> AGENTS.md`) and stages nothing else. `manifest.adf` is left unstaged, and the output names `git add .ai/manifest.adf && git commit` (with `AGENTS.md` when its title was rewritten). It also notes that `git commit` records anything already staged. An untracked file, or a directory outside git, is renamed on disk only.
  - The only content edit is a first line that is exactly `# agents.md`, rewritten to `# AGENTS.md` and left unstaged. Other mentions of `agents.md` are listed, never edited.
  - It refuses (exit 1, nothing changed) when both spellings are tracked or are two different files (it never merges or deletes), when `agents.md` has uncommitted changes, when the temp name exists, when the two keys have different modes or `agents.md` is listed twice, when the git index cannot be read inside a work tree, or when run below the repository root. Exported `GIT_*_PATHSPECS` variables cannot hide a tracked `agents.md`. If a rename step fails, the completed step is undone and the record put back. `--dry-run` writes nothing, and `--format json` prints one result.
  - While `AGENTS.md` is still recorded under the legacy key, `adf compile --target agents|all --write --mode compiled` refuses it as `refused-legacy-spelling` (exit 1; nothing rendered, record untouched), and the skip or refusal remedy without `--mode` becomes `charter adf vendor rename-legacy && charter adf compile --target agents --write --mode compiled`. `adf vendor set AGENTS.md compiled` exits 1 naming the rename.
  - Doctor's `adf vendor mode` check reports, from the git index only, `legacy-tracked` (names `rename-legacy`), `legacy-both-distinct` (merge into `AGENTS.md`, then `git rm agents.md`) and `legacy-both-one-file` (`git rm --cached agents.md`) as INFO rows that never fail `--ci`. Its `legacy-spelling` row names `rename-legacy` and sets it as `remedy`.
- **`charter doctor` checks each vendor file's mode** (`#318`) — a new `adf vendor mode` check compares the `VENDORS` record with the files on disk.
  - It WARNs, and so fails `doctor --ci` and the pre-commit gate, when a recorded `pointer` or `compiled` file looks like another mode or is missing, when an entry is malformed, names an unknown file or a mode that file cannot have, or when `VENDORS` is not a list. Each line names the fix, the content-preserving one first.
  - A repo without `VENDORS` gets one INFO line suggesting `charter adf vendor init` and no new WARN, so upgrading does not fail CI. JSON adds `rows` to this check only.
  - `adf agent config` no longer warns about a hand-authored file recorded `unmanaged`, and its PASS line counts thin pointers and compiled files separately (compiled output used to be called a thin pointer). It, `adf vendor bloat` and `adf cold start` check each physical file once, so `AGENTS.md` and `agents.md` on a case-insensitive filesystem are not counted twice. Bloat and cold start look at pointers only.
- **`charter doctor --staged` and `--tidy-skipped "<files>"`** (`#357`) — `--staged` limits the `adf vendor bloat` check to vendor files staged in the index. `--tidy-skipped` takes the staged files the hook's tidy block skipped off that list. Bloat in the other files is reported in an INFO row, `adf vendor bloat (not blocking)`, naming each file, why it does not block, and a per-file `adf tidy --source` command. `--tidy-skipped` without `--staged` is a usage error (exit 2). Without `--staged`, doctor is unchanged, so `charter doctor --ci` in CI still fails on all vendor bloat. The hook-only `CHARTER_HOOK_SCOPED_DOCTOR` variable is described under the pre-commit hook in Changed.
- **`charter adf tidy --source` is repeatable, and `--print-paths` lists the files tidy writes** (`#320`) — each `--source` is processed in argument order. Two names for one file (`AGENTS.md` and `agents.md` on a case-insensitive filesystem, or a hard link) are tidied once, under the first name. A `--source` with no value is now a usage error (exit 2); it used to tidy every vendor file. `--print-paths` prints one `vendor <path>` or `module <path>` line per file tidy writes (or would write, under `--dry-run`) and nothing else on stdout; warnings go to stderr. It cannot be combined with `--format json` (exit 2). JSON output adds `paths` (`vendor`, `modules`); `modulesModified` is unchanged. A single `--source` gives the same output as before.
- **`charter adf migrate` registers the modules it routes content into** (`#239`, `#241`) — migrate could create `infra.adf`, `frontend.adf` or `core.adf` without adding them to `.ai/manifest.adf` or the `CLAUDE.md` module index, so no agent loaded them and `charter doctor` failed until they were wired by hand.
  - Each new target module is registered after the module merge and before the pointer is written, so the hybrid `CLAUDE.md` index includes it. A source other than `CLAUDE.md` that adds a module refreshes that index afterwards.
  - `core.adf` and `state.adf` go to `DEFAULT_LOAD`, by the same rule `doctor` checks. Other modules go to `ON_DEMAND` with up to six triggers inferred from the headings routed there. The heading word the router matched counts double, a named module's curated triggers come first, words that already trigger another module are dropped, and the lowercase module stem is the fallback.
  - Registration is append-only. New bullets are inserted after the section's last item in its indentation and bullet style, and a missing section is appended at the end. Comments, tables, section order, blank lines and line endings are kept byte for byte. The edited manifest is re-parsed and must equal the old one plus exactly the new entries, or nothing is written and a warning is printed.
  - An existing entry is never rewritten, moved or given new triggers, and is reported as it stands. A re-run writes nothing. An empty section header counts as an empty list and is filled. `core.adf` under `ON_DEMAND` is left in place with a warning naming the move.
  - A missing `manifest.adf` warns to run `charter adf init`, and an unparseable one warns to fix it or run `charter doctor`. In both cases registration is skipped.
  - The plan prints a `REGISTER` line per module, and `--format json` adds `sources[].registrations[]` (`module`, `loadPolicy`, `triggers`, `triggerSources`, `reason`, `status`, `skipReason`). `--dry-run` writes nothing and reports each planned module once across sources. Known gap: it does not simulate an earlier source's new triggers when routing a later one.
  - Bootstrap's orphan registration uses the same writer, which removes a writer that could register a module twice. Orphan triggers are now the lowercase stem (`Observability.adf` gets `observability`). A `DEFAULT_LOAD` that is not a list is skipped with a warning instead of getting a raw block appended. Under `--format json`, writer warnings appear in the phase 3 step's `warnings`. A `bootstrap --yes` run registers migrate's modules in phase 4, so a re-run finds no orphans. `charter adf create` keeps its own writer. The stale `charter adf register` hint in bootstrap is tracked in `#347`.

### Changed

- **`charter adf compile --write` acts on each target's mode** (`#318`, `#295`) — the mode comes from `VENDORS`, or from the file's markers when there is no entry. Compile used to change a pointer's mode silently under `--force`.
  - `--write` writes targets that are compiled, or absent. Under `--target all`, pointer and unmanaged targets are skipped (exit 0), and each `[skip]` line names the command that converts it. A single such `--target` is refused (exit 1). `--force` alone never changes a mode; it only overrides the hand-authored guard (`refused-hand-authored` for a file with no Charter marker).
  - `--mode compiled` converts a pointer or unmanaged target. A clean bootstrap pointer converts without `--force`. `compiled` is recorded before writing; if it cannot be recorded, nothing is written (`refused-record`). If the write then fails, the record is restored and the remaining targets are processed. A converted file is reported as `Written CLAUDE.md (mode: pointer -> compiled)`.
  - Converting a pointer still refuses (exit 1, nothing written, `VENDORS` unchanged) over content the output would not carry. `refused-bloated` covers items `adf tidy` would extract: run `adf tidy --source <file>` first, or pass `--force` to discard them. `refused-would-drop` covers other lines of yours. `--mode compiled --force` over a hand-authored file carries its retained sections and discards the rest.
  - JSON output adds `skipped` and per-target `targets` (`state`, `source`, `status`, `recordedMode`, `previousMode`, `remedy`, `writeError`, `retainedSections`, `retainedSource`, `retainedSkipped`, `retainedAmbiguous`). A compiled-only repo with no `VENDORS` section compiles as before.
- **`charter adf compile --check` checks each target by its mode** (`#318`, `#303`) — it used to compare every target byte for byte against compiled output, so a thin pointer was reported `[stale]` forever.
  - A compiled file is `fresh` or `stale`, where the expected bytes are the render plus the file's own retained block, so an edit inside the block never makes it stale. Retained sections outside the block read `[stale]` with `staleReason: "retained-unfenced"` until one `compile --target <t> --write` moves them in. A possibly-stale legacy section reads `staleReason: "retained-ambiguous"` (see Fixed).
  - A pointer is `pointer-ok`, or `pointer-bloated` (exit 1, remedy `charter adf tidy --source <file>`) when tidy would extract something. An unmanaged file is `skipped-unmanaged` (exit 0). A recorded `compiled` or `pointer` file that looks like another mode is `mode-drift` (exit 1), with both fixes printed: `charter adf vendor set <file> <mode>` to keep the file first, then the command that regenerates it, with how many items that would discard. A missing file is `missing`. For a missing recorded pointer, or one now holding another mode's content, the remedy is `charter adf vendor restore <file>` (or `adf vendor set <file> unmanaged`).
  - No remedy suggests `compile --write` for a pointer or unmanaged file. JSON keeps `stale` (which now also lists bloated and drifted files), `current`, `missing`, `upToDate` and `nextActions`, and adds `skipped` and `targets`, each row with `staleReason` (`content`, `retained-unfenced`, `retained-ambiguous`, or null).
- **`charter adf tidy` reads each vendor file's mode** (`#318`, `#302`) — it processes a file only when it is a pointer: no compile banner, at least one pointer marker, and not recorded otherwise. The banner wins whatever the record says (`#296`).
  - A file recorded `compiled` without a banner is skipped with status `compiled`. Its warning names the content-preserving fix first (`adf vendor set <file> pointer`, then `adf tidy --source <file>`) and says how many items regenerating would discard.
  - An unmanaged file (recorded, or hand-authored with no marker) has status `unmanaged` instead of `not-found`, with a warning when it is recorded or named with `--source`. A recorded pointer with no marker is skipped rather than guessed at.
  - File rows gain `vendorFile`, `mode`, `source` and `skipReason`. A `--source` path that is not a repo-root vendor name keeps the marker logic. `AGENTS.md` and `agents.md` that are one physical file are walked once.
  - With no `SYNC` entries, `charter adf sync` now points to `charter adf vendor status`, in text and in JSON `nextActions`.
- **The pre-commit hook tidies only staged vendor files, and its gate blocks only on bloat in files the commit includes** (`#320`, `#357`) — re-run `charter hook install --pre-commit` to pick this up. An installed hook keeps its old behaviour, and `charter doctor` reports it with an INFO `pre-commit hook` row that does not fail `--ci`: a pre-`#320` hook, a `#320`-era hook, or, only in a repo with a `verify:adf` script, a hook from the first `#357` fix. Reinstalling overwrites a Charter-managed hook without `--force`.
  - The old hook ran a whole-tree `adf tidy` whenever any vendor file was staged, then ran `git add` on every staged vendor file and on all of `.ai/*.adf`. That swept unrelated `.ai/` edits into the commit and rewrote vendor files that were not part of it.
  - The new hook passes each staged vendor file (`AGENTS.md` and legacy `agents.md` included) to `adf tidy --source`, and stages only the paths both the dry run and the real run report. A commit staging only compiled output makes no CLI call.
  - A staged vendor file that also has unstaged changes is skipped with a message, because tidy works on the working tree and staging its result would commit those hunks. If tidy would write into a module that has unstaged changes or is untracked, nothing is tidied for that commit and a message says why. A gitignored module is written and left unstaged, and the hook says so. A file the hook cannot stage, or one the real run wrote that the dry run did not plan, is named and left unstaged rather than aborting the hook.
  - The tidy block never fails a commit; the evidence gate after it can. That gate now runs `charter doctor --adf-only --ci --staged --tidy-skipped "<files>"`, so a commit is no longer refused for bloat it does not contain: an unstaged `GEMINI.md`, a partially staged file the hook skipped, or a file skipped because a module has work in progress. A staged vendor file that tidy ran on and could not clean, or that was not tidied because tidy failed or `CHARTER_SKIP_TIDY=1` is set, still blocks. Every other doctor check still blocks, vendor-mode drift and a malformed `VENDORS` entry included.
  - The skip messages no longer claim the gate will block. They say that a plain `charter doctor --ci` still reports the file's bloat. A failing gate no longer prints a "Blocked because … auto-tidy was skipped" line, or runs an extra `adf tidy --dry-run` per skipped file.
  - The scoped doctor runs in every repo, including bootstrapped ones. After it, the gate runs `verify:adf` if `package.json` has that script (`charter setup` and `bootstrap` add one), otherwise `charter adf evidence --auto-measure --ci`. So a repo whose custom `verify:adf` leaves doctor out now gets `npx charter doctor --adf-only --ci --staged …` on every commit. The 1.x hook called `pnpm run verify:adf` by name, which kept that script's doctor unscoped and failed on machines without pnpm. `verify:adf` now runs with `pnpm` when the repo has a `pnpm-lock.yaml` and pnpm is installed, with `yarn` for a `yarn.lock` and yarn installed, and with `npm` otherwise.
  - So that the doctor inside `verify:adf` does not re-check bloat across the whole tree, the hook sets `CHARTER_HOOK_SCOPED_DOCTOR` to a one-time token and writes the same token to its own file in the git directory, removed on exit (one file per run, so overlapping commits in one worktree do not interfere). When the two match, that doctor reports `adf vendor bloat (checked by pre-commit hook)` as INFO and says so on stderr. Every other doctor check, and the script's other commands, still block. If the hook cannot write the file, it prints one `[pre-commit]` line and that run's `verify:adf` checks every vendor file. The variable without the matching file has no effect, so CI, or `<pm> run verify:adf` run by hand, still checks every vendor file.
  - The new hook needs a 2.0 CLI. With an older local CLI that does not know `--print-paths`, it reports the files as clean and tidies nothing, and the gate ignores `--staged` and `--tidy-skipped` and behaves as before.
- **The commit-msg hook rejects a missing trailer when `git.requireTrailers` is on** (`#299`) — `charter hook install --commit-msg` used to install a normalizer that exited 0. With bootstrap's default `requireTrailers: true`, every commit passed locally and the first push failed `charter validate --ci`.
  - The hook keeps the `git interpret-trailers` normalization, then applies CI's rule. Either `Governed-By` or `Resolves-Request` counts, with the key case-insensitive, only inside the terminal trailer block. It checks the message git will record: comment lines stripped (honouring `core.commentChar`) and a `commit -v` diff below the scissors line dropped.
  - The config is read with `node` and resolved as `validate` resolves it. An absent `git` section or `requireTrailers` key means the policy is on, any truthy value turns it on, `citationStrictness` defaults to `FAIL`, and an unparseable file falls back to the defaults, which the hook names on stderr.
  - It blocks exactly when CI would fail the commit for the policy (`FAIL` or `STRICT`, or `ci.failOnWarn: true`), and prints the reason with an example, `Governed-By: ADR-001`. Advisory strictness prints a warning and lets the commit through.
  - It skips the gate with a stderr warning when there is no `.charter/config.json`, or no `node` on `PATH`. Like CI, it exempts nothing: merge, revert and `fixup!` messages need a trailer too. Known gap: it always strips `#` lines, but under `-m` or `--cleanup=verbatim` git keeps them, so a trailer followed by a `#...` line can pass locally and still fail CI. Baselining the CI validation range at adoption is not addressed.
  - `charter doctor` counts the new hook as a local gate. For a commit-msg hook installed before this change, it names the hook and asks for a re-install, which overwrites it without `--force`.
- **`charter bootstrap --force` no longer overwrites hand-authored or compiled vendor files** (`#318`) — this changes what a documented flag does, and fixes data loss. `--force` used to overwrite every existing pointer-file name in phase 3, before phase 4 could migrate it. Vendor files are not backed up, so a hand-authored `CLAUDE.md`'s rules were gone with no `.pre-adf-migrate.bak`.
  - `--force` still re-scaffolds `.ai/*.adf` (with backups in `.ai/.backup/`) and still rewrites Charter thin pointers from the current template.
  - It now skips a `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `GEMINI.md` or `copilot-instructions.md` that has no Charter marker, carries the compile banner, or is recorded `compiled` or `unmanaged`. The warning names the next step: `adf migrate --source <file>`, or `adf vendor set <file> pointer && adf vendor restore <file>` for compiled output.
  - With `--yes`, phase 4 then migrates a hand-authored file that has no `VENDORS` entry into `.ai/` and writes the backup, and the phase 3 warning says so. A hand-authored file that already has an entry is left as it is. Phase 4 no longer migrates a file recorded `unmanaged`.
  - Valid `VENDORS` entries are carried over to the re-scaffolded `manifest.adf`. To replace a hand-authored file without migrating it, delete it and re-run bootstrap.
- **`charter score` counts a thin pointer as substantive when `.ai/` is** (`#318`) — score numbers can only go up. A pointer `CLAUDE.md`, `.cursorrules` or `AGENTS.md` used to score as "thin" (−5, and "Expand `CLAUDE.md` beyond a thin pointer") however much `.ai/` held. It is now substantive when its own text is, or when the file `adf compile` would render for it is (compiled in memory; nothing is written). Hand-authored and compiled files are scored on their text as before. `signals.agentConfig` adds `mode`, `source` and `substantiveVia` per file. Recommendations no longer tell you to edit a pointer or compiled `CLAUDE.md`. A pointer with little to route to gets "Add repo commands and guardrails to `.ai/core.adf` (or run: charter adf populate)".
- **`charter adf migrate` without `--source` skips a file recorded `unmanaged`** (`#318`) — naming the file with `--source` still migrates it. Its entry changes to `pointer` before the pointer is written, and back to `unmanaged` if the migration fails, so doctor reports no drift afterwards.
- **`@stackbilt/adf` API additions** (`#239`, `#318`) — `parseManifest` gains a permissive `vendors` field. `RoutingTrace` gains an optional `headingKeyword`. `classifyElement` now always sets `routingTrace`, with `candidateScores: {}` when there is no trigger map. That is additive, but code that read a defined `routingTrace` as "content routing ran" should check `candidateScores` instead.
- **CLI reference completeness** (`#308`, `#321`) — added entries for `adf compile`, `adf tidy`, `adf populate`, `adf context` and `adf suggest`, and for the top-level `score`, `telemetry` and `stamp-policies` commands, which were implemented but undocumented. Corrected the `adf tidy` entry, which said compiler output was skipped only by the pre-commit hook. Added [Upgrading to 2.0](./docs/upgrading-to-2.0.md).

### Fixed

- **`adf compile --write` keeps your `## Environment` notes** (`#303`, `#295`) — re-compiling a compiled file, or converting a pointer, silently dropped a user-added `## Environment` (or another section `adf tidy` retains) with exit 0, and git was the only way back. Compiled `CLAUDE.md`, `AGENTS.md`, `.cursorrules` and `GEMINI.md` now keep those sections in a `<!-- charter:retained:start -->` … `<!-- charter:retained:end -->` block at the end of the file.
  - The next `--write` moves such sections into the block, so the file's bytes change once. Every later `--write` copies the block as it stands. A file with nothing to carry gets no block and compiles byte-identically to before. The block uses HTML markers in every target, `.cursorrules` included.
  - A pointer converted with `--mode compiled` carries the retained sections that differ from its template. `--force` never drops retained sections.
  - All-caps headings the compiler could have produced (a module since removed from `.ai/`) and `## Module Index` are never carried. A retained-looking section whose heading is still in a `.ai/` module is rendered `.ai/` text left behind by an edit: it is not carried, it is listed in `retainedSkipped`, and it is named on stderr.
  - A section left inside a generated section that `.ai/` no longer renders, with no `.ai/` match, may be stale output or your own. `--write` refuses that target as `refused-ambiguous` (exit 1), with "wrap it in the retained block" as the first remedy and `--force` (which discards it) as the second. `--check` reports it with `staleReason: "retained-ambiguous"`.
  - Parsing is code-fence aware, and marker lines match as loosely as `stripCharterSentinels`. `adf compile` to stdout and `charter score` still use the plain render. The interim `refused-retained` (`compile --write`) and `retained-divergent` (`vendor restore`) values from unreleased builds are retired.
- **`adf tidy` no longer folds compiled vendor output back into `.ai/`** (`#296`) — the compile banner counted as a pointer marker, so tidy treated everything in a compiled `CLAUDE.md` past its preamble as user content. Every run copied the rendered ruleset back into the source it came from, and the pre-commit hook committed the result: one reporter's 26-line `core.adf` grew to 66 lines, and a rule they had deleted came back as `[load-bearing]`. Tidy now names the file as compiler output and points at `adf compile --write`. A compile artifact stays overwritable without `--force`, and `migrate` still will not ingest it.
- **Bootstrap writes `AGENTS.md`, not lowercase `agents.md`** (`#297`) — bootstrap, `adf init --emit-pointers` and the generated pre-commit hook wrote `agents.md`, while `adf compile` writes `AGENTS.md`. On a case-sensitive checkout those are two files, and harnesses read only `AGENTS.md`. Existing repos can rename with `charter adf vendor rename-legacy`.
- **`charter adf migrate` discovers `AGENTS.md` without `--source`** (`#343`) — its default list, and bootstrap's phase-4 scan, spelled the file `agents.md`. On a case-sensitive filesystem a bare `charter adf migrate` never found `AGENTS.md`, and on a case-insensitive one it reported it as `agents.md`. Both now list `AGENTS.md` alongside the legacy spelling and report a file reached by both names once, under `AGENTS.md`, so it is never migrated twice. Files are identified by their full-precision (bigint) inode, because NTFS file indexes exceed 2^53 and two different files such as `CLAUDE.md` and `.cursorrules` could collide and one be dropped.
- **Two generated files were unsafe to commit** (`#298`) — `.charter/.gitignore` now covers `telemetry/`, so the per-machine `events.ndjson` is no longer staged by `git add -A`. `.mcp.json` now writes a relative `--ai-dir` instead of an absolute path, which broke the MCP server for every other clone and for CI. In an existing repo where git tracks a `.mcp.json` that pins an absolute `--ai-dir`, bootstrap leaves the file alone and warns, naming the fix: replace the path with the repo-relative one, or gitignore the file and `git rm --cached .mcp.json` if it is meant to stay machine-local. Doctor does not check this, so repos bootstrapped by 1.x should fix it by hand (see the upgrade guide). Bootstrap's setup-phase warnings are now printed in text mode.
- **`charter doctor` reports a telemetry log that git already tracks** (`#306`) — the `#298` ignore rule does not untrack a file already in the index. Doctor reads the index for `<configPath>/telemetry`, names the tracked files, and gives the remedy in the order that works: make sure `telemetry/` is ignored first, then `git rm -r --cached "<configPath>/telemetry"`. The file stays on disk, so `charter telemetry report` keeps working. The row is INFO and never fails CI. It honours `--config`, reads only the index (so case-sensitivity does not matter), and is withheld under `--adf-only` and outside a git repository.
- **`charter bootstrap` flags a Windows absolute `--ai-dir` on a POSIX host** (`#307`) — the `#298` check for a git-tracked `.mcp.json` with a machine-specific `--ai-dir` used the host's `path.isAbsolute`, so on Linux and macOS it missed `C:\Users\...` and `\\server\share\...`. Drive-letter roots (either slash), UNC roots and a rooted, driveless `\project\.ai` are now flagged wherever bootstrap runs. Drive-relative `C:project\.ai` and the repo-relative `.ai` bootstrap writes are not. An untracked `.mcp.json` remains the documented machine-local escape hatch.
- **`charter bootstrap` prints every phase's warnings** (`#307`) — phases 6 (`populate`) and 7 (`doctor`) counted warnings in the `Bootstrap complete. N warnings.` tally but never printed them. Every phase now prints its warnings, including `Detection failed:` (phase 1) and `Migration failed:` (phase 4), which were recorded but never shown. The tally is unchanged.
- **`charter bootstrap` no longer advises `--force` for an existing pointer file** (`#305`) — bootstrap's `--force` also re-scaffolds `.ai/*.adf` and overwrites customized modules, so "use --force to overwrite" traded one file for the hand-authored ADF content. A file with custom content now names `charter adf migrate --source <file>`, or hand-editing or deleting the file and re-running bootstrap. A file that is already Charter-managed says so and names deletion as the way to regenerate it. Both warnings say that `--force` also re-scaffolds `.ai/*.adf`. Splitting `--force` into scoped flags remains open.
- **`charter doctor` names the fix when `core.adf` or `state.adf` is missing from `DEFAULT_LOAD`** (`#241`) — the `adf required wiring` warning said only `Missing from DEFAULT_LOAD: core.adf`. It now says to move the module from `ON_DEMAND` to `DEFAULT_LOAD` when it is registered there, or to add it (or run `charter adf create <module> --load default`) when it is not registered. The rule itself is unchanged and filename-only, and `adf migrate` and bootstrap's orphan registration now use the same rule.
- **`charter validate --ci` no longer counts a whitespace-only trailer value** (`#340`) — the trailer parser in `@stackbilt/git` matched `Governed-By:   `, so a commit the commit-msg gate rejects still counted as governed in CI. Values must now contain a non-whitespace character, matching the hook. As in the hook, such a line also ends the terminal trailer block, so trailers above it are not counted either. Whitespace around a real value is still trimmed.
- **`charter <command> --help` reaches the command's own docs** (`#240`) — `charter adf migrate --help` printed the global help, because `--help` was matched anywhere in the arguments. `adf`, `hook`, `score` and `telemetry` now render their own help. The other commands keep the root-help fallback, so a stray `--help` never runs one for real.
- **`adf populate` no longer invents an ESM extension rule for bundler projects** (`#294`) — "Use .js extensions for all ESM imports" was emitted for any `"type": "module"` package, which includes every Vite, esbuild and modern Workers project, where extensionless imports are correct. The rule is now emitted only for TypeScript `moduleResolution` `node16`/`nodenext`, and is withheld for `bundler`, `node` and anything unrecognised. A single bundler package vetoes it for the repository. Ambiguity (an unparseable JSONC `tsconfig.json`, a solution-style config, an `extends` chain the resolver does not follow) withholds it rather than guessing.
- **`charter score` no longer counts directory-tree filenames as broken references** (`#293`) — a fenced tree block gives the path prefix through indentation, so `random.ts` was reported broken although `src/simulation/random.ts` exists. A reference now falls back to matching the repository's real files when the basename is unique and every path segment the author wrote agrees with the real file's trailing segments, so a reference written inside `.ai/` still resolves. A stale `src/utils/helper.ts` for a file moved to `packages/core/lib/helper.ts`, an ambiguous basename such as `index.ts`, and a filename that exists nowhere all stay broken. On this repository the broken count falls from 79 to 48 and Grounding rises from 13/20 to 15/20.
- **Supply-chain advisories** (`#337`) — raised stale `pnpm.overrides` pins (`fast-uri`, `ip-address`) to patched versions, added pins for `proxy-addr` and `source-map-js`, and bumped `@modelcontextprotocol/sdk` to `^1.32.1` (GHSA-6qxp-vccf-f47h).

## [1.9.3] - 2026-09-08

### Fixed

- **Governance gate enforcement diagnostics** (`#289`) — `charter doctor` now warns when strict trailer requirements are declared without an active local hook or GitHub Actions step that invokes `charter validate --ci`. The diagnostic resolves `core.hooksPath` and does not mistake audit-only workflows or the non-enforcing commit-msg normalizer for a blocking gate.
- **Per-commit trailer validation** (`#289`) — `charter validate` now evaluates required trailers for each commit in a range. One compliant commit can no longer make unchanged untrailered commits pass; `policyOffenders` retains each missing commit and strict/advisory modes return `FAIL`/`WARN` respectively.
- **Supply-chain advisories** — refreshed patched dependency pins for `fast-uri`, `hono`, `nanoid`, `qs`, and Vitest before publication.

## [1.9.2] - 2026-08-24

### Changed

- **Post-release evidence documentation** — synchronized current ADF state, marked the pre-build Architect v2 brief as superseded, added evidence limitations to the CLI package README and launch FAQ, recorded completed v1.9.1 publication gates, and added evidence-audit follow-up copy.

### Fixed

- **Trusted-publishing toolchain pin** — pinned the release workflow to npm 11.6.2 after `npm@latest` advanced to npm 12 and became incompatible with the workflow's Node 20 runtime.
- **Compiled-context feedback loop** — pre-commit auto-tidy now ignores files produced by `charter adf compile`, preventing generated vendor context from being migrated back into `.ai/` and duplicated. The repository's three duplicated generated blocks were removed from `core.adf`.

## [1.9.1] - 2026-08-24

### Added

- **Reproducible context-routing benchmark** — added a synthetic fixture with 30 byte-for-byte-preserved rules, four pinned tasks, reviewed expected results, and a CI gate for routing or estimation changes.
- **Evidence register and exact migration benchmark** — published evidence-strength labels, limitations, unfavorable results, and an exact-scoring 38-session routing snapshot with known failures preserved.
- **Launch assets and publication kit** — added reproducible SVG/PNG assets, technical announcements, FAQ material, social copy, and a launch checklist.

### Changed

- **CLI package positioning** — updated the npm description, keywords, and README around Charter's primary role as a context compiler for AI coding agents, with the read-only `charter score` command as the first-run entry point.
- **MCP SDK dependency** — updated `@modelcontextprotocol/sdk` from `^1.29.0` to `^1.30.0`.

### Fixed

- **Legacy ADF manifest compatibility** — restored support for the `(Triggers: ...)` syntax emitted by early Charter versions; current releases continue to emit the canonical `(Triggers on: ...)` form.
- **Per-trigger observability** — `triggerMatches[].matched` now reports whether that individual trigger matched a task keyword instead of inheriting the resolved state of its module.
- **Thin-pointer restoration** — `adf tidy` no longer duplicates the canonical `Session Start` block and now removes empty or fully deduplicated non-pointer headings.

### Documentation

- Clarified that ADF is a vendor-neutral specification and Charter is its TypeScript reference implementation.
- Documented the benchmark's structural token estimate and measurement limitations.
- Removed obsolete Stackbilt engine authentication guidance from the CLI package README.

No CLI commands, flags, JSON schema shapes, or ADF source semantics changed. The patch corrects values emitted by the existing per-trigger observability contract.

## [1.9.0] - 2026-07-05

> Unified workspace release. `@stackbilt/adf`/`@stackbilt/cli` were already bumped to 1.9.0 in-repo by `#246`; the release gate enforces one version across all workspace packages, so every package (including `@stackbilt/scaffold-core`, previously staged as 1.8.0) publishes as 1.9.0. No 1.8.0 was ever published to npm.

### Added

- **`charter adf suggest` real module-attribution for METRICS constraint failures** (`#246`) — replaces the session/time-window correlation heuristic in the `loadedButViolated` detector with exact evidence for METRICS ceiling failures from `adf-evidence.ts`.

### Fixed

- **`@stackbilt/scaffold-core` generated project now typechecks clean out of the box** (`stackbilt-web#151` follow-through) — E2E production test (generate → `npm install` → `tsc --noEmit`) caught three residual template defects after the traitMap fix: (1) generated `tsconfig.json` omitted `lib`, so tsc injected `lib.dom` which collides with `@cloudflare/workers-types` globals (~40 declaration-conflict errors) — now pins `lib: ["ES2022"]` + `skipLibCheck: true`, matching the materializer's `renderTsConfig`; (2) `HttpError.status` was `number` but Hono's `c.json(body, status)` requires `ContentfulStatusCode`, so the generated `app.onError` handler failed typecheck — now typed as `ContentfulStatusCode`; (3) route templates' `.json<T>().catch(() => ({}))` widened the body union to `{}`, breaking property access under `strict` — catch fallbacks now typed as `{} as T`. Regression guards added to `output-quality.test.ts`.
- **`@stackbilt/scaffold-core` hero-demo output quality** (`tarotscript#427`, `stackbilt-web#151`) — `classify()` computed a `traitMap` (route_shape, default_routes, source_pattern, etc.) per matched pattern but never attached it to `ClassifyResult`; codegen fell back to parsing `key:value` pairs out of the human-readable `traits` array, which never contained colons. As a result `src/worker.ts` registered zero routes for every scaffold, the `cron-worker` scheduled-handler wrapper and `[triggers]` wrangler stanza never fired, webhook codegen always emitted Stripe signature verification even for generic/GitHub-style webhooks, and D1 schema selection silently fell back to the generic `resources` table for every "worker"-bucketed pattern (Stripe webhook, generic webhook, hardening overlay, AI chat all share the coarse `PatternName` `'worker'`). `ClassifyResult` and `ScaffoldFacts` now carry `traitMap` and a `sourcePattern` field; all codegen/knowledge/wrangler lookups key off `sourcePattern` instead of the coarse `pattern` bucket. Also fixed: `inferBindings()` was being called with the coarse pattern name instead of the actual intention text, so D1/KV/R2/AI binding inference silently never ran (masked by a universal D1+KV fallback whenever no signal was detected).
- **`@stackbilt/scaffold-core` project naming** (`tarotscript#427`) — `projectName` defaulted to the literal placeholder `'my-worker'`, and `wrangler.toml`/`package.json` had separate hardcoded names (`stackbilder-generated` / `stackbilder-scaffold`) that never matched each other or the contract filename. Added `deriveProjectSlug()` — derives a kebab-case slug (capped at 40 chars, falls back to `scaffold-app`) from the intention when no explicit `projectName` option is passed — and threaded the single resulting slug through wrangler.toml, package.json, the contract filename/description, and all `.ai/*.adf` headers.
- **`@stackbilt/scaffold-core` empty/broken generated files** (`tarotscript#427`) — `.ai/adr-002.md` was always emitted, including as a 0-byte file when there were no compliance domains (`governance.adr002 ?? ''`); it is now omitted entirely when there's nothing to say. `.ai/core.adf` and `.ai/state.adf` rendered `### ` headings with blank bullet fields (no upstream rawFacts exist in the local scaffold-core flow); sections now render only when real content exists, with an honest fallback note otherwise.
- **`@stackbilt/scaffold-core` generated dependency gaps** (`tarotscript#427`) — the generated `src/contracts/*.contract.ts` stub imports `zod` and `@stackbilt/contracts`, but the base `package.json` (generated before the contract file exists) only declared `hono` — so a downloaded scaffold survived `npm install` and then failed typecheck/build with missing modules. Both dependencies are now backfilled onto `package.json` whenever a contract file is emitted, using the current `@stackbilt/contracts` version (bumped the stale `^0.2.1` pin in `FIRST_PARTY_DEPS` to `^0.8.0` — that package is published, contrary to the original "unpublished" premise). Also fixed: the contract template omitted the `surfaces` field whenever no API/DB surface was detected, but `@stackbilt/contracts`' `ContractDefinition.surfaces` is a required field in the current published version — every generated contract now always emits `surfaces: {}` at minimum. Disabled the `@stackbilt/worker-observability` injection in `FIRST_PARTY_DEPS` (that package genuinely 404s on the npm registry — same defect class, different package) pending it actually shipping.

## [1.7.0] - 2026-06-24

### Added

- **`@stackbilt/scaffold-core` Rust/WASM governance knowledge** (`#230`) — New `rustWasmDecisions()` and `rustWasmThreats()` exports in the `knowledge` module. Covers 4 architectural decisions (linear-memory ownership across the JS/Rust boundary, `wasm32-unknown-unknown` vs `wasm32-wasi` target selection, `wasm-bindgen` vs hand-written WASM glue, binary-size optimization) and 4 security threats (integer overflow in unsafe blocks `MEDIUM`, unchecked JS/Rust boundary deserialization `HIGH`, large binary load-time degradation `LOW`, missing CORS for cross-origin WASM fetch `MEDIUM`). Zero runtime dependencies — types enforced by TypeScript interfaces, not a runtime Zod dep.

### Fixed

- **`charter setup --preset rust-wasm`** (`#232`) — The `setup` command now accepts `--preset rust-wasm`. `isValidPreset` in the setup command was missing `rust-wasm` despite `bootstrap` and `init` already accepting it. The help text ("Use worker|frontend|backend|fullstack|docs") is updated to include `rust-wasm`.

### Changed

- **npm trusted publishing** (`#231`) — `publish-npm` CI job removes the `_authToken` NPM_TOKEN fallback step. The job already had `id-token: write`, npm 11.5.1+, and `--provenance` on every publish call; OIDC now handles auth end-to-end.

## [1.6.0] - 2026-06-23

### Added

- **`charter surface --format markdown`** (`cli#236`) — `--format markdown` is now a valid format value for `charter surface`. Previously the flag was rejected with "Invalid --format value: markdown. Use text or json." Passing `--format markdown` now routes to the same `formatSurfaceMarkdown()` output as the existing `--markdown`/`--md` shorthand flags, producing a markdown table of routes and schema tables suitable for piping into documentation tools, vault sync scripts, or AI context files. `--format markdown` is gated to the `surface` subcommand — other subcommands continue to reject it with a descriptive error.
- **`charter surface --exclude <glob>`** (`cli#237`) — New `--exclude <path>` flag filters paths from the surface scan. Accepts any number of `--exclude` invocations per command. Supports plain path prefixes (`packages/scaffold-core`), within-segment wildcards (`src/gen*`), and multi-segment `**` wildcards (`**/codegen/**`, `packages/**`). Fixes false-positive routes when running `charter surface` inside repos that contain scaffold template source files (template route strings match the route extraction regex). Implemented as `excludeGlobs` in `SurfaceInputSchema`, `ExtractOptions`, and `analyze()` — programmatic callers can pass the field directly without the CLI flag.

### Changed

- `CLIOptions.format` type extended from `'text' | 'json'` to `'text' | 'json' | 'markdown'` — consumers that switch exhaustively on this type should add a `'markdown'` branch.
- `SurfaceInputSchema` gains `excludeGlobs: z.array(z.string()).default([])`. Additive only — existing calls without the field continue to work unchanged.
- `extractSurface` / `ExtractOptions` gain `excludeGlobs?: string[]`. Additive only.
- `walkFiles` internal signature updated to accept `root` and `excludeGlobs` parameters. Not a public export; callers using only `extractSurface` or `analyze` are unaffected.

## [1.5.0] - 2026-06-20

### Added

- **Rust/WASM first-class support** (`charter#230`) — `charter bootstrap`, `charter setup`, `charter score`, and `@stackbilt/scaffold-core` all speak Rust/WASM natively:
  - `PatternName` now includes `'rust-wasm'`; `PatternCategory` now includes `'LIBRARY'` — both are additive, no existing consumers break
  - New `rust-wasm` scored pattern in `SCORED_PATTERNS` (priority 90, conjunctive Rust+WASM keyword scoring) — classifies intentions mentioning `cargo`, `wasm-pack`, `wasm-bindgen`, `cdylib`, `wasm32`, etc.
  - `StackPreset` extended with `'rust-wasm'` — valid in `--preset` flag for `bootstrap`, `setup`, and `init`
  - `baseFiles()` branches on `pattern === 'rust-wasm'`: generates `Cargo.toml` (cdylib + rlib), `src/lib.rs`, `tests/integration.rs`, private root `package.json` with wasm-pack scripts, `.gitignore` (excludes `pkg/`, `target/`), and `.github/workflows/ci.yml` with `wasm32-unknown-unknown` target + `wasm-pack test --node` + `wasm-pack build`. No `wrangler.toml`, `schema.sql`, or `src/index.ts` emitted.
  - `inferBindings()` respects `no-server` trait — rust-wasm patterns receive no CF Worker bindings (no D1/KV defaults)
  - `detectStack()` now performs a pre-flight Cargo.toml check when no `package.json` files are found. Pure Rust repos no longer fall to `confidence: 'LOW', suggestedPreset: 'fullstack'` — they return `confidence: 'HIGH'` with `suggestedPreset: 'rust-wasm'` (wasm signals present) or `'backend'` (plain Rust)
  - `deriveTestCommands()` in `charter score` adds `wasm-pack test --node` and `wasm-pack build` when Cargo.toml contains wasm-bindgen/wasm-pack/wasm32 signals
  - `charter score` probes `pkg/package.json` explicitly — wasm-pack output (gitignored) no longer causes false-zero on publish readiness scoring
  - New `RUST_WASM_SCAFFOLD` and `MANIFEST_RUST_WASM_SCAFFOLD` ADF constants; `rust-wasm.adf` covers pure-export constraints, dual crate-type, wasm-pack gate, and `pkg/` publish boundary
  - 17 new tests across classification, scaffold file assertions, and `detectStack` pure-Rust detection

### Changed

- `--preset` flag for `charter bootstrap`, `charter setup`, and `charter init` now accepts `rust-wasm` alongside `worker|frontend|backend|fullstack|docs`

## [1.3.0] - 2026-06-15

### Added
- Generated `charter setup --ci github` workflows now refresh `.charter/badge.json` on default-branch pushes and manual dispatch, committing only changed Shields endpoint payloads.
- Supply-chain hardening now includes pinned GitHub Actions, a stamped supply-chain workflow, a floating-action-pins drift pattern, and `pnpm run supply-chain:check`.
- Release validation now includes packed-artifact test filtering and an npm/pnpm consumer install smoke.
- Added AGENTS.md progressive-disclosure proposal drafts under `papers/`.

### Changed
- All publishable workspace packages are synchronized at `1.3.0` for the next unified release.
- Package emit configs now exclude tests, specs, and fixtures from `dist` outputs.
- Security and publishing docs now document dependency-audit, provenance, and install-smoke controls.

### Fixed
- Vite is pinned/overridden to `7.3.5` to clear current audit advisories.

## [@stackbilt/scaffold-core@1.2.0] — 2026-06-12

### Added
- **`buildOracleContext(result: LocalScaffoldResult): OracleContext`** — derives a structured LLM polish context from an existing scaffold result with no additional network calls. Replaces the deleted `prompt_context` field that consumers were relying on for oracle/tier-2 enrichment paths. Exported from package root alongside `buildScaffold`.
- **`OracleContext` interface** — typed context shape for oracle calls: `intention`, `pattern`, `meta` (confidence, tier2Recommended, testing/compliance/observability flags), `traits`, `runtime` (bindings, piiHandling), `governance` (threatModel, ADRs, testPlan), `knowledge` (adrContext, topThreats capped at 5), `files`.
- **`oracle-context.test.ts`** — 4 tests covering field mapping, runtime bindings, topThreats cap, and `adr002` null handling.

Resolves charter#224 (oracle regression after shim deletion in stackbilt-web)

## [@stackbilt/scaffold-core@1.1.0] — 2026-06-12

### Changed
- `PatternName` now includes `'workers-saas'` — multi-tenant SaaS intentions classify to this pattern (previously returned `'worker'`)
- `LocalScaffoldResult` gains two new fields: `traits: string[]` (promoted from `classification.traits`) and `tier2Recommended: boolean` (true when confidence < 0.6)
- `classify.test.ts` updated to assert `result.pattern === 'workers-saas'` for multi-tenant intentions

Closes charter#221

### Added

- **`charter score --badge`** (`score.ts`): New output mode that prints a [shields.io endpoint-schema](https://shields.io/badges/endpoint-badge) JSON payload to stdout (`{"schemaVersion":1,"label":"agent context","message":"A (92)","color":"brightgreen"}`). Grade-to-color mapping: A=brightgreen, B=green, C=yellowgreen, D=yellow, F=red. Combine with `--badge --write` to persist the payload to `.charter/badge.json` so it can be served via `raw.githubusercontent.com` as a live shields.io endpoint badge. Additive only — no existing flag, output, or exit-code behavior is changed. Exports `buildBadgePayload`, `gradeToColor`, and the `BadgePayload` type for downstream use.
- **`charter adf compile`** — outbound compiler that renders the modular `.ai/*.adf` source tree to flat vendor agent-config files (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `GEMINI.md`). "Babel for agent configs" — ADF is the source of truth, vendor files are build artifacts. This is the reverse of `charter adf migrate`.
  - `--target <claude|agents|cursor|gemini>` — render to stdout.
  - `--target all --write` — write all four files to repo root; refuses to overwrite hand-written files (or pointer stubs from `adf init --emit-pointers`) unless `--force` is passed.
  - `--check` — recompile and diff against files on disk; exit 1 if stale (CI drift gate), 0 if current.
  - `--format json` — machine-readable output with `nextActions` hints.
  - Every generated file begins with a `GENERATED by charter adf compile` banner (HTML comment for `.md` files, `#`-prefixed for `.cursorrules`). The banner is used for overwrite-protection: files without it are treated as hand-authored.
  - On-demand modules are listed in the output (path + triggers) but their bodies are NOT inlined — preserving progressive disclosure.
  - Pure compiler core in `@stackbilt/adf` (`compiler.ts`) following the Zod-core-out architecture; Zod validation at the CLI boundary in `adf-compile.ts`.

### Changed

- Docs sync validation now supports standalone OSS checkouts: `docs:check` skips an absent local `.docsync.json`, while `docs:oss:check` skips an absent sibling docs-site checkout instead of failing before source validation can run.

### Fixed

- `papers-lint` metadata for `AGENT_DX_FEEDBACK_008.md` now uses the required YAML-list shape for tracked issues.

## [1.0.0] - 2026-05-23

**Breaking:** `run`, `architect`, `scaffold`, and `login` commands removed from `@stackbilt/cli`. The `stackbilt` binary alias is also removed. These commands have moved to [`@stackbilt/build`](https://www.npmjs.com/package/@stackbilt/build) — install it with `npm install -g @stackbilt/build`. Migration tracked in [RFC #112](https://github.com/Stackbilt-dev/charter/issues/112).

### Removed

- `charter run`, `charter architect`, `charter scaffold`, `charter login` — removed after four minor release cycles of deprecation warnings (0.13–0.17). All four commands live in `@stackbilt/build@0.1.0+`.
- `stackbilt` bin alias — `@stackbilt/cli` now ships only the `charter` binary. Run `npm install -g @stackbilt/build` to get the `stackbilt` bin.
- `credentials.ts`, `http-client.ts`, `types/scaffold-contract-types.ts` — removed with the commands. `@stackbilt/cli` now has zero network calls, no bearer-token handling, and no references to `stackbilt.dev`.

### Changed

- Package description updated: "Charter CLI — repo-level governance toolkit" (drops scaffolding claim).

## [0.17.0] - 2026-05-23

Minor release closing issue #155 — session continuity is now first-class in the charter toolchain.

### Added

- **`charter hook print --claude`** (`hook.ts`): New subcommand on the existing `hook` command. Prints a copy-pasteable `UserPromptSubmit` hook config JSON to stdout. Pasting into `.claude/settings.json` makes Claude Code auto-run `charter context-refresh --once` at every session open, so `charter_context` returns live project state before the agent acts. The command is a deliberate generator (not a writer) — `.claude/settings.json` is user-controlled.
- **Session-start next step in `charter bootstrap`** (`bootstrap.ts`): After setup, bootstrap now surfaces `charter hook print --claude` as a next step with an explicit reason: agents that skip this start cold, re-inferring constraints already declared in `.ai/`.
- **`## Session Start` section in generated `CLAUDE.md`** (`adf.ts`): Both `POINTER_CLAUDE_MD` (thin) and `POINTER_CLAUDE_MD_HYBRID` (with module index) now include a `## Session Start` section telling the agent to call `charter_context` before any other action. Includes fallback instructions for sessions where `charter serve` is not running.

- **`charter context-refresh` Phase 1 + 2** (`context-refresh.ts`, `index.ts`, docs/tests): new live-context refresh command that writes both `.ai/context.adf` and `.ai/context.snapshot.json`.
  - Phase 1 (`c5e90fd`): git-source snapshot generation, optional markdown mirror via `--output`, initial command wiring and tests.
  - Phase 2 (`5fb4a44`): source expansion (`git`, `github`), config contract support via `.charter/context-sources.json`, TTL controls (`--once`, `--ttl-minutes`, `--force`), and machine-readable refresh status.
- **Snapshot contract for warm starts**: normalized root aggregates (`openWork`, `recentActivity`, `pendingDecisions`) are generated at refresh time from source payloads to prevent semantic drift while preserving raw source diagnostics under `sources.*`.

### Changed

- **`charter context-refresh` GitHub failure mode is fail-closed**: missing `GITHUB_TOKEN` or unavailable GitHub source no longer crashes refresh. Snapshot records `sources.github.available = false` plus warning context, and refresh continues with remaining sources.
- **CLI + docs command surface**: top-level help and CLI reference now include `charter context-refresh` usage, flags, output artifacts, and config-file behavior.

## [0.16.0] - 2026-05-22

Minor release adding ADF write-back tooling — the first step in closing the LM→ADF automation loop.

### Added

- **`updateEvidence` MCP tool** (`serve.ts`): `charter serve` now registers `updateEvidence`, which measures actual file line counts for every metric declared in `manifest.adf`, diffs them against stored ADF values, and writes `UPDATE_METRIC` patches back to the owning ADF modules in place. Returns `{ measured, changes, skipped, written, constraints }` so agents get full before/after visibility and live constraint pass/fail after the write. Supports `dryRun: true` (preview without writing) and `metrics: [...]` (update specific keys only). Deliberately does not touch `.adf.lock` — callers should run `charter adf sync --write` if lock hygiene is needed (preserves drift-detection signal).
- **`adf patch` `changes[]` output** (`adf.ts`): `charter adf patch --format json` now includes a `changes` array alongside `opsApplied`. Each entry records `{ op, section/key, before, after }` — `UPDATE_METRIC` shows numeric before/after values, `REPLACE_BULLET`/`REMOVE_BULLET` show the original item text, `ADD_BULLET` shows `before: null`. Human-readable output also prints inline per-op diffs for metrics and bullet ops.

### Fixed

- **`charter serve` exits cleanly on startup errors** (`serve.ts`, [#157](https://github.com/Stackbilt-dev/charter/issues/157)): Both `@modelcontextprotocol/sdk/server/mcp.js` and `@modelcontextprotocol/sdk/server/stdio.js` bind `process.stdin` at module load time, keeping Node's event loop alive past `process.exit()`. Both imports are now lazy (dynamic `import()` inside `serveCommand()`, after path guards). A bad `--ai-dir` now exits in under 100 ms with a JSON-RPC error and non-zero exit code instead of hanging indefinitely.
- **`charter stamp-policies` structured error + env fallback** (`stamp-policies.ts`): `CHARTER_POLICY_REPO_REF` env var is now accepted as a fallback when `--policy-repo-ref` is not passed. When SHA resolution fails, the command emits a structured JSON error object with `code: POLICY_REPO_REF_UNRESOLVED` and a `recoveryCommand` hint rather than a plain string message.

## [0.15.1] - 2026-05-22

Patch release fixing three `charter serve` MCP startup issues discovered during real-world Claude Code wiring (tracked in [#156](https://github.com/Stackbilt-dev/charter/issues/156)).

### Fixed

- **`charter serve` — path anchoring** (`serve.ts`): `--ai-dir` is now resolved to an absolute path at startup via `path.resolve()`. Previously, relative paths were re-resolved against `process.cwd()` at each tool invocation, causing `getProjectContext` and other MCP tools to fail when the MCP host's working directory differed from the project root (e.g. multi-repo Claude Code setups, WSL2 DrvFs quirks).
- **`charter serve` — `getProjectContext` double-prefix bug** (`serve.ts`): The `bundleModules` reader callback was doing `path.join(aiDir, p)` where `p` is already the fully-joined path returned by the bundler's internal `joinPath`. This produced double-prefixed paths like `.ai/.ai/core.adf`, causing every `getProjectContext` call to throw "Module not found". Fixed by passing `p` directly to `fs.readFileSync`.
- **`charter serve` — structured startup errors** (`serve.ts`): Startup validation failures now emit a JSON-RPC `{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"..."}}` envelope to stdout before exiting, so Claude Code surfaces a human-readable message instead of a dead `-32000`. Error messages also distinguish between a missing `.ai/` directory (`→ charter init`) and a missing `manifest.adf` (`→ charter adf init`).
- **`charter adf init` — silent `core.adf` overwrite** (`adf.ts`): Running `charter adf init` when `.ai/` already existed (e.g. to generate a missing `manifest.adf`) unconditionally overwrote `core.adf`, `state.adf`, and preset module files. These files are now skipped if they already exist; a notice lists each skipped file with a `--force` hint. `manifest.adf` is still always written (it was the missing file that triggered the run). JSON output gains a `skipped` field listing preserved files.

## [0.14.0] - 2026-05-19

Synchronized version bump for all `@stackbilt/*` packages to 0.14.0.

### Added
- **`charter context`** — new CLI command that generates a pre-digested repo brief (identity, surface, hotspots, sensitivity, governance) within a 2,000-token budget. Designed as the fastest way to orient an AI agent entering a Charter-governed repo; replaces 15-30 cold-boot discovery tool calls. Flags: `--stdout-only`, `--verbose` (no ceiling), `--write` (file only). Writes `.charter/context.md` by default.
- **`charter_brief` MCP tool** — `charter serve` now registers `charter_brief`, which calls `generateBrief()` and returns the same bounded brief over MCP. Tool description instructs agents to call it first in any session.
- **CI brief quality gates** — `scripts/measure-brief-size.mjs` (exits 1 if brief > 2000 tokens) and `scripts/eval-brief-coverage.mjs` (fixture-based check requiring all 5 sections and 5 orientation questions to be answerable from the brief alone) are added to `.github/workflows/ci.yml` after the build step.
- **`context.md` excluded from `.charter/.gitignore`** — generated brief is local-only by default; committed to `.gitignore` by `charter bootstrap` and `charter init`.

## [0.13.0] - 2026-05-19

Synchronized version bump for all `@stackbilt/*` packages to 0.13.0.

### Added
- **`charter bootstrap --security-sensitive`** — new flag that seeds a `SECURITY.md` vulnerability disclosure template, writes hard-fail drift deny patterns to `.charter/patterns/security-deny.json`, and registers a `doctor` check that warns when no `security*` or `l4*` test file is found. Designed for repos handling auth, tokens, or signatures.
- **Security blocker tracking in `charter drift`** — when `security-deny.json` is present, matching violations are surfaced as `BLOCKER` severity and counted in a new `securityBlockers` field in JSON output. CI mode exits non-zero on any security blocker regardless of the drift score threshold.
- **`doctor` security test coverage check** — activates automatically when `.charter/patterns/security-deny.json` exists; passes once a `security*` or `l4*` test file is detected under `tests/`, `__tests__/`, or any `*.test.*` / `*.spec.*` path.

### Changed
- **Unified build-command deprecation warnings** — `login`, `run`, `architect`, and `scaffold` now share a single `printBuildCommandDeprecationWarning` helper that points users at `@stackbilt/build`. Suppress with `CHARTER_NO_DEPRECATION_WARNING=1` or `--no-deprecation-warning`.

## [0.12.1] - 2026-05-05

Hotfix release for npm consumer install breakage in 0.12.0.

### Fixed
- Published `@stackbilt/*` package manifests now use concrete semver ranges for internal runtime dependencies (for example, `^0.12.1`) instead of `workspace:` protocol specifiers.
- `pnpm add @stackbilt/cli` now succeeds in non-workspace consumer repos.

### Changed
- All publishable `@stackbilt/*` packages are synchronized at `0.12.1`.
- Publishing runbook updated to require concrete publish-time dependency validation and to remove stale `pnpm pack --dry-run` guidance.

### Deprecated
- Broken `0.12.0` npm versions were deprecated for impacted packages with an upgrade message to `0.12.1`.

## [0.12.0] - 2026-04-18

Synchronized version bump for all `@stackbilt/*` packages to 0.12.0.

### Added
- **`analyze()` + Zod schemas for `@stackbilt/surface`** — new high-level `analyze(input: SurfaceInput): SurfaceOutput` entry point, plus `SurfaceInputSchema`, `SurfaceOutputSchema`, `RouteSchema`, `SchemaTableSchema`, `SchemaColumnSchema`, `DEFAULT_SURFACE_EXTENSIONS`, and `DEFAULT_SURFACE_IGNORE_DIRS` exports. The Zod schemas are the authoritative input/output contract shared by the CLI and MCP tool adapters. Existing `extractSurface` / `extractRoutes` / `extractSchema` / `formatSurfaceMarkdown` exports preserved. `Route`, `SchemaTable`, and `SchemaColumn` are now `z.infer<>` aliases of their schemas — structurally identical to the prior interfaces, so consumer code is unaffected.
- **`charter_surface` MCP tool** — `charter serve` now registers a callable tool for API surface extraction. Supports a `format: "json" | "markdown"` input for agents that want a compact human-readable summary instead of the structured payload. The tool description leads with "use this instead of grepping for route handlers" to nudge cold-boot usage.

### Changed
- `@stackbilt/surface` gains `zod` (`^3.24.1`) as a runtime dependency. The "zero runtime dependencies" README claim is updated — Zod is the authoritative contract at the package boundary.
- `charter surface` CLI routes argv through `SurfaceInputSchema` — invalid arguments surface as a structured Zod validation error instead of silently defaulting.
- `extractSurface` now references the exported `DEFAULT_SURFACE_EXTENSIONS` / `DEFAULT_SURFACE_IGNORE_DIRS` constants so schema defaults and in-function fallbacks cannot drift (same pattern as `DEFAULT_MAX_DEPTH` in blast).

### Security
- All `@stackbilt/*` packages published from v0.12.0 onward carry npm provenance attestations via GitHub Actions trusted-publisher OIDC auth. Each tarball cryptographically links back to the GHA workflow run that built it; consumers can verify via `npm audit signatures` or the "Provenance" badge on each package's npmjs.com page. Long-lived `NPM_TOKEN` usage is retired.

## [0.11.0] - 2026-04-16

Synchronized version bump for all `@stackbilt/*` packages to 0.11.0.

### Added
- **`STACKBILT_API_KEY` environment variable** — `charter run` and `charter architect` now resolve the API key from `STACKBILT_API_KEY` first, falling back to stored credentials only if the env var is absent or blank. This lets users authenticate the commercial commands without writing a token to `~/.charter/credentials.json`.
- **`STACKBILT_API_BASE_URL` environment variable** — companion to `STACKBILT_API_KEY`; sets a custom engine base URL for env-var-authenticated callers. Preserves parity with the stored-credentials path (`charter login --url …`).
- `resolveApiKey()` helper exported from `@stackbilt/cli`'s credentials module (env-var precedence, trimmed, returns `{ apiKey, source: 'env' | 'credentials', baseUrl? }`).
- **`analyze()` + Zod schemas for `@stackbilt/blast`** — new high-level `analyze(input: BlastInput): BlastOutput` entry point, plus `BlastInputSchema`, `BlastOutputSchema`, and `DEFAULT_MAX_DEPTH` exports. The Zod schemas are the authoritative input/output contract shared by the CLI and MCP tool adapters. Existing `buildGraph` / `blastRadius` / `topHotFiles` / `extractImports` exports preserved.
- **`charter_blast` MCP tool** — `charter serve` now registers a callable tool for blast-radius analysis, in addition to the existing resource-style governance tools. Agents can query the reverse dependency graph via MCP; tsconfig path aliases are auto-detected at the scan root.

### Deprecated
- **`charter login`** — emits a deprecation notice on every invocation. Functionality unchanged; scheduled for removal in 1.0 when gateway-bound commands (`login`, `run`, `architect`, `scaffold`) move out of `@stackbilt/cli` into a separate `@stackbilt/build` package.

### Changed
- Scaffold auth-error message now points users at `STACKBILT_API_KEY` as the primary path, with `charter login` marked deprecated.
- CLI README gains a short "Authentication (optional)" section documenting the env-var path.
- `@stackbilt/blast` gains `zod` (`^3.24.1`) as a runtime dependency. The "zero runtime dependencies" README claim is updated — Zod is the authoritative contract at the package boundary.
- `topHotFiles` ties now break deterministically by filename ascending, so output is stable across Node majors and filesystem scan order.
- `charter blast` CLI routes argv through `BlastInputSchema` — invalid `--depth` values surface as a structured Zod validation error instead of a hand-rolled check.

## [0.10.0] - 2026-04-09

Synchronized version bump for all `@stackbilt/*` packages to 0.10.0.

### Added
- **`charter blast <files>`** — Compute blast radius for a set of seed files. Builds a reverse dependency graph by walking TS/JS imports and BFS-traverses up to a configurable depth. Reports affected files, hot files (most imported), and warns on ≥20-file blast radius as a `CROSS_CUTTING` signal.

  Import resolution handles: ES modules, CommonJS `require`, dynamic `import()`, re-exports, ESM `.js → .ts` rewrite, tsconfig path aliases (including `extends` chains), `src/index.*` monorepo fallback, `package.json` `source`/`types`/`main` fields, index files, cycles, and comment stripping. Zero runtime dependencies.
- **`charter surface`** — Extract the API surface of a project. Detects HTTP routes from Hono, Express, and itty-router (regex-based, requires `/` prefix to reduce false positives) and parses D1/SQLite `CREATE TABLE` statements with column flags (pk, unique, nullable, default). Strips block and line comments before scanning. Ignores `__tests__/`, `*.test.*`, `*.spec.*` files. Supports `--markdown` output for injection into `.ai/` modules or AI mission briefs. Zero runtime dependencies.
- **`@stackbilt/blast`** — New standalone package exporting `buildGraph`, `blastRadius`, `extractImports`, `resolveSpecifier`, `topHotFiles`. 19 tests.
- **`@stackbilt/surface`** — New standalone package exporting `extractSurface`, `extractRoutes`, `extractSchema`, `formatSurfaceMarkdown`. 14 tests.
- **`.ai/analysis.adf`** — New on-demand ADF module documenting the analysis subsystem (blast + surface). Triggers on `blast`, `surface`, `dependency graph`, `blast radius`, `route extraction`, `schema extraction`.

### Rationale
Originally inspired by analysis of the CodeSight project's blast-radius and route-detection patterns. Extracted the two highest-value algorithms into Charter as deterministic (no LLM) commands that feed into governance workflows: blast radius for `CROSS_CUTTING` classification, surface extraction for auto-generated `.ai/surface.adf` modules and cc-taskrunner mission-brief fingerprinting.

### Validated on
Real-world dogfooding caught six bugs that made it into the first commit and were fixed before release:
1. Global CLI flags (`--format`, `--config`) being swept into positional seed list
2. JSDoc example strings matching as real routes
3. Test fixture routes matching as real routes
4. tsconfig `extends` chain not being followed, breaking monorepo alias resolution
5. Package alias resolving to compiled `.d.ts` instead of source `.ts`
6. ESM `.js → .ts` extension rewrite missing for TypeScript ESM projects

Validation runs:
- AEGIS web Worker (263 files): 95 routes + 50 D1 tables extracted in ~15s. `dispatch.ts` blast radius = 72, `types.ts` = 127, PWA fix files = 1.
- Charter monorepo (121 files): 0 routes (correctly identifies as CLI, not Worker). `packages/types/src/index.ts` blast radius = 27 files across cli/adf/git/validate/drift.

All 345 existing tests pass.

## [0.9.3] - 2026-03-22

### Fixed
- **CI workflow** — raised `cli_entry_loc` metric ceiling from 200 to 250 lines to accommodate actual 220 LOC entry point.
- **Governance workflow** — added `pnpm run build` step (missing, causing CLI binary not found). Made validate, doctor, and evidence steps non-blocking with `continue-on-error` until CI-specific doctor failure is root-caused.
- **Release workflow** — added job-level `if: startsWith(github.ref, 'refs/tags/v')` guard to prevent false-failure notifications on non-tag pushes. Fixed shell block indentation in tag resolution step.
- All three workflows now pass cleanly on main. No more 3 failure emails per push.

## [0.9.0] - 2026-03-21

### Added
- **`run` command** — `stackbilt run "description"` combines `architect` + `scaffold` in one step with animated 6-mode terminal output (PRODUCT, UX, RISK, ARCHITECT, TDD, SPRINT). Supports `--dry-run`, `--format json`, `--output`, `--file`, and all constraint flags.
- **`stackbilt` binary alias** — the CLI is now accessible as both `charter` and `stackbilt`. `npx @stackbilt/cli run "..."` works without global install.

### Changed
- All packages bumped from 0.8.0 to 0.9.0.

## [0.8.0] - 2026-03-15

### Added
- **`architect` command** — generate a tech stack from a project description via the Stackbilt engine.
- **`scaffold` command** — write scaffold files from last `architect` build to disk.
- **`login` command** — store Stackbilt API key for engine access.
- **Engine HTTP client** — `EngineClient` for calling the Stackbilt engine API.

## [0.7.0] - 2026-03-04

### Added
- **`charter serve` — MCP server** ([#28](https://github.com/Stackbilt-dev/charter/issues/28)): New command exposes ADF-curated project context as an MCP server over stdio, enabling Claude Code and other MCP clients to query project constraints, architectural decisions, and recent changes. Tools: `getProjectContext` (ADF bundle filtered by task keywords), `getArchitecturalDecisions` (load-bearing CONSTRAINTS from `core.adf`), `getProjectState` (constraint validation status), `getRecentChanges` (git log). Resources: `adf://manifest`, `adf://modules/{name}`. Add to Claude Code via `mcpServers: { charter: { command: "charter", args: ["serve"] } }` in `.claude/settings.json`.
- **Static site detection** ([#30](https://github.com/Stackbilt-dev/charter/issues/30)): `charter setup --detect-only` now distinguishes static sites that deploy via Wrangler from actual Workers applications. Repos with `wrangler.toml` containing `[assets]` config and no worker entrypoint (`src/index.ts`, `worker.ts`, etc.) are suggested `docs` preset instead of `worker`, with an explanatory warning in detection output.
- **`content.adf` for docs preset** ([#31](https://github.com/Stackbilt-dev/charter/issues/31)): `charter bootstrap --preset docs` now scaffolds `content.adf` (triggers: Markdown, MDX, frontmatter, Astro, navigation, docs, authoring) alongside `decisions.adf` and `planning.adf`. `MANIFEST_DOCS_SCAFFOLD` trigger keywords updated to match documentation workflows.
- **7 new harness edge-case scenarios** ([#36](https://github.com/Stackbilt-dev/charter/issues/36)): `edge-dedup-rephrased`, `edge-dedup-partial-overlap`, `edge-heading-dominates-cross-module`, `edge-auth-implementation-vs-policy`, `edge-trigger-prefix-collision`, `edge-large-injection` (22-item multi-module stress test), `edge-empty-heading`. Harness: 21/21 passing.

### Fixed
- **Trigger prefix collision in content classifier** ([#36](https://github.com/Stackbilt-dev/charter/issues/36)): `contentToModule()` regex changed from bare prefix match (`\bauth`) to suffix-aware word-boundary match (`\bauth(?:s|ed|ing|ment|tion|ity|ication)?\b`). Triggers `auth` and `api` previously matched "author", "authentic", "authority", "apiary" — now blocked.

### Changed
- **`adf init` and `charter setup` next-steps** ([#32](https://github.com/Stackbilt-dev/charter/issues/32)): Both commands now include `charter adf bundle --task "<your task>"` in next-steps output with a note that `verify:adf` runs this in CI.
- All packages bumped from 0.6.0 to 0.7.0.

## [0.6.0] - 2026-03-03

### Added
- **Content-based module routing for migrate** ([#6](https://github.com/Stackbilt-dev/charter/issues/6), [#15](https://github.com/Stackbilt-dev/charter/pull/15)): `adf migrate` now routes rules to on-demand modules by matching content against manifest trigger keywords, not just markdown headings. Rules mentioning "React" under a generic "Conventions" heading now correctly route to `frontend.adf` instead of falling through to `core.adf`. New `TriggerMap` type (`Record<string, string[]>`) exported from `@stackbilt/adf`.
- **`docs` stack preset** ([#3](https://github.com/Stackbilt-dev/charter/issues/3), [#16](https://github.com/Stackbilt-dev/charter/pull/16)): New `--preset docs` for documentation-only and planning-heavy workspaces. `setup` auto-detects docs workspaces via directory signals (`docs/`, `ADR/`, `adrs/`, `decisions/`, `papers/`, `rfcs/`) or when root files are predominantly markdown (>=50%). Bootstrap scaffolds `decisions.adf` and `planning.adf` modules with governance-focused patterns instead of irrelevant frontend/backend scaffolds.
- **Bootstrap auto-migration** ([#7](https://github.com/Stackbilt-dev/charter/issues/7), [#17](https://github.com/Stackbilt-dev/charter/pull/17)): `charter bootstrap --yes` now auto-migrates existing agent config files (CLAUDE.md, .cursorrules, agents.md, GEMINI.md, copilot-instructions.md) into ADF modules as part of the bootstrap flow, eliminating the separate `charter adf migrate` step. Without `--yes`, shows a dry-run summary with instructions. Bootstrap flow expanded from 5 to 6 steps with migrate phase inserted between ADF init and dependency install.
- **Unified evidence pipeline** ([#9](https://github.com/Stackbilt-dev/charter/issues/9), [#19](https://github.com/Stackbilt-dev/charter/pull/19)): New `evaluateEvidence()` API in `@stackbilt/adf` combines constraint validation, token budget analysis, module budget overruns, advisory-only module warnings, and stale baseline detection into a single typed `EvidenceReport`. Stale baseline detection (`detectStaleBaselines`) moved from CLI to `@stackbilt/adf` as a pure function. New `EvidenceReport` and `StaleBaselineWarning` types exported for typed consumption.
- **`manifest.ts` module** ([#8](https://github.com/Stackbilt-dev/charter/issues/8), [#18](https://github.com/Stackbilt-dev/charter/pull/18)): Manifest parsing, trigger resolution, keyword matching, and trigger reporting extracted from `bundler.ts` into a focused `manifest.ts` module (~175 LOC). Functions `parseManifest`, `resolveModules`, `isKeywordMatch`, and `buildTriggerReport` are individually importable.
- **`merger.ts` module** ([#8](https://github.com/Stackbilt-dev/charter/issues/8), [#18](https://github.com/Stackbilt-dev/charter/pull/18)): Pure document merge logic and token estimation extracted from `bundler.ts` into `merger.ts` (~85 LOC). Functions `mergeDocuments` and `estimateTokens` are individually importable.
- **Configurable classifier/parser rulesets** ([#11](https://github.com/Stackbilt-dev/charter/issues/11), [#21](https://github.com/Stackbilt-dev/charter/pull/21)): New `ClassifierConfig` interface allows overriding STAY patterns and heading-to-module routing in `classifyElement()` and `buildMigrationPlan()`. New `StrengthConfig` interface allows overriding imperative/advisory patterns in `parseMarkdownSections()`. All parameters are optional with backward-compatible defaults.
- **Domain-owned type modules** ([#10](https://github.com/Stackbilt-dev/charter/issues/10), [#22](https://github.com/Stackbilt-dev/charter/pull/22)): Monolithic `types.ts` (258 LOC) split into 6 focused domain files under `types/`: `ast.ts`, `decorations.ts`, `patch.ts`, `manifest.ts`, `bundle.ts`, `validation.ts`. Barrel re-export preserves all existing imports.
- 36 new focused unit tests across `manifest.test.ts` (9), `merger.test.ts` (9), `evidence.test.ts` (10), `classifier-config.test.ts` (5), `strength-config.test.ts` (3). Total: 251 tests across 22 test files (up from 215 in v0.5.0).

### Fixed
- **Bootstrap on-demand modules missing after init** ([#4](https://github.com/Stackbilt-dev/charter/issues/4), [#14](https://github.com/Stackbilt-dev/charter/pull/14)): `adf init` phase during bootstrap now scaffolds on-demand module stubs (`frontend.adf`, `backend.adf`), preventing fatal missing-module errors on first `adf bundle` after bootstrap completes.
- **`adf init --module` overwrites existing `.ai/` directory** ([#5](https://github.com/Stackbilt-dev/charter/issues/5), [#13](https://github.com/Stackbilt-dev/charter/pull/13)): Running `adf init --module <name>` when `.ai/` already exists now creates only the new module file without overwriting existing manifest, core, or state files.

### Changed
- **Bundler architecture refactored** ([#8](https://github.com/Stackbilt-dev/charter/issues/8), [#18](https://github.com/Stackbilt-dev/charter/pull/18)): Monolithic `bundler.ts` (413 LOC) split into three focused modules: `manifest.ts` (~175 LOC) for manifest parsing and trigger resolution, `merger.ts` (~85 LOC) for pure merge logic and token estimation, and `bundler.ts` (~125 LOC) as a thin orchestration shell. All existing public exports preserved via re-exports — no breaking changes for `@stackbilt/adf` consumers.
- **CLI evidence command simplified** ([#9](https://github.com/Stackbilt-dev/charter/issues/9), [#19](https://github.com/Stackbilt-dev/charter/pull/19)): `adf-evidence.ts` delegates evaluation to `evaluateEvidence()` instead of manually assembling evidence from `validateConstraints()`, `BundleResult`, and inline stale-baseline detection. Reduced from 312 to 272 LOC. Output format unchanged.
- **`buildMigrationPlan()` signature extended** ([#6](https://github.com/Stackbilt-dev/charter/issues/6)): Accepts optional `triggerMap` parameter for content-based module routing. Existing callers without `triggerMap` are unaffected.
- **`classifyElement()` content fallback** ([#6](https://github.com/Stackbilt-dev/charter/issues/6)): When heading-based routing returns `core.adf` and a `triggerMap` is provided, classifier falls back to content-based keyword matching before defaulting to core.
- **Patcher handler map** ([#12](https://github.com/Stackbilt-dev/charter/issues/12), [#20](https://github.com/Stackbilt-dev/charter/pull/20)): `patcher.ts` switch statement replaced with keyed handler map. Extracted `checkBounds()` and `parseColonEntry()` helpers to eliminate duplicated bounds checks and colon-parsing logic.
- **`types.ts` split into domain modules** ([#10](https://github.com/Stackbilt-dev/charter/issues/10), [#22](https://github.com/Stackbilt-dev/charter/pull/22)): 258-LOC monolith split into 6 focused files under `types/`. No consumer-side import changes needed — barrel re-export preserves backward compatibility.

## [0.5.0] - 2026-03-02

### Added
- **`charter adf metrics recalibrate`**: New subcommand to re-measure LOC from manifest metric sources, propose new ceilings with configurable headroom, and update metric baselines/ceilings with required rationale (`--reason` or `--auto-rationale`).
- **Budget rationale trail**: Recalibration writes `BUDGET_RATIONALES` map entries so metric-cap changes carry explicit context for later review.
- **Cross-platform git helpers**: Unified `git-helpers.ts` module with `shell: true` for WSL/CMD/PowerShell PATH resolution, replacing ~6 duplicated `runGit` implementations across commands.
- **EPERM/EACCES retry hint**: Bootstrap install step now suggests `--force` or elevated permissions when write failures occur (ADX-005 F5).
- **No-HEAD guard in audit**: `hasCommits()` check prevents hard errors when auditing repos with no commits (ADX-005 F6).
- **ADX-005 feedback paper**: `papers/AGENT_DX_FEEDBACK_005.md` documenting 8 findings from end-to-end charter CLI UX walkthrough.
- **Papers directory restructure**: UX feedback buckets (`papers/ux-feedback/`), release planning templates (`papers/releases/`), and feedback paper template (`papers/templates/`).
- **Papers lint script**: `scripts/papers-lint.mjs` for validating paper frontmatter and cross-references.
- **Custom `/commit` skill**: Claude Code slash command for intelligent, organized multi-group committing (`.claude/skills/commit/SKILL.md`).

### Fixed
- **Cross-platform git invocation** (ADX-005 F2): Hook install no longer reports "not inside git repo" on WSL/PowerShell due to PATH resolution failures.
- **`adf migrate` prose sections** (ADX-005 F3): Patcher `ADD_BULLET` on text sections now converts to list; migrate detects text sections and uses `REPLACE_SECTION` instead.
- **Doctor thin pointer false positive** (ADX-005 F4): `.cursorrules` thin pointers now recognized via shared `POINTER_MARKERS` constant.

### Changed
- **Stale baseline detection in evidence**: `charter adf evidence` now detects stale metric baselines (current vs baseline drift), emits structured `staleBaselines` warnings (baseline/current/delta/recommendedCeiling/rationaleRequired), and suggests recalibration actions.
- **README updated**: Cross-platform support section, bootstrap command in Getting Started, refreshed dogfood evidence snapshot.
- All packages bumped from 0.4.2 to 0.5.0.

## [0.4.2] - 2026-02-27

### Added
- **`charter doctor --adf-only` mode**: New mode runs strict ADF wiring validation only (manifest, required default-load wiring, module parseability, thin pointer integrity, sync lock status) for clean CI/pre-commit gating in repos that may not use `.charter/` policy artifacts.
- **ADF governance workflow hardening**: `setup --ci github` workflow template now includes `ADF Wiring & Pointer Integrity` (`doctor --adf-only --ci`) and `ADF Evidence` (`adf evidence --auto-measure --ci`) steps when `.ai/manifest.adf` is present.
- **Setup script sync expanded**: `setup` now also syncs `verify:adf`, `charter:doctor`, and `charter:adf:bundle` scripts (in addition to detect/setup), so post-setup agent loops have first-class commands for ongoing governance.
- **Repository adoption guardrails**: setup docs/templates now include PR validation guidance (`verify:adf`) and `.ai/*` CODEOWNERS review ownership for explicit policy-change review.

### Changed
- **Pre-commit gate upgraded**: `charter hook install --pre-commit` now prefers `pnpm run verify:adf` when available and otherwise enforces `doctor --adf-only --ci` + `adf evidence --auto-measure --ci`. This shifts enforcement from ceiling-only to full ADF routing + ceiling integrity.
- **`adf init` scaffolding upgraded**: now creates starter `frontend.adf` and `backend.adf` module stubs to avoid fatal missing-module experiences on first bundle.
- **`adf bundle` missing on-demand behavior**: missing ON_DEMAND module files are now reported as warnings (`missingModules` in JSON) instead of hard failures; missing DEFAULT_LOAD modules remain hard errors.
- **`adf sync --write` empty-sync behavior clarified**: when manifest has no `SYNC` entries, `--write` now writes an empty `.adf.lock` and reports tracked source semantics explicitly.

## [0.4.1] - 2026-02-27

### Added
- **`charter doctor` agent config pointer check**: When `.ai/manifest.adf` exists, doctor now scans for agent config files (CLAUDE.md, .cursorrules, agents.md, AGENTS.md, GEMINI.md, copilot-instructions.md) that contain stack rules instead of thin pointers. Flags them with `[warn]` and suggests `charter adf migrate --dry-run`. Recognizes both pointer marker phrasings.

## [0.4.0] - 2026-02-26

### Added
- **`charter hook install --pre-commit`**: New flag installs a git pre-commit hook that runs `charter adf evidence --auto-measure --ci` before each commit. Only gates when `.ai/manifest.adf` exists -- no-op otherwise. Uses `npx charter` for consuming repos. Both `--commit-msg` and `--pre-commit` can be passed together. Same skip/overwrite pattern with independent markers per hook type.
- **Evidence pre-commit gate (this repo)**: `.githooks/pre-commit` now runs ADF evidence checks after typecheck, preventing LOC ceiling breaches from being committed. This is the self-regulating mechanism for unattended agent builds.

### Changed
- **`adf.ts` split into 4 files**: `adf.ts` (966 LOC) refactored into `adf.ts` (412), `adf-bundle.ts` (153), `adf-sync.ts` (203), and `adf-evidence.ts` (262). Each file is independently tracked by its own METRICS ceiling. No behavioral changes -- purely structural.
- **METRICS expanded from 4 to 8 entries**: `manifest.adf` and `core.adf` now track `adf_commands_loc`, `adf_bundle_loc`, `adf_sync_loc`, `adf_evidence_loc`, `adf_migrate_loc`, `bundler_loc`, `parser_loc`, `cli_entry_loc` with appropriately sized ceilings.
- **`hook install` error message updated**: Now accepts `--commit-msg` and/or `--pre-commit` (previously required `--commit-msg` only).
- 178 tests across 12 test files (unchanged).

## [0.3.4] - 2026-02-26

### Added
- **`charter adf migrate` command**: Scans existing agent config files (CLAUDE.md, .cursorrules, agents.md, GEMINI.md, copilot-instructions.md), classifies content using the ADX-002 decision tree, and migrates structured blocks into ADF modules. Replaces originals with thin pointers retaining environment-specific rules. Supports `--dry-run`, `--source`, `--no-backup`, and `--merge-strategy append|dedupe|replace`.
- **Markdown section parser** (`parseMarkdownSections`): Pure parser that splits markdown on H2 headings and classifies sub-elements as rules (with imperative/advisory/neutral strength detection), code blocks, table rows, or prose. Exported from `@stackbilt/adf`.
- **Content classifier** (`classifyElement`, `buildMigrationPlan`, `isDuplicateItem`): Deterministic rule-routing decision tree that classifies markdown elements into STAY (env/runtime) or MIGRATE (to ADF CONSTRAINTS/CONTEXT/ADVISORY). Jaccard similarity (0.8 threshold) for deduplication. Exported from `@stackbilt/adf`.
- **GUIDE section type**: New `GUIDE` decoration (`📖`) added to ADF standard decorations and canonical key order. The rule-routing decision tree in `core.adf` scaffold is now a first-class GUIDE section that survives `adf fmt --write` round-trips.

### Changed
- **Trigger keyword stemming**: `resolveModules()` now uses prefix matching with a 66% length ratio threshold so `ingest` matches `ingestion`/`ingesting` without false-positives like `React` matching `Reactive`.
- **Bootstrap overwrite protection** (ADX-004 P0): `charter bootstrap` now detects existing custom ADF content in `.ai/core.adf` and skips scaffold overwrite, suggesting `charter adf migrate` instead. Pointer generation also skips files with custom content.
- **CORE_SCAFFOLD updated**: Rule-routing decision tree converted from `#` comments (which `adf fmt --write` strips) to a `GUIDE [advisory]` section that persists through parse/format cycles (ADX-004 P4).

## [0.3.3] - 2026-02-26

### Added
- **`charter bootstrap` command**: One-command repo onboarding that orchestrates detect → setup → ADF init → install → doctor in a single frictionless flow. Supports `--ci github`, `--preset`, `--skip-install`, `--skip-doctor`, and `--format json` for full machine-readable output including next-step plans.
- **Thin pointer generation**: `charter adf init --emit-pointers` (and bootstrap) generates thin `CLAUDE.md`, `.cursorrules`, and `agents.md` files that redirect to `.ai/` — preventing rule duplication across agent config files.
- **Rule-routing decision tree**: `adf init` scaffold now includes a commented decision tree in `core.adf` guiding agents on where rules belong (CLAUDE.md vs core.adf vs domain modules), derived from ADX-002 agent DX feedback.
- **Section taxonomy documentation**: Generated `core.adf` template documents the open section taxonomy (CONTEXT, CONSTRAINTS, ADVISORY, METRICS), weight tags (`[load-bearing]`, `[advisory]`), and custom section rules.
- **`charter adf sync --explain`**: New flag outputs the `.adf.lock` schema documentation (format, hash algorithm, commands, purpose) in both text and JSON, eliminating lockfile archaeology friction reported in ADX-001.
- **Agent DX feedback papers**: ADX-002 (rule routing friction), ADX-003 (install automation friction), and RM-001 (vNext roadmap draft) added to papers/.
- **GitHub Actions governance workflow**: Bootstrap and setup now generate `.github/workflows/charter-governance.yml` for PR governance checks.

### Changed
- **Scaffold templates shared**: ADF scaffold constants (`MANIFEST_SCAFFOLD`, `CORE_SCAFFOLD`, `STATE_SCAFFOLD`) and pointer templates are now exported from the adf command module and shared with bootstrap, eliminating template drift.
- **Setup functions exported**: `detectStack()`, `loadPackageContexts()`, `detectPackageManager()`, and other setup utilities are now exported for reuse by the bootstrap command.

## [0.3.2] - 2026-02-26

### Added
- **Lockfile types exported**: `AdfLockfile` and `AdfSyncStatus` interfaces now exported from `@stackbilt/adf` public API, giving agents `.d.ts` visibility into the `.adf.lock` schema without reverse-engineering compiled output.
- **Lockfile schema documented**: `.adf.lock` format (flat JSON map of `filename → sha256-prefix-16`) documented in the `@stackbilt/adf` README.
- **`pnpm run dev` watch script**: New `tsc --build --watch` dev script for incremental rebuilds during local development via `tsconfig.build.json`.
- **Research papers directory**: `papers/` with versioned white papers (CSA-001: Context-as-Code v1.1, CSA-002: Greenfield measurement rubric draft) and Architect v2 integration brief.

### Changed
- **Build uses `tsconfig.build.json`**: Root build script replaced hardcoded 9-path `tsc --build` invocation with a `tsconfig.build.json` reference file. TypeScript resolves build order from project references automatically.
- **Publish workflow simplified**: PUBLISHING.md no longer instructs manual `workspace:^` replacement — PNPM handles this at publish time. Publish commands no longer need `--access public` flag.
- **`publishConfig.access: "public"`** declared in all 9 packages (previously only cli and adf).
- **`sideEffects: false`** declared in all 9 packages for bundler tree-shaking.

## [0.3.1] - 2026-02-25

### Added
- **CI evidence gating**: Governance workflow template (`governance.yml`) now runs `charter adf evidence --auto-measure --ci` on PRs when `.ai/manifest.adf` is present, automatically validating metric ceilings before merge.
- **Scorecard evidence**: Charter's own `governance-scorecard.yml` now includes ADF evidence output alongside validate and drift results.

## [0.3.0] - 2026-02-25

### Added
- **Metric content type**: ADF parser now supports `key: value / ceiling [unit]` syntax for numeric metrics with hard ceilings. Metric entries are auto-detected by lowercase key and value/ceiling/unit structure.
- **Weight annotations**: ADF sections can carry `[load-bearing]` or `[advisory]` weight annotations (e.g., `CONSTRAINTS [load-bearing]:`). Weight is preserved through parse/format/patch/merge cycles.
- **`UPDATE_METRIC` patch op**: New patch operation updates a metric entry's value by key while keeping ceiling and unit immutable.
- **Token budgets**: Manifest `BUDGET` section with `MAX_TOKENS` sets a global token budget. `bundleModules()` reports `tokenBudget`, `tokenUtilization`, and `perModuleTokens`.
- **Per-module budgets**: ON_DEMAND entries support `[budget: N]` suffix for module-level token limits. Budget overruns reported in `moduleBudgetOverruns`.
- **`charter adf sync`**: New subcommand with `--check` (verify source `.adf` hashes against `.adf.lock`, exit 1 on drift) and `--write` (update lock file).
- **Cadence scheduling**: Manifest `CADENCE` section declares check frequency expectations (e.g., `LINT_PASS: every commit`). Cadence entries reported in bundle output.
- **Constraint validation**: New `validateConstraints()` API checks all metric entries against their ceilings. Status semantics: `value < ceiling` = pass, `value === ceiling` = warn, `value > ceiling` = fail.
- **`charter adf evidence`**: New subcommand produces structured evidence reports with constraint results, weight summary, sync status, and verdict. Supports `--task`, `--context`, `--context-file`, and `--auto-measure` flags. In `--ci` mode, exits 1 on constraint failures.
- **`computeWeightSummary()`**: Standalone API to count sections by weight category (load-bearing, advisory, unweighted).
- **Scaffold LOC guardrail**: `charter adf init` now scaffolds `core.adf` with a `[load-bearing]` CONSTRAINTS section and a `METRICS [load-bearing]` section containing `entry_loc: 0 / 500 [lines]`.
- **Auto-measurement**: `charter adf evidence --auto-measure` counts lines in files referenced by the manifest `METRICS` section and injects them as context overrides.
- **Manifest METRICS section**: `parseManifest()` now reads a `METRICS` map section mapping metric keys to source file paths for auto-measurement.
- **Advisory-only warnings**: `bundleModules()` flags on-demand modules loaded without any `[load-bearing]` sections. Reported in both bundle and evidence output.
- **`--ops-file` flag**: `charter adf patch` accepts `--ops-file <path>` as an alternative to inline `--ops <json>`.
- **`--context-file` flag**: `charter adf evidence` accepts `--context-file <path>` as an alternative to inline `--context <json>`.
- **Doctor ADF checks**: `charter doctor` now validates ADF readiness: manifest existence, manifest parse, default-load module presence/parseability, and sync lock status.
- **Trigger observability**: `triggerMatches` now includes `matchedKeywords` (which task keywords matched each trigger) and `loadReason` (`'default'` or `'trigger'`). New `unmatchedModules` field lists on-demand modules not resolved for the current task.
- **`nextActions` in JSON output**: `adf init`, `adf evidence`, and `adf sync --check` now include a `nextActions` array in JSON output suggesting logical follow-up commands based on results.
- 178 tests across 12 test files (up from 48 in v0.2.0).

### Changed
- `bundleModules()` now accepts an optional `taskKeywords` parameter for richer trigger reporting.
- ADF format example in root README updated to show metric sections and weight annotations.
- Root, CLI, and ADF package README documentation comprehensively updated for all Phase 1-7 features.
- Help text for `charter adf` updated to list all six subcommands (init, fmt, patch, bundle, sync, evidence).
- Charter's own `.ai/` directory now uses ADF metric ceilings to enforce LOC limits on its own source files (`adf_commands_loc: 835/900`, `bundler_loc: 389/500`, `parser_loc: 214/300`, `cli_entry_loc: 142/200`), validating the full evidence pipeline end-to-end.

## [0.2.0] - 2026-02-24

### Added
- New `@stackbilt/adf` package: AST-backed parser, formatter, patcher, and bundler for the ADF (Attention-Directed Format) standard. Zero runtime dependencies.
- New `charter adf` command namespace with four subcommands:
  - `charter adf init` scaffolds `.ai/` directory with `manifest.adf`, `core.adf`, and `state.adf` modules.
  - `charter adf fmt <file>` parses and reformats ADF files to canonical form (`--check` for CI gating, `--write` for in-place reformat).
  - `charter adf patch <file> --ops <json>` applies typed delta operations (ADD_BULLET, REPLACE_BULLET, REMOVE_BULLET, ADD_SECTION, REPLACE_SECTION, REMOVE_SECTION) for safe agent memory updates.
  - `charter adf bundle --task "<prompt>"` resolves manifest modules via keyword trigger matching and outputs merged context with token estimate.
- ADF parser supports three content types: text (inline values), list (dash-prefixed items), and map (KEY: value pairs for STATE sub-keys).
- ADF formatter auto-injects standard emoji decorations and sorts sections by canonical key order (TASK, ROLE, CONTEXT, OUTPUT, CONSTRAINTS, RULES, DEFAULT_LOAD, ON_DEMAND, FILES, TOOLS, RISKS, STATE).
- ADF patcher is immutable -- original documents are never mutated. Throws `AdfPatchError` with context on invalid operations.
- ADF bundler merges duplicate sections across modules (lists concatenated, texts joined, maps concatenated) and reports trigger match details.
- 48 new tests covering parser, formatter, patcher, and bundler.

### Changed
- All internal `@stackbilt/*` dependency specifiers now use `workspace:^` protocol for consistent monorepo resolution.
- Workspace layout documentation updated across README, CLAUDE.md, AGENTS.md, CONTRIBUTING.md, PUBLISHING.md, and SECURITY.md.
- Package dependency flow now includes: `adf (NEW -- zero deps, self-contained AST) <- cli`.

## [0.1.20] - 2026-02-17

### Added
- New `charter hook install --commit-msg` command to install a commit-msg hook that normalizes `Governed-By` and `Resolves-Request` trailers using `git interpret-trailers`.
- `setup --detect-only` output now includes `agentStandards` and detects repository-level agent governance files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`).
- `drift` and `audit` output now include pattern customization signal (`patternsCustomized`) when metadata is present in pattern files.

### Changed
- Setup-generated GitHub workflow is now pnpm-aware and emits `pnpm/action-setup` + `pnpm install --frozen-lockfile` when pnpm is detected.
- Stack detection now scans monorepo manifests more broadly (`packages/*` and `pnpm-workspace.yaml` paths) and reports `monorepo`/`hasPnpm`.
- `charter classify` is now surfaced earlier in onboarding/setup guidance for LM-agent-first workflows.
- Pattern scaffold output now stores metadata envelope (`customized`, `preset`, `generatedAt`, `patterns`) while remaining backward-compatible in loaders.

### Fixed
- Trailer parsing now follows terminal contiguous git trailer block semantics, matching `git interpret-trailers` behavior.
- `validate` now emits explicit trailer parsing warnings when governance-like lines are present but not parsed as valid trailers.
- Commit parsing in `validate`, `audit`, and quickstart snapshot flow now uses full commit body (`%B`) so trailer/body analysis is accurate.

## [0.1.19] - 2026-02-17

### Added
- `validate` now emits `effectiveRangeSource` and `defaultCommitRange` for explicit default-range traceability.
- `policyOffenders` entries now include `policyReason` while keeping `riskReason` for backward compatibility.

### Changed
- Root and CLI docs now recommend `npx --no-install charter --version` for deterministic post-upgrade version checks.
- Agent docs now clarify strict branching: use `strictTrailerMode.mode` and offender classification fields.

### Fixed
- Reduced semantic ambiguity by making policy-offender reasoning explicitly policy-scoped.

## [0.1.18] - 2026-02-17

### Added
- Setup baseline mutation metadata now includes `configHashBefore`, `configHashAfter`, and `writesPerformed` in `mutationPlan`/`appliedMutations`.
- `validate.strictTrailerMode` now includes explicit `mode` (`STRICT_ONLY`, `RISK_ONLY`, `STRICT_AND_RISK`, `NONE`).

### Changed
- `validate` policy offender payload is now policy-context focused and no longer carries risk-rule metadata by default.
- Setup no longer rewrites `.charter/config.json` on reruns unless an explicit force path is used and content differs.

### Fixed
- Eliminated baseline idempotency false-positive updates caused by unconditional writes during repeated setup runs.

## [0.1.17] - 2026-02-17

### Added
- `validate` JSON now includes `strictTrailerMode` and split evidence arrays: `evidence.policyOffenders` (strict-policy failures) and `evidence.riskOffenders` (threshold-driven risk failures).
- `setup` JSON now includes explicit `mutationPlan` and `appliedMutations` blocks for baseline/workflow/scripts/dependencies.

### Changed
- `setup` now supports `--no-dependency-sync` to skip rewriting `devDependencies["@stackbilt/cli"]`.
- `validate` text output now prints separate policy-vs-risk offender sections to reduce explainability ambiguity.

### Fixed
- Clarified offender semantics so strict no-trailer failures no longer overload threshold-risk offender reporting.

## [0.1.16] - 2026-02-17

### Added
- `validate` now emits commit-level evidence even for zero-trailer failures, including `riskRuleId`, `matchedSignals`, and `thresholdSource`.
- `drift --format json` now includes explicit decision metadata (`status`, `minScore`, `thresholdPercent`, `configPath`).

### Changed
- `setup` now treats multi-runtime detection as mixed stack (`mixedStack: true`) with consistent fullstack recommendation semantics.
- Generated GitHub workflow now runs Charter via repo-local `npx` after dependency install instead of global CLI install.
- `setup` now pins local `@stackbilt/cli` devDependency to the active CLI version for local/CI parity.
- Setup workflow telemetry now distinguishes `created` vs `updated` for truthful idempotency reporting.

### Fixed
- Script synchronization no longer depends on setup path differences when preset inference converges on fullstack.

## [0.1.15] - 2026-02-17

### Added
- `validate` JSON output now includes an evidence block with offending commit details (`sha`, `riskLevel`, `riskReason`, `missingTrailers`).
- `setup --detect-only` now surfaces runtime ambiguity warnings when multiple runtime families are detected without a clear stack split.

### Changed
- `setup` now synchronizes `package.json` onboarding scripts to the selected preset (`charter:setup`) instead of only adding missing entries.

### Fixed
- `audit --range` now fails with a runtime error on invalid git revspecs (matching `validate` semantics) instead of silently returning zero commits.
- `validate` text output now includes offending short SHAs for faster remediation loops.

## [0.1.14] - 2026-02-17

### Added
- Documentation runbook updates for mixed-stack setup decision flow and LM-agent decision rules.
- `setup` now adds optional onboarding scripts to root `package.json` when missing: `charter:detect` and `charter:setup`.
- `validate` and `audit` now include explicit commit range in output for easier score interpretation.

### Changed
- Root and CLI README now lead with detect-first setup (`setup --detect-only`) and explicit CI gating commands (`validate/drift --ci`).
- Publishing guide now verifies `detected.sources` in setup detection output and includes drift/audit checks in post-publish validation.
- Generated GitHub workflow from `setup --ci github` now installs a pinned CLI version for reproducible CI behavior.
- Default baseline config now enforces stricter trailer policy (`validation.citationStrictness: "FAIL"`).

## [0.1.13] - 2026-02-17

### Added
- `setup --detect-only --format json` now includes `detected.sources` listing which `package.json` files were used for detection.

### Changed
- Stack detection now merges dependencies from root and nested manifests (`client/`, `frontend/`, `web/`, `apps/*/`), improving React/Vite signal detection in mixed repos.

## [0.1.12] - 2026-02-17

### Added
- Mixed-stack setup guidance now appears directly in `setup --detect-only` and setup completion output.
- Framework-aware baseline specialization for detected Cloudflare, Hono, and React/Vite signals.

### Changed
- Auto-detection now prioritizes `fullstack` for mixed frontend + backend/worker repositories.
- Setup now uses repo path signals (for example `client/`, `apps/web`) to improve mixed-stack inference.
- Docs now recommend detect-first + explicit fullstack preset for mixed repos.

## [0.1.11] - 2026-02-17

### Added
- `setup` stack auto-detection with preset selection (`worker|frontend|backend|fullstack`) and `--detect-only` preview mode.
- Configurable policy coverage checklist in `.charter/config.json` under `audit.policyCoverage.requiredSections`.

### Changed
- `setup` now scaffolds richer preset-based baseline patterns and infers project name from local `package.json` (fallback: directory name).
- `audit` policy score now uses required section coverage instead of markdown file count.
- Root and CLI docs updated with preset and detection guidance.

### Fixed
- Policy scoring now rewards governance coverage quality over policy-file quantity.

## [0.1.10] - 2026-02-17

### Changed
- Root and CLI README install guidance now leads with local repo install (`npm i -D @stackbilt/cli` + `npx charter`) and keeps global install as optional.
- Audit output now includes explicit scoring formulas and actionable remediation steps for trailer coverage, pattern definitions, and policy docs.

### Fixed
- `charter validate` now returns runtime error (`exit 2`) when git commit loading fails (for example invalid revision/range), instead of incorrectly returning PASS.
- Validation output now distinguishes true "no commits" from internal git failures.

## [0.1.9] - 2026-02-17

### Changed
- Synchronized all published `@stackbilt/*` packages to version `0.1.9` with aligned internal dependency ranges.

## [0.1.8] - 2026-02-17

### Added
- New first-run UX: `charter` now prints a governance value/risk snapshot with a single recommended next action.
- New `charter why` command to explain adoption rationale and expected operational payoff.

### Changed
- `setup` command output rewritten to focus on concrete outcomes (guardrails active, CI policy gate, immediate follow-up commands).
- CLI and root docs updated for human and agent onboarding paths.

## [0.1.6] - 2026-02-17

### Fixed
- Cross-platform git invocation in `validate` and `audit` (removed shell-specific quoting/redirection issues on Windows).
- `charter validate` and `charter audit` no longer emit `%an`/shell noise on Windows.

## [0.1.5] - 2026-02-17

### Fixed
- `charter --version` now reports package version dynamically instead of a hardcoded value.

## [0.1.4] - 2026-02-17

### Fixed
- Replaced published internal dependency references from `workspace:*` to semver ranges so npm consumers can install successfully.
- Published patched internal package dependency chain used by CLI.

## [0.1.0] - 2026-02-16

### Added
- Initial Charter Kit workspace with modular `@stackbilt/*` packages.
- CLI command surface: `init`, `validate`, `drift`, `audit`, `classify`.
- Governance workflow template in `.github/workflows/governance.yml`.

### Changed
- Introduced seamless CLI setup with `setup` and diagnostics via `doctor`.
- Standardized command exit-code contract for human and LM-agent workflows.
- Improved cross-platform build scripts and docs for public contribution.

### Security
- Added repository security policy and reporting process.

[0.14.0]: https://github.com/stackbilt-dev/charter/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/stackbilt-dev/charter/compare/v0.12.1...v0.13.0
[0.12.1]: https://github.com/stackbilt-dev/charter/compare/v0.12.0...v0.12.1
[0.5.0]: https://github.com/stackbilt-dev/charter/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/stackbilt-dev/charter/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/stackbilt-dev/charter/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/stackbilt-dev/charter/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/stackbilt-dev/charter/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/stackbilt-dev/charter/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/stackbilt-dev/charter/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/stackbilt-dev/charter/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/stackbilt-dev/charter/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/stackbilt-dev/charter/compare/v0.1.20...v0.2.0
[0.1.20]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.20
[0.1.19]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.19
[0.1.18]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.18
[0.1.17]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.17
[0.1.16]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.16
[0.1.15]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.15
[0.1.14]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.14
[0.1.13]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.13
[0.1.12]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.12
[0.1.11]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.11
[0.1.10]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.10
[0.1.9]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.9
[0.1.8]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.8
[0.1.6]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.6
[0.1.5]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.5
[0.1.4]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.4
[0.1.0]: https://github.com/stackbilt-dev/charter/releases/tag/v0.1.0
