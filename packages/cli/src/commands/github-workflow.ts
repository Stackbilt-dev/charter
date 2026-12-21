/**
 * `.github/workflows/charter-governance.yml`: refresh it only while it is a
 * file Charter generated whose refresh changes nothing CI may do (#374).
 *
 * `bootstrap --ci github` and `setup --ci github` overwrite the workflow
 * without `--force` only when it is a known Charter template marked `safe`
 * (the current npm or pnpm form, or an earlier one with the same permissions
 * and triggers). An older Charter template is kept, with a
 * warning that states what refreshing it changes; a workflow that matches no
 * Charter template is kept, with a warning that states what the current
 * template grants. No claim is made about what a hand edit changed: the YAML
 * is never diffed. `--force` replaces either after backing it up to
 * `.charter/.backup/`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { backupFile, dirLabel, tryEnsureBackupGitignore } from './adf-scaffold-merge';
import { vendorCheckFailures } from './adf-compile';

/** What the current template grants CI, in one line. A test checks it against the template. */
export const TEMPLATE_PERMISSIONS =
  'the current Charter template grants contents: write and pull-requests: write, runs on push, pull_request and workflow_dispatch, ' +
  'and has a step that commits and pushes to the repo';

/** What refreshing a 003ec8d template to the current one changes. Permissions and triggers are the same, so it is safe. */
const PM_CLI_CHANGES = 'runs Charter as pnpm exec charter (pnpm) or npm exec --no --package=@stackbilt/cli -- charter (npm) instead of npx charter; later changes (#398, #409, #497) too, including a step that can fail CI';

/** What refreshing a #409 template to the current one changes. Permissions and triggers are the same, so it is safe. */
const CI_CHECKS_CHANGES = 'adds the adf compile --target all --check step, run when .ai/manifest.adf exists, which can fail CI (#497)';

/** What refreshing a #398 or #380 template changes besides CI_CHECKS_CHANGES. */
const COMMIT_RANGE_CHANGES = 'checks the commits of the event range (#409)';

/** What refreshing any pre-badge template (contents: read, pull_request only) to the current one changes. */
const PRE_BADGE_CHANGES = 'contents: read → write; adds push and workflow_dispatch triggers; adds a step that commits and pushes to the repo; ' +
  'adds the adf compile --target all --check step, which can fail CI (#497)';

export interface KnownWorkflow {
  /** sha256 of the template after `normalizeWorkflow`. */
  hash: string;
  /** The first commit in setup.ts's history that generated it (or, before it merges, its issue), and what set it apart. */
  origin: string;
  /** The package manager its install steps are for. */
  packageManager: 'npm' | 'pnpm';
  /** Whether refreshing it to the current template changes nothing CI may do. */
  safe: boolean;
  /**
   * What refreshing it to the current template changes. For an entry that is
   * not safe it is shown as is in the warning; for a safe one it only documents
   * the change. A safe refresh names the steps it adds, found by comparing the two
   * workflows (#497), not from this text.
   */
  refreshChanges: string;
}

/**
 * Every `charter-governance.yml` Charter has generated, recovered from the
 * history of `getGithubWorkflow` / `GITHUB_WORKFLOW` in setup.ts (each
 * template's npm and pnpm form). When the template changes, add the new
 * hashes (a test fails until the current ones are listed), mark the old ones
 * unsafe if the new template grants more, describe the change by hand, and add
 * the old templates to the history fixture.
 */
export const KNOWN_WORKFLOWS: readonly KnownWorkflow[] = [
  { hash: 'd1c38e953d1815ceec223b6926dc21111cb4138e236b92ce56da60eb49667e98', origin: '#497, current (adf compile --check step, with .ai/)', packageManager: 'npm', safe: true, refreshChanges: '' },
  { hash: '6763eef6be208d858abb1c0e83d6cc5ff708a4ac782f88adb15eb7151bb5df22', origin: '#497, current (adf compile --check step, with .ai/)', packageManager: 'pnpm', safe: true, refreshChanges: '' },
  { hash: 'ea11c938c1bb18a7d4cd4aabf0d61cf862e7974c2dda90d11c938061008a3afa', origin: '#497, current (pnpm pinned; adf compile --check step, with .ai/)', packageManager: 'pnpm', safe: true, refreshChanges: '' },
  { hash: '2aff571396e8bdbcf3f67380c9dd19d70fc8b05b9c73d4f68fc07834452f7877', origin: '#409 (npm event commit range)', packageManager: 'npm', safe: true, refreshChanges: CI_CHECKS_CHANGES },
  { hash: 'c0cc7675b7bcc0103088a8edd02df00b1eac46a23dbd679ac4c58d9f03d8ff0b', origin: '#409 (pnpm event commit range)', packageManager: 'pnpm', safe: true, refreshChanges: CI_CHECKS_CHANGES },
  { hash: 'b98ff9e499bca77656aa220863f2e7b79136aee805f0b63ea87b315ff6b897f2', origin: '#409 (pnpm pinned event commit range)', packageManager: 'pnpm', safe: true, refreshChanges: CI_CHECKS_CHANGES },
  { hash: 'eaad12be45661b0ebac41a66fb1e0b235cf21636534e9fa3f2a5f339ef430f58', origin: '#398 (pnpm version from packageManager)', packageManager: 'pnpm', safe: true, refreshChanges: `${COMMIT_RANGE_CHANGES}; ${CI_CHECKS_CHANGES}` },
  { hash: '66c71b0e133ffc5d555b941302346211d5b62ea43c8f1b0dc95e16d05f7cdf67', origin: '#380 (Charter run through the package manager)', packageManager: 'npm', safe: true, refreshChanges: `${COMMIT_RANGE_CHANGES}; ${CI_CHECKS_CHANGES}` },
  { hash: 'afd0be1c5f55dc3628a0012f65e8cf51a3f672030c9af017470ceeb654374fcb', origin: '#380 (Charter run through the package manager)', packageManager: 'pnpm', safe: true, refreshChanges: `pnpm version from packageManager (#398); ${COMMIT_RANGE_CHANGES}; ${CI_CHECKS_CHANGES}` },
  // Same permissions and triggers as the current template: refreshed silently.
  { hash: '59b8380e5926f47656fb4870effe234090528bd9b1f0705d5e283e009e0ff225', origin: '003ec8d (score-badge steps, npx charter)', packageManager: 'npm', safe: true, refreshChanges: PM_CLI_CHANGES },
  { hash: '1ff96c6454952dbc630b6cc079cd1fd7840f6b18673098bec030595968a302cd', origin: '003ec8d (score-badge steps, npx charter)', packageManager: 'pnpm', safe: true, refreshChanges: PM_CLI_CHANGES },
  // Everything below ran on pull_request only, with contents: read.
  { hash: '38f58106b0dd4c9a0363d971bfd10c23f1a5067c1998224abd5ed9a70337f98f', origin: '0fdea60 (ADF wiring and evidence steps)', packageManager: 'npm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '87c27e54791175c4a3937490b9f7f03f841269b6d01b1fe303352ab0ebb5748f', origin: '0fdea60 (ADF wiring and evidence steps)', packageManager: 'pnpm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '35d3c37b5bb5cf7c2a8aa5eaf5d6c67fba2b2ae244473f9ee05220ac3a8b9c57', origin: '7ed4679 (npx charter)', packageManager: 'npm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '351527f91d2d737cb1b639e52220fa6efdc91f82e588a4a124b889708a38d27b', origin: '9773577 (npx charter, pnpm form)', packageManager: 'pnpm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '6e5d94d02eceff4601b8df3f2d3c223fc0faac09f4725397d9bb9aac2c5106a4', origin: '04b1442 (npm install -g @stackbilt/cli@<version>)', packageManager: 'npm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '1c0be5478ab2bf8fdbbf60ce823a057d6eb6e486359e95438ac3e98ebe0e3969', origin: '490cd80 (npm install -g @stackbilt/cli)', packageManager: 'npm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
  { hash: '9714db6011806c2350c1467cc0fdc1db48f67d848a96b5487abf8e4267d7fd6e', origin: 'e214ad0 (npm install -g @charter/cli, the first template)', packageManager: 'npm', safe: false, refreshChanges: PRE_BADGE_CHANGES },
];

const KNOWN_BY_HASH: ReadonlyMap<string, KnownWorkflow> = new Map(KNOWN_WORKFLOWS.map(k => [k.hash, k]));

const VERSION_PIN = /(@stackbilt\/cli@)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g;

/**
 * The form workflows are compared in: no BOM, LF line endings, no trailing
 * whitespace on any line, exactly one final newline, and a pinned
 * `@stackbilt/cli@<version>` (only the 04b1442 template pinned one) replaced
 * by a placeholder, so any pin matches that template.
 */
export function normalizeWorkflow(text: string): string {
  // trimEnd strips what /\s+$/ does, without its quadratic time on a long run of spaces inside a line.
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd());
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`.replace(VERSION_PIN, '$1{{CHARTER_VERSION}}');
}

export function workflowHash(text: string): string {
  return createHash('sha256').update(normalizeWorkflow(text)).digest('hex');
}

/** The known Charter workflow `text` is (up to `normalizeWorkflow`), if any. */
export function knownCharterWorkflow(text: string, known: ReadonlyMap<string, KnownWorkflow> = KNOWN_BY_HASH): KnownWorkflow | undefined {
  return known.get(workflowHash(text));
}

/** True when `existing` may be replaced by `content` without --force (#374). */
export function canRefreshSilently(existing: string, content: string, known?: ReadonlyMap<string, KnownWorkflow>): boolean {
  if (normalizeWorkflow(existing) === normalizeWorkflow(content)) return true;
  return knownCharterWorkflow(existing, known)?.safe === true;
}

export type WorkflowKeepReason = 'hand-edited' | 'would-widen-permissions';

export interface PackageManagerChange {
  from: 'npm' | 'pnpm';
  to: 'npm' | 'pnpm';
  /** e.g. `adds pnpm/action-setup@v4`. */
  detail: string;
}

interface Kept {
  reason: WorkflowKeepReason;
  /** For an older Charter template: what refreshing it changes (static text). */
  changes?: string;
  /** What the current template grants (static text). */
  templatePermissions: string;
  /** For an older Charter template: the package-manager switch an upgrade also makes. */
  packageManagerChange?: PackageManagerChange;
}

function packageManagerChangeFor(from: 'npm' | 'pnpm', to: 'npm' | 'pnpm'): PackageManagerChange | undefined {
  if (from === to) return undefined;
  return { from, to, detail: to === 'pnpm' ? 'adds pnpm/action-setup@v4' : 'removes pnpm/action-setup@v4' };
}

const describeSwitch = (c: PackageManagerChange): string => `package manager ${c.from} → ${c.to} (${c.detail})`;

export type WorkflowOutcome =
  | { action: 'created' }
  | { action: 'unchanged' }
  /** A safe Charter template refreshed to the current one; names a package-manager switch and the steps it adds. */
  | { action: 'updated'; packageManagerChange?: PackageManagerChange; addedSteps?: string[] }
  /** Kept without --force. */
  | ({ action: 'kept'; warning: string } & Kept)
  /** Replaced under --force after a backup; `note` is what the Replaced line adds after the backup. */
  | ({ action: 'replaced'; backup: string; note: string; warning?: string } & Kept)
  /** Not replaced under --force because the backup failed. */
  | ({ action: 'not-replaced'; warning: string } & Kept);

export type WorkflowCommand = 'bootstrap' | 'setup';

/** What else `--force` does in each command, in the style of the .mcp.json warning. */
function forceHint(command: WorkflowCommand, backupLabel: string, verb: string): string {
  const also = command === 'bootstrap'
    ? "--force also rewrites every Charter-managed pointer, replaces .mcp.json's mcpServers.charter entry (backing .mcp.json up first) " +
      'and merges the preset template into .ai/*.adf without rewriting existing content'
    : `--force also replaces every .charter/ template that differs, backing each up to ${backupLabel} first`;
  return `'charter ${command} --ci github --force' ${verb}, backing it up to ${backupLabel} first (${also}). ` +
    'To replace only the workflow, delete it and re-run without --force.';
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The names of the steps `content` has and `current` lacks (#497). A safe refresh
 * keeps permissions and triggers, but can add a step that fails CI where the old
 * workflow passed, so setup and bootstrap name them.
 */
export function addedStepNames(current: string, content: string): string[] {
  const names = (text: string): string[] => normalizeWorkflow(text).split('\n')
    .map(line => /^\s*- name: (.+)$/.exec(line)?.[1].trim())
    .filter((name): name is string => name !== undefined && name !== '');
  const before = new Set(names(current));
  return names(content).filter(name => !before.has(name));
}

/** The name of the step that runs adf compile --target all --check (#497). */
export const VENDOR_CHECK_STEP = 'Vendor Files Match .ai';

/** True when a written workflow outcome may have brought in the vendor-file step: created, replaced, or a refresh that added it. */
export function addsVendorCheckStep(outcome: { action: string; addedSteps?: readonly string[] } | undefined): boolean {
  if (!outcome) return false;
  return outcome.action === 'created' || outcome.action === 'replaced' || (outcome.addedSteps?.includes(VENDOR_CHECK_STEP) ?? false);
}

/**
 * When the workflow just written brings in the vendor-file step and that step
 * would fail now, the warning that says so and how to fix it, before CI finds
 * out (#497). Else null. Never throws: a check that cannot run is a warning too.
 */
export function vendorCheckWarning(addsStep: boolean, aiDir: string): string | null {
  if (!addsStep) return null;
  let check: ReturnType<typeof vendorCheckFailures>;
  try {
    check = vendorCheckFailures(aiDir);
  } catch (err) {
    return `Could not run the workflow's step "${VENDOR_CHECK_STEP}" (adf compile --target all --check) here: ` +
      `${err instanceof Error ? err.message : String(err)}. Run it yourself before you push.`;
  }
  if (!check || check.failing.length === 0) return null;
  // charter adf vendor status only reads: the check itself prints how to fix the entry.
  const fix = check.nextActions.length === 1 && check.nextActions[0] !== 'charter adf vendor status'
    ? `Run: ${check.nextActions[0]}`
    : 'To see why and what to run: charter adf compile --target all --check';
  return `The workflow's step "${VENDOR_CHECK_STEP}" (adf compile --target all --check) would fail now: ${check.failing.join(', ')}. ` +
    `${fix}, then commit the result before you push. A newer Charter can also make compiled files stale.`;
}

/** The parenthesised detail of an `updated` workflow: a package-manager switch and the steps added, if any. */
export function describeRefresh(change?: PackageManagerChange, addedSteps?: string[]): string {
  const parts = [
    ...(change ? [`package manager ${change.from} → ${change.to}; ${change.detail}`] : []),
    ...(addedSteps && addedSteps.length > 0 ? [`adds step(s): ${addedSteps.join(', ')}`] : []),
  ];
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/**
 * Write the governance workflow at `targetPath` (relative to the cwd) without
 * losing hand edits or silently changing what CI may do: create it when
 * missing, leave it when identical, refresh a safe Charter template, and
 * otherwise keep it — or, with `force`, back it up to `<configDir>/.backup/`
 * and then replace it.
 */
export function applyGovernanceWorkflow(
  targetPath: string,
  content: string,
  options: {
    force: boolean;
    configDir: string;
    command: WorkflowCommand;
    packageManager: 'npm' | 'pnpm';
    known?: ReadonlyMap<string, KnownWorkflow>;
  },
): WorkflowOutcome {
  const absolute = path.resolve(targetPath);
  const label = targetPath.split(path.sep).join('/');

  if (!fs.existsSync(absolute)) {
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
    return { action: 'created' };
  }

  const current = fs.readFileSync(absolute, 'utf-8');
  if (current === content) return { action: 'unchanged' };

  if (normalizeWorkflow(current) === normalizeWorkflow(content)) {
    fs.writeFileSync(absolute, content);
    return { action: 'updated' };
  }

  const known = knownCharterWorkflow(current, options.known);
  if (known?.safe) {
    fs.writeFileSync(absolute, content);
    const change = packageManagerChangeFor(known.packageManager, options.packageManager);
    const added = addedStepNames(current, content);
    return { action: 'updated', ...(change ? { packageManagerChange: change } : {}), ...(added.length > 0 ? { addedSteps: added } : {}) };
  }

  // An older template's upgrade can also switch package manager; say so (#374).
  const switchPm = known ? packageManagerChangeFor(known.packageManager, options.packageManager) : undefined;
  const changes = known ? `${known.refreshChanges}${switchPm ? `; ${describeSwitch(switchPm)}` : ''}` : '';
  const kept: Kept = known
    ? { reason: 'would-widen-permissions', changes: known.refreshChanges, templatePermissions: TEMPLATE_PERMISSIONS, ...(switchPm ? { packageManagerChange: switchPm } : {}) }
    : { reason: 'hand-edited', templatePermissions: TEMPLATE_PERMISSIONS };
  const backupLabel = `${dirLabel(options.configDir)}.backup/`;

  if (!options.force) {
    const why = known
      ? `it is an older Charter template, and refreshing it to the current one changes what CI may do: ${changes}. ` +
        `It was not overwritten. ${forceHint(options.command, backupLabel, 'upgrades it')}`
      : 'it differs from every workflow Charter generated (edited by hand?), so it was not overwritten. ' +
        `${capitalize(TEMPLATE_PERMISSIONS)}; review it before using --force. ` +
        forceHint(options.command, backupLabel, 'replaces it with the current template');
    return { action: 'kept', ...kept, warning: `Kept ${label}: ${why}` };
  }

  let backup: string;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backup = `${backupLabel}${backupFile(absolute, path.join(options.configDir, '.backup'), 'github-workflows-charter-governance.yml', stamp)}`;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    tryEnsureBackupGitignore(options.configDir, () => undefined);
    return {
      action: 'not-replaced',
      ...kept,
      warning: `Could not back up ${label} to ${backupLabel} (${msg}); not replaced (backup failed).`,
    };
  }
  let warning: string | undefined;
  tryEnsureBackupGitignore(options.configDir, w => { warning = w; });
  fs.writeFileSync(absolute, content);
  const note = known ? `changes: ${changes}` : TEMPLATE_PERMISSIONS;
  return { action: 'replaced', ...kept, backup, note, ...(warning ? { warning } : {}) };
}
