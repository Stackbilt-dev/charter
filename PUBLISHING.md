# Publishing Guide

This is the operator runbook for publishing Charter packages to npm.

## Scope

Publishable packages:
- `@stackbilt/types`
- `@stackbilt/core`
- `@stackbilt/adf`
- `@stackbilt/git`
- `@stackbilt/classify`
- `@stackbilt/validate`
- `@stackbilt/drift`
- `@stackbilt/blast`
- `@stackbilt/surface`
- `@stackbilt/policies`
- `@stackbilt/ci`
- `@stackbilt/cli`
- `@stackbilt/scaffold-core`

Repository root package (`charter`) is private and must not be published.

## Phase 1: Preflight (You Run This)

1. Ensure clean working tree:

```bash
git status
```

2. Ensure npm auth:

```bash
npm whoami
```

3. Ensure release gates pass:

```bash
pnpm install
pnpm run clean
pnpm run docs:check
pnpm run docs:oss:check
pnpm run supply-chain:check
pnpm run build
pnpm run typecheck
pnpm run test
pnpm run publish:check
pnpm run install:smoke
pnpm run pins:check
pnpm run spec:check
```

`pins:check` asks npm whether the ranges scaffolds pin for packages released from other repos (`@stackbilt/contracts`, `@stackbilt/audit-chain`, `@stackbilt/llm-providers`) still take each one's latest version. A caret stops at the next minor on 0.x and at the next major on 1.x and later, so after such a package publishes one, raise its range in `packages/scaffold-core/src/first-party-versions.ts`. The release workflow runs it again for a pushed tag before releasing anything.

`spec:check` asks GitHub whether the copy of the [ADF spec](https://github.com/adf-spec/adf)'s conformance fixtures in `packages/adf/src/__tests__/__fixtures__/adf-spec` is that of the spec's main branch. When it is not (exit code 1), run `node scripts/check-spec-fixtures.mjs --write`, then the tests, and commit the copy. Exit code 2 means it could not check: without `GITHUB_TOKEN` in the environment, GitHub allows 60 calls an hour. CI runs it on pushes to main; the release workflow does not.

## Phase 2: Version Bump

Use one synchronized version for all `@stackbilt/*` packages until multi-version strategy is introduced.

1. Set new version in each `packages/*/package.json`.

```bash
# Example: bump all packages to 0.4.0
for pkg in packages/*/package.json; do
  sed -i 's/"version": ".*"/"version": "0.4.0"/' "$pkg"
done
```

2. Set `STACKBILT_CLI_RANGE` in `packages/scaffold-core/src/first-party-versions.ts` to `^<new version>`, the `@stackbilt/cli` range scaffolds pin. A test fails until it matches `packages/cli/package.json`.

```bash
sed -i "s/STACKBILT_CLI_RANGE = '\^[^']*'/STACKBILT_CLI_RANGE = '^0.4.0'/" packages/scaffold-core/src/first-party-versions.ts
pnpm exec vitest run packages/scaffold-core/src/__tests__/first-party-versions.test.ts
```

For a pushed tag, the release workflow releases nothing (no GitHub Release, no npm publish) when the pin doesn't match it.

> **Note:** Published package `dependencies` must not contain `workspace:`
> protocol specifiers. Use concrete semver ranges (for example, `"^0.4.0"`).

## Phase 3: Artifact Validation (Required)

1. Verify packed package manifests do not contain `workspace:` dependency specifiers:

```bash
pnpm run publish:check
```

2. Verify the dependency audit is clean:

```bash
pnpm run supply-chain:check
```

3. Verify packed package manifests and install behavior:

```bash
pnpm run publish:check
pnpm run install:smoke
```

4. Dry-run packed contents per package:

```bash
(cd packages/types && pnpm pack --dry-run)
(cd packages/core && pnpm pack --dry-run)
(cd packages/adf && pnpm pack --dry-run)
(cd packages/git && pnpm pack --dry-run)
(cd packages/classify && pnpm pack --dry-run)
(cd packages/validate && pnpm pack --dry-run)
(cd packages/drift && pnpm pack --dry-run)
(cd packages/blast && pnpm pack --dry-run)
(cd packages/surface && pnpm pack --dry-run)
(cd packages/policies && pnpm pack --dry-run)
(cd packages/ci && pnpm pack --dry-run)
(cd packages/cli && pnpm pack --dry-run)
(cd packages/scaffold-core && pnpm pack --dry-run)
```

5. Verify CLI behavior before publish:

```bash
node packages/cli/dist/bin.js --version
node packages/cli/dist/bin.js
node packages/cli/dist/bin.js why
node packages/cli/dist/bin.js --help
node packages/cli/dist/bin.js setup --detect-only --format json
node packages/cli/dist/bin.js setup --format json --yes
node packages/cli/dist/bin.js doctor --format json
node packages/cli/dist/bin.js validate --format json --ci
node packages/cli/dist/bin.js drift --format json --ci
node packages/cli/dist/bin.js audit --format json
node packages/cli/dist/bin.js adf init
node packages/cli/dist/bin.js adf fmt .ai/core.adf
node packages/cli/dist/bin.js adf bundle --task "test task" --format json
node packages/cli/dist/bin.js blast packages/types/src/index.ts --format json
node packages/cli/dist/bin.js surface --format json
```

When reviewing detect output, confirm:
- `suggestedPreset` and `selectedPreset` are sensible for the repo layout.
- `detected.sources` includes expected manifests (root and nested where applicable).

## Phase 4: Publish (Dependency Order)

Publish in this order:

1. `@stackbilt/types`
2. `@stackbilt/core`, `@stackbilt/adf`, `@stackbilt/git`, `@stackbilt/classify`, `@stackbilt/validate`, `@stackbilt/drift`, `@stackbilt/blast`, `@stackbilt/surface`, `@stackbilt/policies`, `@stackbilt/ci`
3. `@stackbilt/cli`
4. `@stackbilt/scaffold-core`

`@stackbilt/blast` and `@stackbilt/surface` are zero-dependency and can be published in any order relative to the other standalone analyzers. They are only required at publish time by `@stackbilt/cli`.

```bash
# All packages declare publishConfig.access: "public", so --access flag is not needed.
pnpm --filter @stackbilt/types publish
pnpm --filter @stackbilt/core publish
pnpm --filter @stackbilt/adf publish
pnpm --filter @stackbilt/git publish
pnpm --filter @stackbilt/classify publish
pnpm --filter @stackbilt/validate publish
pnpm --filter @stackbilt/drift publish
pnpm --filter @stackbilt/blast publish
pnpm --filter @stackbilt/surface publish
pnpm --filter @stackbilt/policies publish
pnpm --filter @stackbilt/ci publish
pnpm --filter @stackbilt/cli publish
pnpm --filter @stackbilt/scaffold-core publish
```

## Phase 5: Post-Publish Verification

In a clean external repo:

```bash
npx @stackbilt/cli@latest --version
npx @stackbilt/cli@latest
npx @stackbilt/cli@latest why
npx @stackbilt/cli@latest setup --detect-only --format json
npx @stackbilt/cli@latest setup --ci github
npx @stackbilt/cli@latest doctor --format json
npx @stackbilt/cli@latest validate --format json --ci
npx @stackbilt/cli@latest drift --format json --ci
npx @stackbilt/cli@latest audit --format json
```

Confirm:
- `.charter/` scaffold exists.
- workflow file is generated when requested.
- behavior matches docs and exit-code contract.
- mixed-stack repos are detected correctly, or can be corrected with explicit `--preset fullstack`.

Release completion gates (required before declaring release complete):

1. GitHub artifacts:
   - release exists for the tag (for example `v0.16.0`)
   - `release.yml` run for the tag is `success`
2. npm publication:
   - all workspace packages are resolvable at the target version
3. tracker hygiene:
   - release-scoped issues/PR follow-ups are closed or explicitly carried forward

Example npm verification command for a target version:

```bash
VERSION=0.16.0
for p in types core adf git classify validate drift blast surface policies ci cli scaffold-core; do
  npm view "@stackbilt/${p}@${VERSION}" version
done
```

## Release Artifacts

After successful publish:
1. Create git tag (for example `v0.1.1`).
2. Publish release notes summarizing user-visible changes.
3. Update `CHANGELOG.md`.

If the `release.yml` run for the pushed tag stops at `check-scaffold-pins` after Phase 4 published to npm (for example, a package released from another repo published a version its pin doesn't take since Phase 1), npm has the packages but there is no GitHub Release. To finish the release, run the Release workflow by hand (`workflow_dispatch`) with the tag: it skips that check, and `publish-npm` skips packages already published at the version. Raise the pin in the next release.

## Rollback

If a bad version ships:
1. Publish a patch fix immediately.
2. Deprecate broken version(s):

```bash
npm deprecate @stackbilt/cli@<bad_version> "Broken release: use <fixed_version>"
```

3. Call out corrective version in release notes.
