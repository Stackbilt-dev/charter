/**
 * charter setup
 *
 * One-command bootstrap for local governance checks.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { CLIOptions } from '../index';
import { CLIError } from '../index';
import { EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { isAbsoluteAnywhere, trimTrailing } from '../untrusted-path';
import { initExitCode, initializeCharter, printInitChanges, type StackPreset } from './init';
import { addsVendorCheckStep, applyGovernanceWorkflow, canRefreshSilently, describeRefresh, vendorCheckWarning } from './github-workflow';
import type { PackageManagerChange, WorkflowKeepReason } from './github-workflow';
import packageJson from '../../package.json';
import { GITHUB_COMMIT_RANGE_SCRIPT } from './github-commit-range';
import { stringifyLike, stripBom } from './json-style';
import { isNpmName, safeProjectName } from './repo-text';
import { appUiLibraries, declaredDependencyNames, detectNativeLanguages, findWranglerConfig, runtimeDependencyNames, rustWebFrameworks } from './stack-evidence';

const CLI_VERSION = packageJson.version;

/**
 * How the generated workflow runs Charter (#380): through the repo's package
 * manager, from the @stackbilt/cli the install step put in node_modules. A bare
 * `npx charter` names the unrelated `charter` registry package, which npx
 * fetches when the CLI is not installed. Neither form installs anything: with no
 * local @stackbilt/cli the step fails. The npm form keeps `charter validate` in
 * the step, which doctor's CI-gate check looks for.
 */
export function workflowCharterCommand(packageManager: 'npm' | 'pnpm'): string {
  return packageManager === 'pnpm' ? 'pnpm exec charter' : 'npm exec --no --package=@stackbilt/cli -- charter';
}

export function getGithubWorkflow(packageManager: 'npm' | 'pnpm', declaredPackageManager?: string): string {
  const cli = workflowCharterCommand(packageManager);
  // Let the action read the complete pin (including a Corepack integrity suffix)
  // from package.json. Repositories without a valid pin retain the pnpm 9 fallback.
  const pnpmVersion = typeof declaredPackageManager === 'string'
    && /^pnpm@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(declaredPackageManager)
    ? '' : '\n        with:\n          version: 9';
  const installStep = packageManager === 'pnpm'
    ? `      - uses: pnpm/action-setup@v4${pnpmVersion}

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'

      - name: Install dependencies
        run: pnpm install --frozen-lockfile`
    : `      - uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install dependencies
        run: |
          if [ -f package-lock.json ]; then
            npm ci
          else
            npm install
          fi`;

  return `name: Governance Check

on:
  push:
    branches: [main, master]
  pull_request:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  governance:
    name: Charter
    if: github.event.deleted != true
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Resolve Commit Range
        id: commit_range
        shell: bash
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha || github.event.before }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha || github.sha }}
        run: |
${GITHUB_COMMIT_RANGE_SCRIPT.split('\n').map(line => `          ${line}`).join('\n')}

${installStep}

      - name: Validate Commits
        run: ${cli} validate --ci --format text --range "$CHARTER_COMMIT_RANGE"

      - name: Drift Scan
        run: ${cli} drift --ci --format text

      - name: ADF Wiring & Pointer Integrity
        run: ${cli} doctor --adf-only --ci --format text
        if: hashFiles('.ai/manifest.adf') != ''

      - name: ADF Evidence
        run: ${cli} adf evidence --auto-measure --ci --format text
        if: hashFiles('.ai/manifest.adf') != ''

      - name: Vendor Files Match .ai
        run: ${cli} adf compile --target all --check --format text
        if: hashFiles('.ai/manifest.adf') != ''

      - name: Audit Report
        run: ${cli} audit --format json --range "$CHARTER_COMMIT_RANGE" > /tmp/audit.json
        if: always() && steps.commit_range.outcome == 'success'

      - name: Refresh Score Badge
        run: ${cli} score --badge --write
        if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'

      - name: Commit Score Badge
        if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'
        run: |
          if [ -n "$(git status --porcelain -- .charter/badge.json)" ]; then
            git config user.name "github-actions[bot]"
            git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
            git add .charter/badge.json
            git commit -m "chore(charter): refresh score badge [skip ci]" -m "Governed-By: charter-score-badge"
            git push
          fi
`;
}

export interface SetupResult {
  configPath: string;
  initialized: boolean;
  /** Files replaced under --force, each backed up first: .charter/ templates (#369) and the CI workflow (#374, with `reason`). */
  replaced?: Array<{ file: string; backup: string; reason?: WorkflowKeepReason }>;
  /** Files --force did not replace because the backup failed: .charter/ templates (#369) and the CI workflow (#374, with `reason`). */
  notReplaced?: Array<{ file: string; detail: string; reason?: WorkflowKeepReason }>;
  /** Non-fatal .charter/ write problems (e.g. a .backup/.gitignore that could not be written), when any (#369). */
  warnings?: string[];
  detected: DetectionResult;
  selectedPreset: StackPreset;
  inferenceMode: 'auto' | 'preset-override' | 'fallback-conservative';
  workflow: {
    mode: 'none' | 'github';
    path?: string;
    created?: boolean;
    updated?: boolean;
    /** An existing workflow left as is without --force (#374); `reason` says why. */
    kept?: boolean;
    /** --force did not replace it because the backup failed; setup exits 1 (#374). */
    notReplaced?: boolean;
    /** Why it was kept or replaced: hand-edited, or an older Charter template whose upgrade changes CI permissions, as its static description says (#374). */
    reason?: WorkflowKeepReason;
    /** For an older Charter template: what refreshing it changes (static text, #374). */
    changes?: string;
    /** What the current template grants (static text, #374). */
    templatePermissions?: string;
    /** A refresh that switched the package manager (#374). */
    packageManagerChange?: PackageManagerChange;
    /** The steps a refresh added, by name (#497): they can fail CI where the old workflow passed. */
    addedSteps?: string[];
    /** Where the workflow was backed up before --force replaced it (#374). */
    backup?: string;
    /** Why the workflow was kept or not replaced, or a .backup/.gitignore problem (#374). */
    warning?: string;
  };
  scripts: {
    packageJsonPath?: string;
    updated: boolean;
    added: string[];
    updatedEntries: string[];
  };
  dependencies: {
    packageJsonPath?: string;
    updated: boolean;
    added: string[];
    updatedEntries: string[];
    skipped?: boolean;
    reason?: string;
  };
  mutationPlan: SetupMutationReport;
  appliedMutations: SetupMutationReport;
}

export interface SetupMutationReport {
  baseline: {
    action: 'create' | 'update' | 'noop';
    path: string;
    configHashBefore?: string;
    configHashAfter?: string;
    writesPerformed: number;
  };
  workflow: {
    action: 'create' | 'update' | 'noop' | 'skip';
    path?: string;
  };
  scripts: {
    action: 'create' | 'update' | 'noop' | 'skip';
    path?: string;
    add: string[];
    update: string[];
  };
  dependencies: {
    action: 'create' | 'update' | 'noop' | 'skip';
    path?: string;
    add: string[];
    update: string[];
    skipped: boolean;
    reason?: string;
  };
}

export interface DetectionResult {
  runtime: string[];
  frameworks: string[];
  state: string[];
  sources: string[];
  agentStandards: string[];
  monorepo: boolean;
  signals: {
    hasFrontend: boolean;
    hasBackend: boolean;
    hasWorker: boolean;
    hasCloudflare: boolean;
    hasHono: boolean;
    hasReact: boolean;
    hasVite: boolean;
    hasPnpm: boolean;
  };
  mixedStack: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  suggestedPreset: StackPreset;
  warnings: string[];
}

export interface PackageContext {
  source: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  /** package.json `private`: a package that is never published is an application or a workspace root. */
  private?: boolean;
  engines?: { node?: string; pnpm?: string };
  packageManager?: string;
  name?: string;
  /** The package.json `bin` field as written (a path or a name → path map). */
  bin?: string | Record<string, string>;
}

export async function setupCommand(options: CLIOptions, args: string[]): Promise<number> {
  const ciMode = getFlag(args, '--ci');
  const presetFlag = getFlag(args, '--preset');
  const detectOnly = args.includes('--detect-only');
  const explicitForce = args.includes('--force');
  const force = explicitForce;
  const noDependencySync = args.includes('--no-dependency-sync');

  if (ciMode && ciMode !== 'github') {
    throw new CLIError(`Unsupported CI target: ${ciMode}. Supported: github`);
  }

  if (presetFlag && !isValidPreset(presetFlag)) {
    throw new CLIError(`Invalid --preset value: ${presetFlag}. Use worker|frontend|backend|fullstack|docs|rust-wasm|minimal.`);
  }

  const contexts = loadPackageContexts();
  const detection = detectStack(contexts);
  const packageManager = detectPackageManager(contexts);
  const declaredPackageManager = contexts.find(ctx => ctx.source === 'package.json')?.packageManager;
  const selectedPreset: StackPreset = isValidPreset(presetFlag) ? presetFlag : detection.suggestedPreset;
  const inferenceMode = presetFlag
    ? 'preset-override'
    : detection.confidence === 'LOW'
      ? 'fallback-conservative'
      : 'auto';

  if (detectOnly) {
    if (options.format === 'json') {
      console.log(JSON.stringify({
        detected: detection,
        selectedPreset,
        inferenceMode,
      }, null, 2));
    } else {
      console.log('');
      console.log('  Stack detection result');
      console.log(`  Runtime: ${detection.runtime.join(', ') || 'none detected'}`);
      console.log(`  Frameworks: ${detection.frameworks.join(', ') || 'none detected'}`);
      console.log(`  State: ${detection.state.join(', ') || 'none detected'}`);
      console.log(`  Sources: ${detection.sources.join(', ') || 'none'}`);
      console.log(`  Agent standards: ${detection.agentStandards.join(', ') || 'none detected'}`);
      console.log(`  Monorepo: ${detection.monorepo ? 'yes' : 'no'}`);
      console.log(`  Confidence: ${detection.confidence}`);
      console.log(`  Selected preset: ${selectedPreset} (${inferenceMode})`);
      if (detection.mixedStack) {
        console.log('  Mixed stack detected (frontend/backend split or multi-runtime). Recommended preset: fullstack');
        console.log('  Example: charter setup --preset fullstack --ci github --yes');
      }
      for (const warning of detection.warnings) {
        console.log(`  Warning: ${warning}`);
      }
      console.log('');
    }
    return EXIT_CODE.SUCCESS;
  }

  const baselinePath = path.join(options.configPath, 'config.json');
  const configHashBefore = hashFileIfExists(baselinePath);
  const baselinePlan = planBaselineMutation(baselinePath, explicitForce);
  const workflowPath = path.join('.github', 'workflows', 'charter-governance.yml');
  const workflowPlan = ciMode === 'github'
    ? planManagedFile(workflowPath, getGithubWorkflow(packageManager, declaredPackageManager), explicitForce)
    : { action: 'skip' as const };
  const manifestPlan = syncPackageManifest(selectedPreset, !noDependencySync, false);

  // #369: without --force each missing file is created and existing ones are kept;
  // --force replaces a differing file only after backing it up to .charter/.backup/.
  const initResult = initializeCharter(options.configPath, explicitForce, {
    preset: selectedPreset,
    projectName: inferProjectName(contexts),
    features: {
      cloudflare: detection.signals.hasCloudflare,
      hono: detection.signals.hasHono,
      react: detection.signals.hasReact,
      vite: detection.signals.hasVite,
    },
  });
  const configHashAfter = hashFileIfExists(baselinePath);
  const baselineAppliedAction: SetupMutationReport['baseline']['action'] =
    !configHashBefore && !!configHashAfter
      ? 'create'
      : configHashBefore !== configHashAfter
        ? 'update'
        : 'noop';

  const result: SetupResult = {
    configPath: options.configPath,
    initialized: initResult.created,
    ...(initResult.replaced.length > 0 ? { replaced: initResult.replaced } : {}),
    ...(initResult.notReplaced.length > 0 ? { notReplaced: initResult.notReplaced } : {}),
    ...(initResult.warnings && initResult.warnings.length > 0 ? { warnings: initResult.warnings } : {}),
    detected: detection,
    selectedPreset,
    inferenceMode,
    workflow: {
      mode: ciMode === 'github' ? 'github' : 'none',
    },
    scripts: {
      updated: false,
      added: [],
      updatedEntries: [],
    },
    dependencies: {
      updated: false,
      added: [],
      updatedEntries: [],
    },
    mutationPlan: {
      baseline: {
        action: baselinePlan.action,
        path: baselinePath.replace(/\\/g, '/'),
        configHashBefore: configHashBefore || undefined,
        configHashAfter: configHashBefore || undefined,
        writesPerformed: 0,
      },
      workflow: {
        action: workflowPlan.action,
        path: ciMode === 'github' ? workflowPath.replace(/\\/g, '/') : undefined,
      },
      scripts: manifestPlan.report.scripts,
      dependencies: manifestPlan.report.dependencies,
    },
    appliedMutations: {
      baseline: {
        action: baselineAppliedAction,
        path: baselinePath.replace(/\\/g, '/'),
        configHashBefore: configHashBefore || undefined,
        configHashAfter: configHashAfter || undefined,
        writesPerformed: initResult.writesPerformed,
      },
      workflow: {
        action: 'skip',
      },
      scripts: {
        action: 'skip',
        add: [],
        update: [],
      },
      dependencies: {
        action: 'skip',
        add: [],
        update: [],
        skipped: noDependencySync,
        reason: noDependencySync ? '--no-dependency-sync' : undefined,
      },
    },
  };

  let workflowNotReplaced = false;
  let workflowNote = '';
  if (ciMode === 'github') {
    // #374: refresh only a safe Charter template; any other workflow is kept,
    // or under --force backed up to .charter/.backup/ and replaced.
    const workflow = applyGovernanceWorkflow(workflowPath, getGithubWorkflow(packageManager, declaredPackageManager), {
      force,
      configDir: options.configPath,
      command: 'setup',
      packageManager,
    });
    const workflowFile = workflowPath.split(path.sep).join('/');
    if (workflow.action === 'replaced') workflowNote = workflow.note;
    // The generated step checks .ai/, whatever --ai-dir says.
    const vendorWarning = vendorCheckWarning(addsVendorCheckStep(workflow), '.ai');
    const warning = [('warning' in workflow ? workflow.warning : undefined), vendorWarning].filter(Boolean).join(' ');
    const created = workflow.action === 'created';
    const updated = workflow.action === 'updated' || workflow.action === 'replaced';
    workflowNotReplaced = workflow.action === 'not-replaced';

    result.workflow = {
      mode: 'github',
      path: workflowPath,
      created,
      updated,
      ...(workflow.action === 'kept' ? { kept: true } : {}),
      ...(workflow.action === 'not-replaced' ? { notReplaced: true } : {}),
      ...('reason' in workflow ? { reason: workflow.reason } : {}),
      ...('changes' in workflow && workflow.changes ? { changes: workflow.changes } : {}),
      ...('templatePermissions' in workflow ? { templatePermissions: workflow.templatePermissions } : {}),
      ...('packageManagerChange' in workflow && workflow.packageManagerChange ? { packageManagerChange: workflow.packageManagerChange } : {}),
      ...('addedSteps' in workflow && workflow.addedSteps ? { addedSteps: workflow.addedSteps } : {}),
      ...(workflow.action === 'replaced' ? { backup: workflow.backup } : {}),
      // Both warnings, when --force's backup .gitignore failed and the vendor-file step would fail.
      ...(warning ? { warning } : {}),
    };
    if (workflow.action === 'not-replaced') {
      result.notReplaced = [...(result.notReplaced ?? []), { file: workflowFile, detail: workflow.warning, reason: workflow.reason }];
    } else if (workflow.action === 'replaced') {
      result.replaced = [...(result.replaced ?? []), { file: workflowFile, backup: workflow.backup, reason: workflow.reason }];
    }
    result.appliedMutations.workflow = {
      action: created ? 'create' : updated ? 'update' : 'noop',
      path: workflowPath.replace(/\\/g, '/'),
    };
  }

  const manifestApplied = syncPackageManifest(selectedPreset, !noDependencySync, true);
  result.scripts = manifestApplied.legacy.scripts;
  result.dependencies = manifestApplied.legacy.dependencies;
  result.appliedMutations.scripts = manifestApplied.report.scripts;
  result.appliedMutations.dependencies = manifestApplied.report.dependencies;

  // Advisory: suggest bootstrap when .ai/ is missing
  const hasAiManifest = fs.existsSync(path.resolve('.ai', 'manifest.adf'));

  if (options.format === 'json') {
    const jsonResult = hasAiManifest ? result : { ...result, suggestion: 'bootstrap' };
    console.log(JSON.stringify(jsonResult, null, 2));
    return workflowNotReplaced ? EXIT_CODE.POLICY_VIOLATION : initExitCode(initResult);
  }

  console.log('  Governance guardrails are now active for this repo.');
  console.log(`  Baseline path: ${result.configPath}`);
  console.log(`  Baseline created: ${result.initialized ? 'yes' : 'already present'}`);
  // #369: name what was created, replaced or kept, as charter init does.
  printInitChanges(initResult, !initResult.created);
  console.log(`  Stack preset: ${result.selectedPreset} (${result.inferenceMode})`);
  console.log(`  Detection confidence: ${result.detected.confidence}`);
  if (result.detected.mixedStack) {
    console.log('  Mixed stack detected (frontend/backend split or multi-runtime).');
    console.log('  Recommendation: use --preset fullstack when frontend exists under client/ or apps/web.');
  }
  for (const warning of result.detected.warnings) {
    console.log(`  Detection warning: ${warning}`);
  }

  if (result.workflow.mode === 'github') {
    const workflowState = result.workflow.created
      ? 'enabled'
      : result.workflow.backup
        ? `replaced, backup: ${result.workflow.backup}${workflowNote ? `; ${workflowNote}` : ''}`
        : result.workflow.updated
          ? `updated${describeRefresh(result.workflow.packageManagerChange, result.workflow.addedSteps)}`
          : result.workflow.notReplaced
            ? 'not replaced (backup failed)'
            : result.workflow.kept
              ? result.workflow.reason === 'would-widen-permissions'
                ? 'kept (older Charter template; upgrading it changes CI permissions, see warning)'
                : 'kept (not the Charter template)'
              : 'already present';
    console.log(`  CI policy gate: ${workflowState} (${result.workflow.path})`);
    if (result.workflow.warning) console.log(`  Warning: ${result.workflow.warning}`);
  }
  if (result.scripts.updated) {
    const added = result.scripts.added.length > 0 ? `added [${result.scripts.added.join(', ')}]` : '';
    const updated = result.scripts.updatedEntries.length > 0 ? `updated [${result.scripts.updatedEntries.join(', ')}]` : '';
    console.log(`  Package scripts synced: ${[added, updated].filter(Boolean).join('; ')} (${result.scripts.packageJsonPath})`);
  }
  if (result.dependencies.updated) {
    const added = result.dependencies.added.length > 0 ? `added [${result.dependencies.added.join(', ')}]` : '';
    const updated = result.dependencies.updatedEntries.length > 0 ? `updated [${result.dependencies.updatedEntries.join(', ')}]` : '';
    console.log(`  Package dependencies synced: ${[added, updated].filter(Boolean).join('; ')} (${result.dependencies.packageJsonPath})`);
  } else if (result.dependencies.skipped) {
    console.log(`  Package dependency sync skipped: ${result.dependencies.reason}`);
  }

  console.log('');
  console.log('  What this gives you immediately:');
  console.log('    - Merge-time checks for risky changes without governance links');
  console.log('    - Drift detection against your blessed stack');
  console.log('    - Audit-ready governance evidence from repo history');
  console.log('');
  console.log('  Run now:');
  console.log('    1. charter classify "<planned change summary>"');
  console.log('    2. charter hook install --commit-msg');
  console.log('    3. charter validate --format text');
  console.log('    4. charter drift --format text');
  console.log('    5. charter audit --format text');
  console.log('    6. charter adf bundle --task "<your task>"  # compile ADF context before an agent session');
  console.log('');
  console.log('  Adoption ramp option:');
  console.log('    - Set "validation.citationStrictness": "WARN" in .charter/config.json for an initial non-blocking trailer policy.');
  console.log('    - Keep "git.trailerThreshold" at HIGH initially, then tighten based on team maturity.');

  if (!hasAiManifest) {
    console.log('');
    console.log('  \u{1F4A1} No .ai/ found. Run `charter bootstrap` for full onboarding (ADF + CI + hooks).');
  }

  // --force with every needed backup failed replaced nothing: exit 1, as charter init --force does.
  // A workflow --force could not replace because its backup failed also exits 1 (#374).
  return workflowNotReplaced ? EXIT_CODE.POLICY_VIOLATION : initExitCode(initResult);
}

export function detectStack(contexts: PackageContext[]): DetectionResult {
  if (contexts.length === 0) {
    // Pure-native repo: no package.json found anywhere. Check for Cargo.toml
    // before returning a blind fullstack guess — a Rust repo getting a React/CF
    // stack suggestion is worse than wrong, it's actively misleading.
    if (fs.existsSync(path.resolve('Cargo.toml'))) {
      let cargoContent = '';
      try { cargoContent = fs.readFileSync(path.resolve('Cargo.toml'), 'utf-8'); } catch { /* ignore */ }
      const isWasm = /wasm-bindgen|wasm-pack|wasm32/.test(cargoContent);
      const agentStandards = AGENT_FILES.filter((f) => fs.existsSync(path.resolve(f)));
      // A web framework in Cargo.toml makes it a service: the backend preset, as before.
      const rustWeb = isWasm ? [] : rustWebFrameworks(cargoContent);
      return {
        runtime: ['rust'],
        frameworks: rustWeb,
        state: [],
        sources: ['Cargo.toml'],
        agentStandards,
        monorepo: false,
        signals: {
          hasFrontend: false,
          hasBackend: rustWeb.length > 0,
          hasWorker: false,
          hasCloudflare: false,
          hasHono: false,
          hasReact: false,
          hasVite: false,
          hasPnpm: false,
        },
        mixedStack: false,
        confidence: 'HIGH',
        // Rust with no web framework says nothing about services, APIs or databases: neutral scaffold.
        suggestedPreset: isWasm ? 'rust-wasm' : rustWeb.length > 0 ? 'backend' : 'minimal',
        warnings: isWasm || rustWeb.length > 0 ? [] : ['Rust project detected; no wasm-bindgen/wasm-pack or web framework signals found — using the minimal preset (no stack modules)'],
      };
    }

    // No package.json: name the languages the repo's own manifests name, and
    // nothing else. It is not a full-stack TypeScript app.
    const native = detectNativeLanguages();
    return {
      runtime: native.map((n) => n.language),
      frameworks: [],
      state: [],
      sources: native.map((n) => n.source),
      agentStandards: [],
      monorepo: false,
      signals: {
        hasFrontend: false,
        hasBackend: false,
        hasWorker: false,
        hasCloudflare: false,
        hasHono: false,
        hasReact: false,
        hasVite: false,
        hasPnpm: false,
      },
      mixedStack: false,
      confidence: native.length > 0 ? 'MEDIUM' : 'LOW',
      suggestedPreset: 'minimal',
      warnings: [],
    };
  }

  // Packages under examples/, tests/ and the like are not the product, and a
  // server or UI framework that is only a devDependency is test tooling.
  const depNames = declaredDependencyNames(contexts);
  const runtimeNames = runtimeDependencyNames(contexts);
  const NEEDED_AT_RUNTIME = new Set([...BACKEND_FRAMEWORKS, 'react', 'vue']);
  // An application (private, with a bundler) keeps React or Vue in devDependencies and is still built with it.
  const appUi = appUiLibraries(contexts);
  const isStack = (dep: string) => (NEEDED_AT_RUNTIME.has(dep) ? runtimeNames : depNames).has(dep) || appUi.has(dep);

  // vitest runs on vite, so vite next to vitest is a test-runner signal unless the
  // repo has a vite app (an index.html or vite.config.*) (#449).
  const viteIsFrontend = depNames.has('vite') && (!depNames.has('vitest') || hasViteApp(contexts));
  const frontendDeps = ['next', 'react', 'vite', 'vue', '@angular/core', 'svelte']
    .filter((dep) => dep !== 'vite' || viteIsFrontend);
  const hasFrontendDep = frontendDeps.some(isStack);
  const hasFrontendPathSignals = hasAnyPath(['client', 'frontend', 'apps/web', 'web']);
  const hasFrontend = hasFrontendDep || hasFrontendPathSignals;
  const hasBackend = BACKEND_FRAMEWORKS.some(isStack);
  // wrangler as a devDependency alone is one test runtime among several (hono);
  // with a wrangler config, or as a runtime dependency, the repo is a Worker.
  const WORKER_DEPS = ['wrangler', '@cloudflare/workers-types'];
  // The config may be one folder down (worker/wrangler.toml), also beside Hono or
  // React; one in a folder named for a site (website/wrangler.toml) is the docs site.
  const hasWorker = hasAny(runtimeNames, WORKER_DEPS)
    || (hasAny(depNames, WORKER_DEPS) && findWranglerConfig(contexts) !== undefined);

  const hasCloudflare = hasWorker;
  const hasHono = isStack('hono');
  const hasReact = isStack('react');
  const hasVite = hasAny(depNames, ['vite']);
  const hasPnpm = contexts.some((ctx) => !!ctx.engines?.pnpm)
    || contexts.some((ctx) => typeof ctx.packageManager === 'string' && ctx.packageManager.toLowerCase().startsWith('pnpm@'))
    || fs.existsSync(path.resolve('pnpm-lock.yaml'));
  const monorepo = contexts.length > 1
    || fs.existsSync(path.resolve('pnpm-workspace.yaml'))
    || hasWorkspacesField();
  const agentStandards = AGENT_FILES.filter((filename) => fs.existsSync(path.resolve(filename)));

  const frameworks: string[] = [];
  const runtime: string[] = [];
  const state: string[] = [];

  if (hasFrontendDep) {
    frameworks.push(...frontendDeps.filter(isStack));
  }
  if (hasBackend) {
    frameworks.push(...BACKEND_FRAMEWORKS.filter(isStack));
  }
  if (hasWorker) runtime.push('edge-worker');
  if (contexts.some((ctx) => !!ctx.engines?.node) || hasAny(depNames, ['typescript', 'ts-node', 'next']) || hasAny(runtimeNames, ['express', 'fastify'])) {
    runtime.push('node');
  }
  if (hasAny(depNames, ['zustand', 'redux', '@reduxjs/toolkit', 'mobx', 'xstate'])) {
    state.push(...pick(depNames, ['zustand', 'redux', '@reduxjs/toolkit', 'mobx', 'xstate']));
  }

  const dedup = (values: string[]) => [...new Set(values)];
  const dedupRuntime = dedup(runtime);
  const mixedStack = (hasFrontend && (hasBackend || hasWorker)) || (dedupRuntime.length > 1 && hasFrontend);
  const signals = {
    hasFrontend,
    hasBackend,
    hasWorker,
    hasCloudflare,
    hasHono,
    hasReact,
    hasVite,
    hasPnpm,
  };
  const warnings: string[] = [];

  if (dedupRuntime.length > 1 && !(hasFrontend && (hasBackend || hasWorker))) {
    warnings.push('Multiple runtime families detected without clear frontend/backend split; verify preset selection.');
  }
  if (agentStandards.length > 0) {
    warnings.push(`Agent standards detected (${agentStandards.join(', ')}); align Charter policy with existing agent instructions.`);
  }

  // Worker + backend framework (e.g. hono) without frontend → worker preset
  if (hasWorker && hasBackend && !hasFrontend) {
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: 'HIGH',
      suggestedPreset: 'worker',
      warnings: [...warnings, 'Worker runtime with backend framework and no frontend — suggesting worker preset.'],
    };
  }

  if (mixedStack) {
    const isClassicMixed = hasFrontend && (hasBackend || hasWorker);
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: true,
      confidence: isClassicMixed ? 'HIGH' : 'MEDIUM',
      suggestedPreset: 'fullstack',
      warnings,
    };
  }
  if (hasWorker && !hasFrontend && !hasBackend) {
    // Distinguish static sites that deploy via Wrangler (e.g. Astro docs) from actual Workers apps.
    if (isStaticWorkerSite()) {
      return {
        runtime: dedupRuntime,
        frameworks: dedup(frameworks),
        state: dedup(state),
        sources: contexts.map((c) => c.source),
        agentStandards,
        monorepo,
        signals,
        mixedStack: false,
        confidence: 'HIGH',
        suggestedPreset: 'docs' as StackPreset,
        warnings: [...warnings, 'wrangler.toml detected with static assets config and no worker entrypoint — suggesting docs preset.'],
      };
    }
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: 'HIGH',
      suggestedPreset: 'worker',
      warnings,
    };
  }
  if (hasFrontend) {
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: warnings.length > 0 ? 'MEDIUM' : 'HIGH',
      suggestedPreset: 'frontend',
      warnings,
    };
  }
  if (hasBackend) {
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: warnings.length > 0 ? 'MEDIUM' : 'HIGH',
      suggestedPreset: 'backend',
      warnings,
    };
  }
  if (runtime.length > 0 || state.length > 0) {
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: 'MEDIUM',
      // A runtime with no framework is a library or a tool, not a full-stack app.
      suggestedPreset: 'minimal',
      warnings,
    };
  }
  // Docs/planning workspace detection — no code frameworks, documentation-heavy
  const hasDocsDirs = hasAnyPath(['docs', 'ADR', 'adrs', 'decisions', 'papers', 'rfcs']);
  const mostlyMarkdown = checkMostlyMarkdown();
  if (!hasFrontend && !hasBackend && !hasWorker && (hasDocsDirs || mostlyMarkdown)) {
    return {
      runtime: dedupRuntime,
      frameworks: dedup(frameworks),
      state: dedup(state),
      sources: contexts.map((c) => c.source),
      agentStandards,
      monorepo,
      signals,
      mixedStack: false,
      confidence: hasDocsDirs ? 'HIGH' : 'MEDIUM',
      suggestedPreset: 'docs' as StackPreset,
      warnings,
    };
  }

  return {
    runtime: dedupRuntime,
    frameworks: dedup(frameworks),
    state: dedup(state),
    sources: contexts.map((c) => c.source),
    agentStandards,
    monorepo,
    signals,
    mixedStack: false,
    confidence: 'LOW',
    suggestedPreset: 'minimal',
    warnings,
  };
}

const BACKEND_FRAMEWORKS = ['express', 'fastify', 'nestjs', '@nestjs/core', 'koa', 'hono'];
/** Instructions for agents, which Charter itself writes on bootstrap: they say nothing about the kind of project. */
const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];

export function loadPackageContexts(): PackageContext[] {
  const candidates = new Set<string>(['package.json']);

  for (const dir of ['client', 'frontend', 'web', 'worker', 'src', 'app']) {
    candidates.add(path.join(dir, 'package.json'));
  }
  candidates.add(path.join('apps', 'web', 'package.json'));

  const appsDir = path.resolve('apps');
  if (fs.existsSync(appsDir)) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.add(path.join('apps', entry.name, 'package.json'));
      }
    }
  }
  const packagesDir = path.resolve('packages');
  if (fs.existsSync(packagesDir)) {
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.add(path.join('packages', entry.name, 'package.json'));
      }
    }
  }
  for (const workspaceManifest of resolvePnpmWorkspacePackageJsons()) {
    candidates.add(workspaceManifest);
  }
  for (const workspaceManifest of resolveNpmWorkspacePackageJsons()) {
    candidates.add(workspaceManifest);
  }

  const contexts: PackageContext[] = [];
  for (const relativePath of candidates) {
    const absolutePath = path.resolve(relativePath);
    if (!fs.existsSync(absolutePath)) continue;
    try {
      // A UTF-8 BOM is not JSON, but editors write it: the file still counts.
      const parsed = JSON.parse(fs.readFileSync(absolutePath, 'utf-8').replace(/^\uFEFF/, '')) as Omit<PackageContext, 'source'>;
      contexts.push({
        source: relativePath.replace(/\\/g, '/'),
        dependencies: parsed.dependencies,
        devDependencies: parsed.devDependencies,
        peerDependencies: parsed.peerDependencies,
        private: parsed.private === true,
        engines: parsed.engines,
        packageManager: parsed.packageManager,
        name: parsed.name,
        bin: parsed.bin,
      });
    } catch {
      // ignore malformed package file
    }
  }

  return contexts;
}

export function detectPackageManager(contexts: PackageContext[]): 'npm' | 'pnpm' {
  const root = contexts.find((ctx) => ctx.source === 'package.json');
  if (root?.engines?.pnpm || fs.existsSync(path.resolve('pnpm-lock.yaml'))) {
    return 'pnpm';
  }
  if (typeof root?.packageManager === 'string' && root.packageManager.toLowerCase().startsWith('pnpm@')) {
    return 'pnpm';
  }
  return 'npm';
}

function resolvePnpmWorkspacePackageJsons(): string[] {
  const workspaceFile = path.resolve('pnpm-workspace.yaml');
  if (!fs.existsSync(workspaceFile)) return [];

  let content = '';
  try {
    content = fs.readFileSync(workspaceFile, 'utf-8');
  } catch {
    return [];
  }

  return expandWorkspacePackageJsonGlobs(parsePnpmWorkspaceGlobs(content));
}

function resolveNpmWorkspacePackageJsons(): string[] {
  const rootPkgPath = path.resolve('package.json');
  if (!fs.existsSync(rootPkgPath)) return [];
  let pkg: { workspaces?: unknown };
  try {
    pkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf-8')) as { workspaces?: unknown };
  } catch {
    return [];
  }
  const raw = pkg.workspaces;
  const globs: string[] = Array.isArray(raw)
    ? (raw as unknown[]).filter((g): g is string => typeof g === 'string')
    : Array.isArray((raw as { packages?: unknown })?.packages)
      ? ((raw as { packages: unknown[] }).packages).filter((g): g is string => typeof g === 'string')
      : [];
  return expandWorkspacePackageJsonGlobs(globs);
}

/**
 * The package.json files a list of workspace entries names. A cloned repo writes the list, and
 * entries that spell one directory differently (`./**`, `././**`, `.//**\/x`, `Packages/**` on Windows and
 * macOS) would each walk it again, so each directory an entry names is expanded once, and a walk reads each
 * directory from disk at most once. Entries naming different directories inside one tree (`a/**`, `a/b/**`)
 * still each go over their part of it, from memory.
 */
function expandWorkspacePackageJsonGlobs(globs: string[]): string[] {
  const seen: WorkspaceGlobCache = { globs: new Map(), dirs: new Map() };
  const resolved = new Set<string>();
  for (const glob of globs) {
    for (const match of expandWorkspacePackageJsonGlob(glob, seen)) resolved.add(match);
  }
  return [...resolved];
}

interface WorkspaceGlobCache {
  /** Results by kind of entry and absolute directory. */
  globs: Map<string, string[]>;
  /** For each directory read so far: whether it holds a package.json, and the subdirectories to walk. */
  dirs: Map<string, { manifest: boolean; children: string[] }>;
}

function hasWorkspacesField(): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8')) as { workspaces?: unknown };
    const ws = pkg.workspaces;
    if (Array.isArray(ws)) return ws.length > 0;
    if (ws && typeof ws === 'object') {
      const pkgs = (ws as { packages?: unknown[] }).packages;
      return Array.isArray(pkgs) && pkgs.length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * The value of a `- 'glob'` list item, or null. What `/^\s*-\s*['"]?([^'"]+)['"]?\s*$/` matched, without its
 * cubic time on a long run of spaces before a quote (a committed file could stall Charter). An item that is
 * only spaces now gives null, not an empty glob.
 */
export function pnpmWorkspaceListItem(line: string): string | null {
  let item = line.trim();
  if (!item.startsWith('-')) return null;
  item = item.slice(1).trim();
  if (item.startsWith("'") || item.startsWith('"')) item = item.slice(1);
  if (item.endsWith("'") || item.endsWith('"')) item = item.slice(0, -1);
  return item.trim() === '' || /['"]/.test(item) ? null : item.trim();
}

function parsePnpmWorkspaceGlobs(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const globs: string[] = [];
  let inPackagesBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inPackagesBlock) {
      if (trimmed === 'packages:') {
        inPackagesBlock = true;
      }
      continue;
    }

    if (trimmed.length > 0 && !line.startsWith(' ') && !line.startsWith('\t') && !line.trimStart().startsWith('-')) {
      break;
    }

    const glob = pnpmWorkspaceListItem(line);
    if (glob) globs.push(glob);
  }

  return globs;
}

/**
 * The package.json files a workspace entry names. Entries are relative to the workspace root, and a
 * cloned repo writes them, so an absolute or network path is ignored (see isAbsoluteAnywhere).
 */
function expandWorkspacePackageJsonGlob(globPattern: string, seen: WorkspaceGlobCache): string[] {
  if (isAbsoluteAnywhere(globPattern)) return [];
  const normalized = trimTrailing(globPattern.replace(/\\/g, '/'), '/');
  if (normalized.length === 0) return [];

  if (!normalized.includes('*')) {
    return maybePackageJsonPathsForDir(path.resolve(normalized), normalized);
  }

  if (normalized.endsWith('/*')) {
    const root = normalized.slice(0, -2);
    const rootAbsolute = path.resolve(root);
    const dir = workspaceDirKey(rootAbsolute);
    if (dir === null) return [];
    const key = `*\0${dir}`;
    const cached = seen.globs.get(key);
    if (cached) return cached;
    seen.globs.set(key, []);
    const results: string[] = [];
    for (const entry of fs.readdirSync(rootAbsolute, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const relative = path.posix.join(root, entry.name);
      results.push(...maybePackageJsonPathsForDir(path.resolve(relative), relative));
    }
    seen.globs.set(key, results);
    return results;
  }

  if (normalized.includes('/**')) {
    const root = normalized.split('/**')[0];
    const rootAbsolute = path.resolve(root);
    const dir = workspaceDirKey(rootAbsolute);
    if (dir === null) return [];
    const key = `**\0${dir}`;
    const cached = seen.globs.get(key);
    if (cached) return cached;
    seen.globs.set(key, []);
    const results = collectPackageJsonsRecursive(rootAbsolute, seen.dirs)
      .map((absolute) => path.relative(process.cwd(), absolute).replace(/\\/g, '/'));
    seen.globs.set(key, results);
    return results;
  }

  return [];
}

/**
 * The cache key for the directory at `absolute`, or null if there is none. Keyed on the directory itself, not
 * its spelling: on Windows and macOS `packages`, `Packages` and `PACKAGES` are one directory, and a key built
 * from the path let a list of such spellings walk the tree once each.
 */
function workspaceDirKey(absolute: string): string | null {
  const stat = fs.statSync(absolute, { bigint: true, throwIfNoEntry: false });
  if (!stat || !stat.isDirectory()) return null;
  // Some filesystems report no inode number; key those on the path.
  return stat.ino === 0n ? `path:${absolute}` : `id:${stat.dev}:${stat.ino}`;
}

function maybePackageJsonPathsForDir(absoluteDir: string, relativeDir: string): string[] {
  const manifest = path.join(absoluteDir, 'package.json');
  if (!fs.existsSync(manifest)) return [];
  return [path.posix.join(relativeDir, 'package.json')];
}

/** Every package.json under `rootDir`, skipping node_modules and dot directories. `dirs` caches what each directory holds. */
function collectPackageJsonsRecursive(rootDir: string, dirs: WorkspaceGlobCache['dirs']): string[] {
  const results: string[] = [];
  const stack = [rootDir];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    let info = dirs.get(current);
    if (!info) {
      info = {
        manifest: fs.existsSync(path.join(current, 'package.json')),
        children: fs.readdirSync(current, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
          .map(entry => path.join(current, entry.name)),
      };
      dirs.set(current, info);
    }
    if (info.manifest) results.push(path.join(current, 'package.json'));
    for (const child of info.children) stack.push(child);
  }

  return results;
}

export function inferProjectName(contexts: PackageContext[]): string {
  // A package name is untrusted text that ends up in .ai/ and .charter/: only
  // one that follows npm's grammar is used; otherwise the folder name, reduced.
  // A root name that is not one means the folder name, not some other package's.
  const root = contexts.find((c) => c.source === 'package.json');
  const named = root?.name ? root : contexts.find((c) => isNpmName(c.name));
  return safeProjectName(named?.name, path.basename(process.cwd()));
}

function hasAny(set: Set<string>, candidates: string[]): boolean {
  return candidates.some((c) => set.has(c));
}

/** True when the root or a package directory holds an index.html or a vite.config.* file. */
function hasViteApp(contexts: PackageContext[]): boolean {
  const dirs = new Set(['.', ...contexts.map((ctx) => path.dirname(ctx.source))]);
  for (const dir of dirs) {
    const abs = path.resolve(dir);
    if (fs.existsSync(path.join(abs, 'index.html'))) return true;
    try {
      if (fs.readdirSync(abs).some((f) => /^vite\.config\.[cm]?[jt]s$/.test(f))) return true;
    } catch {
      // unreadable directory: no signal
    }
  }
  return false;
}

function hasAnyPath(paths: string[]): boolean {
  return paths.some((p) => fs.existsSync(path.resolve(p)));
}

function checkMostlyMarkdown(): boolean {
  try {
    const entries = fs.readdirSync(process.cwd());
    // Not what Charter writes: .ai/ and .charter/ start with a dot, the agent files are named.
    const visible = entries.filter(e => !e.startsWith('.') && !AGENT_FILES.includes(e));
    const mdFiles = visible.filter(e => e.endsWith('.md'));
    return visible.length > 0 && mdFiles.length / visible.length >= 0.5;
  } catch {
    return false;
  }
}

/**
 * Returns true when wrangler.toml signals a static-site deployment (assets config, no worker entrypoint).
 * These repos use Wrangler only for deployment, not to run a Workers application.
 */
function isStaticWorkerSite(): boolean {
  const wranglerPath = path.resolve('wrangler.toml');
  if (!fs.existsSync(wranglerPath)) return false;
  try {
    const toml = fs.readFileSync(wranglerPath, 'utf-8');
    const hasAssetsConfig = /^\[assets\]/m.test(toml) || /^assets\s*=/m.test(toml);
    if (!hasAssetsConfig) return false;
    const workerEntrypoints = ['src/index.ts', 'src/index.js', 'worker.ts', 'worker.js', 'src/worker.ts', 'src/worker.js'];
    const hasWorkerEntrypoint = workerEntrypoints.some(p => fs.existsSync(path.resolve(p)));
    return !hasWorkerEntrypoint;
  } catch {
    return false;
  }
}

function pick(set: Set<string>, candidates: string[]): string[] {
  return candidates.filter((c) => set.has(c));
}

function planBaselineMutation(configFilePath: string, force: boolean): { action: 'create' | 'update' | 'noop' } {
  const exists = fs.existsSync(path.resolve(configFilePath));
  if (!exists) {
    return { action: 'create' };
  }
  if (force) {
    return { action: 'update' };
  }
  return { action: 'noop' };
}

function hashFileIfExists(targetPath: string): string | null {
  const absolute = path.resolve(targetPath);
  if (!fs.existsSync(absolute)) {
    return null;
  }
  const content = fs.readFileSync(absolute);
  return createHash('sha256').update(content).digest('hex');
}

/** What applyGovernanceWorkflow will do: a Charter template with the current permissions and triggers (either package manager) is refreshed without --force; an older Charter template or a hand-edited file only under --force (#374). */
function planManagedFile(targetPath: string, content: string, force: boolean): { action: 'create' | 'update' | 'noop' } {
  const absolute = path.resolve(targetPath);
  const exists = fs.existsSync(absolute);

  if (!exists) {
    return { action: 'create' };
  }

  const current = fs.readFileSync(absolute, 'utf-8');
  if (current === content) {
    return { action: 'noop' };
  }
  return { action: force || canRefreshSilently(current, content) ? 'update' : 'noop' };
}

function isValidPreset(value: string | undefined): value is StackPreset {
  return value === 'worker' || value === 'frontend' || value === 'backend' || value === 'fullstack' || value === 'docs' || value === 'rust-wasm' || value === 'minimal';
}

export function syncPackageManifest(
  selectedPreset: StackPreset,
  syncDependencies: boolean,
  apply: boolean
): {
  report: Pick<SetupMutationReport, 'scripts' | 'dependencies'>;
  legacy: Pick<SetupResult, 'scripts' | 'dependencies'>;
} {
  const packageJsonPath = path.resolve('package.json');
  if (!fs.existsSync(packageJsonPath)) {
    return {
      report: {
        scripts: { action: 'skip', add: [], update: [] },
        dependencies: {
          action: 'skip',
          add: [],
          update: [],
          skipped: !syncDependencies,
          reason: !syncDependencies ? '--no-dependency-sync' : 'package.json not found',
        },
      },
      legacy: {
        scripts: { updated: false, added: [], updatedEntries: [] },
        dependencies: { updated: false, added: [], updatedEntries: [], skipped: !syncDependencies, reason: !syncDependencies ? '--no-dependency-sync' : 'package.json not found' },
      },
    };
  }

  try {
    const raw = fs.readFileSync(packageJsonPath, 'utf-8');
    const parsed = JSON.parse(stripBom(raw)) as { scripts?: Record<string, string>; devDependencies?: Record<string, string> };
    const scripts = parsed.scripts || {};
    const devDependencies = parsed.devDependencies || {};

    const added: string[] = [];
    const updatedEntries: string[] = [];
    const depAdded: string[] = [];
    const depUpdated: string[] = [];
    const detectCommand = 'charter setup --detect-only --format json';
    const setupCommand = `charter setup --preset ${selectedPreset} --ci github --yes`;
    const verifyAdfCommand = 'charter doctor --adf-only --ci --format json && charter adf evidence --auto-measure --ci --format text';
    const doctorCommand = 'charter doctor --format json';
    const bundleCommand = 'charter adf bundle --task "describe task" --format json';
    const pinnedCliVersion = CLI_VERSION;

    if (!scripts['charter:detect']) {
      scripts['charter:detect'] = detectCommand;
      added.push('charter:detect');
    } else if (scripts['charter:detect'] !== detectCommand) {
      scripts['charter:detect'] = detectCommand;
      updatedEntries.push('charter:detect');
    }
    if (!scripts['charter:setup']) {
      scripts['charter:setup'] = setupCommand;
      added.push('charter:setup');
    } else if (scripts['charter:setup'] !== setupCommand) {
      scripts['charter:setup'] = setupCommand;
      updatedEntries.push('charter:setup');
    }
    if (!scripts['verify:adf']) {
      scripts['verify:adf'] = verifyAdfCommand;
      added.push('verify:adf');
    } else if (scripts['verify:adf'] !== verifyAdfCommand) {
      scripts['verify:adf'] = verifyAdfCommand;
      updatedEntries.push('verify:adf');
    }
    if (!scripts['charter:doctor']) {
      scripts['charter:doctor'] = doctorCommand;
      added.push('charter:doctor');
    } else if (scripts['charter:doctor'] !== doctorCommand) {
      scripts['charter:doctor'] = doctorCommand;
      updatedEntries.push('charter:doctor');
    }
    if (!scripts['charter:adf:bundle']) {
      scripts['charter:adf:bundle'] = bundleCommand;
      added.push('charter:adf:bundle');
    } else if (scripts['charter:adf:bundle'] !== bundleCommand) {
      scripts['charter:adf:bundle'] = bundleCommand;
      updatedEntries.push('charter:adf:bundle');
    }

    if (syncDependencies) {
      if (!devDependencies['@stackbilt/cli']) {
        devDependencies['@stackbilt/cli'] = pinnedCliVersion;
        depAdded.push('@stackbilt/cli');
      } else if (devDependencies['@stackbilt/cli'] !== pinnedCliVersion) {
        devDependencies['@stackbilt/cli'] = pinnedCliVersion;
        depUpdated.push('@stackbilt/cli');
      }
    }

    const scriptsChanged = added.length > 0 || updatedEntries.length > 0;
    const depsChanged = depAdded.length > 0 || depUpdated.length > 0;

    if (apply && (scriptsChanged || (syncDependencies && depsChanged))) {
      parsed.scripts = scripts;
      if (syncDependencies) {
        parsed.devDependencies = devDependencies;
      }
      // In the file's own indentation, line endings and final newline: only the added keys change.
      fs.writeFileSync(packageJsonPath, stringifyLike(raw, parsed));
    }

    return {
      report: {
        scripts: {
          action: scriptsChanged ? (added.length > 0 ? 'create' : 'update') : 'noop',
          path: 'package.json',
          add: added,
          update: updatedEntries,
        },
        dependencies: {
          action: !syncDependencies ? 'skip' : depsChanged ? (depAdded.length > 0 ? 'create' : 'update') : 'noop',
          path: 'package.json',
          add: depAdded,
          update: depUpdated,
          skipped: !syncDependencies,
          reason: !syncDependencies ? '--no-dependency-sync' : undefined,
        },
      },
      legacy: {
        scripts: {
          packageJsonPath: 'package.json',
          updated: scriptsChanged,
          added,
          updatedEntries,
        },
        dependencies: {
          packageJsonPath: 'package.json',
          updated: syncDependencies ? depsChanged : false,
          added: depAdded,
          updatedEntries: depUpdated,
          skipped: !syncDependencies,
          reason: !syncDependencies ? '--no-dependency-sync' : undefined,
        },
      },
    };
  } catch {
    return {
      report: {
        scripts: { action: 'skip', add: [], update: [] },
        dependencies: {
          action: 'skip',
          add: [],
          update: [],
          skipped: !syncDependencies,
          reason: 'package.json parse/write failed',
        },
      },
      legacy: {
        scripts: { updated: false, added: [], updatedEntries: [] },
        dependencies: { updated: false, added: [], updatedEntries: [], skipped: !syncDependencies, reason: 'package.json parse/write failed' },
      },
    };
  }
}
