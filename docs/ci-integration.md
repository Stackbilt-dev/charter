# CI Integration

Charter integrates with GitHub Actions via a reusable workflow template that runs governance checks and ADF evidence gating on every PR.

## Setup

```bash
charter setup --ci github --yes
```

This writes `.github/workflows/charter-governance.yml` to your repo.

### Re-running setup or bootstrap

Re-running `charter setup --ci github` or `charter bootstrap --ci github` never silently overwrites a workflow you changed, and never silently changes what CI may do ([#374](https://github.com/Stackbilt-dev/charter/issues/374)):

- **Missing:** the workflow is created.
- **Identical to the current template:** left alone.
- **A recognized Charter template with the current permissions and triggers:** refreshed. This includes the project-local CLI and pnpm-pin variants; the earlier score-badge template (run with `npx charter`) also has the same permissions and triggers, so it is refreshed without a warning ([#380](https://github.com/Stackbilt-dev/charter/issues/380)). A switch between the npm and pnpm forms is named in the output (`package manager npm → pnpm; adds pnpm/action-setup@v4`), since the pnpm form runs the third-party `pnpm/action-setup` action. Copies that differ only in a BOM, CRLF line endings, trailing whitespace or trailing blank lines count as the template.
- **An older Charter template:** kept, with a warning. Every template before the score-badge steps ran on `pull_request` only with `permissions: contents: read`, and refreshing one changes `contents: read → write`, adds the `push` and `workflow_dispatch` triggers, and adds a step that commits `.charter/badge.json` and pushes to the repo. That gives the workflow's `GITHUB_TOKEN` write access, and on a protected default branch the push step fails unless the token may push. Review it, then run the command again with `--force` to upgrade. The one template that pinned `@stackbilt/cli@x.y.z` is one of these, so a pinned workflow is kept whatever version it pins.
- **Anything else (edited by hand):** kept byte for byte, with a warning stating what the current template grants (`contents: write` and `pull-requests: write`; runs on `push`, `pull_request` and `workflow_dispatch`; commits and pushes to the repo). Charter does not try to describe what your edit changed.

With `--force`, a kept workflow is first copied to `.charter/.backup/github-workflows-charter-governance.yml.<timestamp>` (gitignored), then replaced. The output names the backup and either what the upgrade changed or what the template grants. If the backup fails, the workflow is not replaced and the command exits 1. To replace only the workflow without the rest of `--force`, delete it and re-run.

## What the Workflow Does

On every push and pull request, the CI workflow runs:

1. `charter validate --ci --range "$CHARTER_COMMIT_RANGE"` — checks every commit in the event range for governance trailers
2. `charter drift --ci` — scans for blessed-stack deviations
3. `charter doctor --adf-only --ci` — checks ADF wiring and pointer integrity (when `.ai/manifest.adf` is present)
4. `charter adf evidence --auto-measure --ci` — validates metric ceilings (when `.ai/manifest.adf` is present)
5. `charter adf compile --target all --check` — fails when `CLAUDE.md`, `AGENTS.md`, `.cursorrules` or `GEMINI.md` no longer matches `.ai/`: a compiled file that is stale, a pointer that has grown content, or a file recorded in `VENDORS` that is missing. A file that is neither on disk nor recorded is skipped (when `.ai/manifest.adf` is present; [#497](https://github.com/Stackbilt-dev/charter/issues/497))
6. `charter audit --format json` — captures governance posture snapshot
7. `charter score --badge --write` — refreshes `.charter/badge.json` on pushes to the default branch
If any step exits `1`, the check fails and the merge is blocked. Step 5 was added after 3.0.3 ([#497](https://github.com/Stackbilt-dev/charter/issues/497)). Re-running `charter setup --ci github` or `charter bootstrap --ci github` adds it to a workflow Charter generated earlier, without `--force`, because it changes neither permissions nor triggers, and names it: `(adds step(s): Vendor Files Match .ai)`. It can fail CI in a repo with `.ai/` whose vendor files have drifted; see the output of `adf compile --check` to fix them.

The workflow does not fail on a low score: the score is a heuristic, and a repo set up as [getting started](getting-started.md) says scores below 60. To gate on it, add a step after the badge steps that runs `charter score --ci`, which exits 1 below the minimum: 60 unless `score.minimum` in `.charter/config.json` (for example `"score": { "minimum": 50 }`) or `--min <n>` says otherwise.

### Drift violations and the score threshold

`charter drift --ci` uses the configured `drift.minScore` threshold; an ordinary blessed-pattern violation does not automatically fail the step. The default threshold is `0.7`, so a report with one ordinary violation and a score of `90%` passes the `70%` threshold and exits `0`. The text report explains when reported violations are within the allowed threshold.

For strict adoption, set `"drift": { "minScore": 1 }` in `.charter/config.json` (or the selected `--config` directory). Then any detected ordinary pattern violation lowers the score below the threshold and `--ci` exits `1`. Patterns in `patterns/security-deny.json` always block `--ci` when matched, regardless of the score or threshold.

Without `--ci`, drift still reports the score and CI policy result but does not return a policy-failure exit code. JSON output retains its `status`, `score`, `minScore`, `securityBlockers`, and `violations` fields; consumers should use the policy `status` rather than treating a nonempty violations list as an automatic failure.

Each step runs the `@stackbilt/cli` that the install step put in `node_modules`, through the repo's package manager: `pnpm exec charter …` for pnpm, and `npm exec --no --package=@stackbilt/cli -- charter …` for npm. Neither installs anything. A bare `npx charter` would fetch the unrelated `charter` package from the registry whenever the CLI is not installed. `charter setup` and `charter bootstrap` add `@stackbilt/cli` to `devDependencies` (not under `--no-dependency-sync`, nor in a repo with no root `package.json`); without it the steps fail. The template has no Yarn form; a Yarn repo gets the npm one.

## Score Badge Refresh

The generated GitHub workflow refreshes `.charter/badge.json` on pushes to `main` or `master`, then commits the file only when the Shields payload changed. Shields renders from the committed JSON at the raw GitHub URL; the workflow is what keeps that JSON current after Charter, ADF, or governance changes land.

Add the badge to your README after the first workflow run has committed `.charter/badge.json`:

```markdown
[![Agent context](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2F<org>%2F<repo>%2F<branch>%2F.charter%2Fbadge.json)](https://github.com/Stackbilt-dev/charter)
```

## Commit Ranges

The generated workflow resolves event SHAs before validation. Pull requests use
the base SHA through the head SHA, excluding GitHub's synthetic merge commit;
pushes use the before SHA through the pushed SHA. Both `validate` and `audit`
receive that explicit range, including changes older than five commits. Checkout
uses `fetch-depth: 0`; if an event commit is unavailable, the range step fails
with a fetch-history diagnostic instead of silently checking fewer commits.

An initial push (all-zero before SHA), or a manual run with no base SHA, checks
all commits reachable from the event head. Deleted-branch events are skipped.
Existing workflows need the updated range step; re-run `setup --ci github` and
review any preservation/force warning before replacing a customized workflow.

Outside this workflow, `validate` and `audit` still prefer an available local
`main`/`master` range, then use a recent first-parent boundary. This local fallback
is a convenience, not a guarantee that every PR commit was checked. Pass
`--range <base-sha>..<head-sha>` when the complete range matters.

Actual merge commits pushed to the base branch remain subject to the existing
trailer policy. Give those commits trailers or use a merge strategy consistent
with your policy; the PR range only excludes GitHub's temporary synthetic merge.

## Evidence Gating

When your repo has an `.ai/` directory with metric ceilings defined, the CI workflow automatically validates those ceilings using `charter adf evidence --auto-measure --ci`.

This means LOC limits, module size constraints, and any other metrics you define in your ADF modules are enforced at merge time — not just at dev time.

**Constraint semantics in CI:**
- `value < ceiling` — PASS
- `value === ceiling` — WARN (surfaces in report, does not block)
- `value > ceiling` — FAIL (exits 1, blocks merge)

When a ceiling fails, text output ends with a repair block: the file, the measured number against its ceiling, the module that declares the ceiling, the smallest repair, the first test to run and the command to rerun the gate. Changing a ceiling is the owner's decision, not a repair. See [`charter adf evidence`](./cli-reference.md#charter-adf-evidence).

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
