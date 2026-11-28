---
title: "CI Integration"
section: "charter"
order: 3
color: "#f59e0b"
tag: "03"
---

# CI Integration

Charter integrates with GitHub Actions via a reusable workflow template that runs governance checks and ADF evidence gating on every PR.

## Setup

```bash
charter setup --ci github --yes
```

This writes `.github/workflows/charter-governance.yml` to your repo.

## What the Workflow Does

On every push and pull request, the CI workflow runs:

1. `charter validate --ci` — checks all commits for governance trailers
2. `charter drift --ci` — scans for blessed-stack deviations
3. `charter adf evidence --auto-measure --ci` — validates metric ceilings (when `.ai/manifest.adf` is present)
4. `charter audit --format json` — captures governance posture snapshot
5. `charter score --badge --write` — refreshes `.charter/badge.json` on pushes to the default branch
6. `pnpm run supply-chain:check` — verifies the pnpm lockfile has no active advisories

If any step exits `1`, the check fails and the merge is blocked.

## Score Badge Refresh

The generated GitHub workflow refreshes `.charter/badge.json` on pushes to `main` or `master`, then commits the file only when the Shields payload changed. Shields renders from the committed JSON at the raw GitHub URL; the workflow is what keeps that JSON current after Charter, ADF, or governance changes land.

Add the badge to your README after the first workflow run has committed `.charter/badge.json`:

```markdown
[![Agent context](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2F<org>%2F<repo>%2F<branch>%2F.charter%2Fbadge.json)](https://github.com/Stackbilt-dev/charter)
```

## Supply Chain Workflow

Charter repos should also run the stamped supply-chain workflow:

```bash
charter stamp-policies --path . --dry-run
charter stamp-policies --path .
```

The workflow adds SBOM and dependency-review jobs, pins non-Stackbilt GitHub Actions to immutable commit SHAs, and installs a Charter drift rule that prevents mutable action refs from returning.

## Evidence Gating

When your repo has an `.ai/` directory with metric ceilings defined, the CI workflow automatically validates those ceilings using `charter adf evidence --auto-measure --ci`.

This means LOC limits, module size constraints, and any other metrics you define in your ADF modules are enforced at merge time — not just at dev time.

**Constraint semantics in CI:**
- `value < ceiling` — PASS
- `value === ceiling` — WARN (surfaces in report, does not block)
- `value > ceiling` — FAIL (exits 1, blocks merge)

When a ceiling fails, text output ends with a repair block: the file, the measured number against its ceiling, the module that declares the ceiling, the smallest repair, the first test to run and the command to rerun the gate. Changing a ceiling is the owner's decision, not a repair. See `charter adf evidence` in the CLI reference.

The CI workflow runs `charter adf evidence` itself, so it prints this block. The generated pre-commit hook does too, unless `package.json` has a `verify:adf` script. Then the hook runs that script instead, and what it prints depends on the script:

- One written by `charter setup` or `charter bootstrap` 3.0.0 or later prints the same block when its evidence check fails.
- An older generated script runs evidence with `--format json`. Under Charter 3.0.0 or later, that JSON has the same lines in `gateRepair.lines`.
- A custom script prints whatever it runs. If it does not run `charter adf evidence`, the hook prints no block and does not check ceilings.

`charter setup` (except `--detect-only`) and `charter bootstrap` replace any other `verify:adf` script with the current one. That includes a custom script, and no backup is made.

### Example Evidence Output

```
ADF Evidence Report
===================
Modules loaded: core.adf, state.adf
Token estimate: ~342
Token budget: 4000 (9%)

Auto-measured:
  entry_loc: 142 lines (src/index.ts)
  handler_loc: 88 lines (src/handler.ts)

Section weights:
  Load-bearing: 2
  Advisory: 0
  Unweighted: 3

Constraints:
  [ok] entry_loc: 142 / 500 [lines] -- PASS
  [ok] handler_loc: 88 / 300 [lines] -- PASS

Sync: all sources in sync

Verdict: PASS
```

## Adding Governed-By Trailers

Every commit should carry a `Governed-By:` trailer referencing an ADR or decision ID:

```
feat(auth): add JWT refresh endpoint

Implements token refresh per ADR-042.

Governed-By: ADR-042
```

Use `charter hook install --commit-msg` to install a git hook that normalizes trailers at commit time and, when `git.requireTrailers` is on under a blocking policy, rejects a commit missing them before it reaches CI.

## ADF Sync Check

If you use `charter adf sync --check` in CI, it verifies that the `.adf` source files match their locked hashes in `.adf.lock`. This catches unauthorized context modifications — if someone edits an `.adf` file without running `charter adf sync --write`, the check fails.

## Environment Variables

No secrets required for any governance check. The workflow is fully local/static — no external API calls.
