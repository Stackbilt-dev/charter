# AGENTS.md

> **DO NOT add instructions to this file.**
> All agent instructions are managed in `.ai/` by Charter.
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

## Environment
- Use pnpm exec tsc instead of npx tsc in WSL
