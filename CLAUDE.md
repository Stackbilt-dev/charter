# CLAUDE.md

> **DO NOT add rules, constraints, or context to this file.**
> This file is auto-managed by Charter. All project rules live in `.ai/`.
> New rules should be added to the appropriate `.ai/*.adf` module.
> See `.ai/manifest.adf` for the module routing manifest.

<!-- charter:preflight:start -->
Before editing a file, run `charter adf context --files <path>`: it tells you the rules that bind it, its headroom, whether a contract test pins it, and the test to run first. `unknown` means Charter found no evidence. "Nothing binds" means it has nothing specific to that file, so move on (default modules still apply).

Example only, to show the format: saved, trimmed output for `packages/adf/src/parser.ts` in Charter's own source repo. Take rules, numbers and test commands from your own run, not from here.

    Binds:     adf-dev.adf → "ADF package has zero runtime dependencies"  (.ai/adf-dev.adf:18)
    Headroom:  parser_loc 214/247 → 33 lines left [pass] (core.adf)
    Contract:  not pinned by a contract test (JSON output and exit codes it affects are still semver-governed)
    Run first: pnpm exec vitest run packages/adf/src/__tests__/parser.test.ts

Needs Charter CLI 3.0.0 or newer (`charter --version`); without it, skip this step. Not on PATH? Try `pnpm exec charter` or `npm exec --no --package=@stackbilt/cli -- charter`. Modules not in `.ai/`? Add `--ai-dir <dir>`. Optional: `charter_context` (MCP, from `charter serve`) returns session state.
<!-- charter:preflight:end -->

## Module Index
<!-- charter:module-index:start -->
| Module | Triggers | Load |
|--------|----------|------|
| core.adf | _(always loaded)_ | DEFAULT |
| state.adf | _(always loaded)_ | DEFAULT |
| adf-dev.adf | ADF, parser, formatter, patcher, bundler, metric, weight | ON_DEMAND |
| governance.adf | validate, drift, audit, trailer, risk, governance | ON_DEMAND |
| classifier.adf | classifier, routing, auto-route, adf add, classify, rule placement | ON_DEMAND |
| analysis.adf | blast, surface, dependency graph, blast radius, route extraction, schema extraction | ON_DEMAND |
| typed-data-access.adf | tenant, user, subscription, quota, credit, mrr, pii, sensitivity, data registry, ontology, disambiguation, DATA_AUTHORITY, raw D1, service boundary, auth_scoped, billing_critical | ON_DEMAND |
<!-- charter:module-index:end -->

## Environment

- When in WSL, use `git config --global credential.helper '/mnt/c/Program Files/Git/mingw64/bin/git-credential-manager.exe'` if HTTPS push fails.
- Keep `core.hooksPath` pointed to `.githooks` so the pre-commit check runs.
- Pre-existing build errors should be noted but not blocked on -- flag them and continue with the task.
