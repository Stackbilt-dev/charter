/**
 * charter adf populate
 *
 * Auto-fills ADF context files from codebase signals:
 * package.json, README.md, and stack detection.
 *
 * Replaces scaffold placeholder content with project-specific context.
 * Skips sections that have already been customized (unless --force): a section
 * counts as untouched only while it is exactly its template content (#354).
 * Edits are made in place, keeping every other byte of the file.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf } from '@stackbilt/adf';
import type { AdfSection, PatchOperation } from '@stackbilt/adf';
import { applyOpsAsText, type TextPatchOperation } from './adf-text-patch';
import {
  POPULATE_RECORD_FILE,
  cloneRecord,
  normalizeValue,
  readPopulateRecord,
  recordedEntry,
  recordKey,
  recordWriteProblem,
  serializePopulateRecord,
  type RecordEntry,
  type RecordRead,
} from './adf-populate-record';
import { BACKEND_SCAFFOLD, CORE_SCAFFOLD, FRONTEND_SCAFFOLD, STATE_SCAFFOLD } from './adf';
import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { isNetworkPath } from '../untrusted-path';
import { conventionalCommitsSource, findAgentPolicy, readReadmeSummary, stripSource, withSource } from './repo-conventions';
import { findWranglerConfig, wranglerEnablesNode } from './stack-evidence';
import { cleanRepoText, isNpmName, isPlainRepoPath, isWorkspaceRange } from './repo-text';
import {
  loadPackageContexts,
  detectStack,
  inferProjectName,
  type PackageContext,
  type DetectionResult,
} from './setup';

export { normalizeValue, POPULATE_RECORD_FILE };

// ============================================================================
// Untouched scaffold detection
// ============================================================================

/**
 * The template a populated section starts from, per file. A section is filled
 * only while it is absent, empty, or still exactly this template content (#354):
 * one line of the user's own, anywhere in it, means hands off. Lines are compared
 * trimmed, ignoring blank lines.
 */
function templateSection(file: string, key: string): AdfSection | undefined {
  const template: Record<string, string> = {
    'core.adf': CORE_SCAFFOLD,
    'state.adf': STATE_SCAFFOLD,
    'backend.adf': BACKEND_SCAFFOLD,
    'frontend.adf': FRONTEND_SCAFFOLD,
  };
  const text = template[path.basename(file)];
  return text === undefined ? undefined : parseAdf(text).sections.find(s => s.key === key);
}

function normalized(section: AdfSection): string[] {
  return sectionText(section).split('\n').map(l => l.trim()).filter(l => l !== '');
}

/**
 * CONSTRAINTS gets stack bullets only while it is untouched (#371): the
 * template's bullets, in order, followed by nothing but bullets populate itself
 * added (`added`, from the populate record; each at most once, any order).
 * Unlike CONTEXT, an empty section does not count as untouched: emptying
 * CONSTRAINTS means the defaults were deleted, and a deleted default counts as an
 * edit (#354 Q3). Only the bullets are compared, not the header's weight or
 * decoration.
 */
export function isTemplateConstraints(section: AdfSection, file: string, added: readonly string[] = []): boolean {
  if (section.content.type !== 'list') return false;
  const template = templateSection(file, section.key);
  if (!template) return false;
  const want = normalized(template);
  const lines = normalized(section);
  if (lines.length < want.length || want.some((l, i) => lines[i] !== l)) return false;
  const rest = lines.slice(want.length).map(normalizeValue);
  const own = new Set(added.map(normalizeValue));
  return rest.every(l => own.has(l)) && new Set(rest).size === rest.length;
}

export function isUntouchedScaffold(section: AdfSection, file: string): boolean {
  const lines = normalized(section);
  if (lines.length === 0) return true;
  const template = templateSection(file, section.key);
  if (!template) return false;
  const want = normalized(template);
  return lines.length === want.length && lines.every((l, i) => l === want[i]);
}

function sectionText(section: AdfSection): string {
  switch (section.content.type) {
    case 'list': return section.content.items.join('\n');
    case 'text': return section.content.value;
    case 'map': return section.content.entries.map(e => `${e.key}: ${e.value}`).join('\n');
    default: return '';
  }
}

// ============================================================================
// Command Entry
// ============================================================================

/**
 * 'force' replaces CONTEXT/STATE even when customized, and adds missing stack
 * CONSTRAINTS bullets to any list section; 'scaffold-only' replaces only sections
 * that still hold scaffold text, and adds stack CONSTRAINTS only to an untouched
 * section, never one recorded in .ai/.populate.json (#371). The CLI picks 'force' under
 * --force or --yes. `charter bootstrap` passes 'scaffold-only' explicitly, so its
 * own --yes never re-enables force (#354).
 */
export type PopulateMode = 'scaffold-only' | 'force';

export interface PopulateResult {
  file: string;
  ops: number;
  /**
   * 'skipped': nothing to do. 'refused': edits were due but could not be applied
   * safely (see reason). 'recorded': the row for .populate.json itself, written
   * (or, under --dry-run, due) this run; it is not an ADF module.
   */
  status: 'populated' | 'skipped' | 'refused' | 'missing' | 'recorded';
  /**
   * Why a file with pending operations was left as is, or (on any status) why
   * part of it was: e.g. stack constraints not added to an edited CONSTRAINTS (#371).
   */
  reason?: string;
  /** One line per applied operation, e.g. "Filled CONTEXT". */
  changes?: string[];
  /** The constraints this run wrote, each with its `(source: ...)` in the repository. */
  constraintsAdded?: string[];
  /** Stack constraints detected but not added, and why (#371). Each is reported once, then recorded as offered. */
  notAdded?: ConstraintsNotAdded;
  /** Set when stack constraints were not checked at all, because the record is invalid or cannot be written (see its row). */
  constraintsSkipped?: string;
}

export interface ConstraintsNotAdded {
  section: 'CONSTRAINTS';
  /** 'edited': the section differs from the template; 'not-a-list': it holds text; 'removed': it was deleted after populate recorded it. */
  why: 'edited' | 'not-a-list' | 'removed';
  constraints: string[];
}

/** Constraint bookkeeping for one file, filled by buildCoreOps and committed once its edit is applied. */
interface ConstraintLedger {
  /** The file's entry in the record, or undefined when the record has none for it. */
  recorded?: RecordEntry;
  /** Set while the record is invalid or cannot be written: no stack constraints are added for any file (#371). */
  blocked?: string;
  add: string[];
  offer: string[];
  notAdded?: ConstraintsNotAdded;
}

function normalizeOps(ops: TextPatchOperation[]): TextPatchOperation[] {
  return ops.map(op => {
    if (op.op === 'ADD_BULLET') return { ...op, value: normalizeValue(op.value) };
    if (op.op !== 'REPLACE_SECTION' && op.op !== 'ADD_SECTION') return op;
    const c = op.content;
    const content = c.type === 'list'
      ? { type: 'list' as const, items: c.items.map(normalizeValue).filter(i => i !== '') }
      : c.type === 'map'
        ? { type: 'map' as const, entries: c.entries.map(e => ({ key: e.key, value: normalizeValue(e.value) })) }
        : c;
    return { ...op, content };
  }).filter(op => op.op !== 'ADD_BULLET' || op.value !== '');
}

function describeOp(op: TextPatchOperation): string {
  if (op.op === 'ADD_BULLET') return `Added ${op.section} item: ${op.value}`;
  if (op.op === 'REPLACE_SECTION' || op.op === 'ADD_SECTION') return `Filled ${op.key}`;
  return op.op;
}

export async function adfPopulateCommand(
  options: CLIOptions,
  args: string[],
  internal: { mode?: PopulateMode; embedded?: boolean; report?: (results: PopulateResult[]) => void } = {},
): Promise<number> {
  const dryRun = args.includes('--dry-run');
  const mode: PopulateMode = internal.mode ?? (options.yes || args.includes('--force') ? 'force' : 'scaffold-only');
  const force = mode === 'force';
  const aiDir = getFlag(args, '--ai-dir') || '.ai';
  const manifestPath = path.join(aiDir, 'manifest.adf');

  if (!fs.existsSync(manifestPath)) {
    throw new CLIError(`manifest.adf not found at ${manifestPath}. Run 'charter adf init' first.`);
  }

  // Gather codebase signals
  const contexts = loadPackageContexts();
  const detection = detectStack(contexts);
  const projectName = inferProjectName(contexts) || path.basename(process.cwd());
  const rootPkg = readRootPackageJson();
  // The repository's own words: cleaned, capped, and written as context only.
  const description = cleanRepoText(rootPkg?.description) || undefined;
  const readmeSummary = readReadmeSummary();

  const results: PopulateResult[] = [];

  const recordPath = path.join(aiDir, POPULATE_RECORD_FILE);
  const recordRead = readPopulateRecord(recordPath);
  const record = recordRead.record;
  const recordLabel = recordPath.split(path.sep).join('/');
  // A constraint that cannot be recorded is not added (#371): it would come back
  // after the user deletes it. So an invalid or read-only record blocks them all.
  const writeProblem = recordRead.status === 'ok' ? recordWriteProblem(recordPath) : null;
  const blocked = recordRead.status === 'invalid'
    ? `stack constraints not checked: ${recordLabel} is invalid (see its row)`
    : writeProblem !== null ? `stack constraints not checked: ${recordLabel} cannot be written (see its row)` : undefined;
  const ledgers = new Map<string, ConstraintLedger>();
  const ledgerFor = (file: string): ConstraintLedger => {
    const key = path.basename(file);
    if (!ledgers.has(key)) {
      ledgers.set(key, { recorded: recordedEntry(record, key), ...(blocked ? { blocked } : {}), add: [], offer: [] });
    }
    return ledgers.get(key)!;
  };

  const fileTasks: Array<{ file: string; build: (notes: string[]) => TextPatchOperation[] | null }> = [
    {
      file: path.join(aiDir, 'core.adf'),
      build: notes => buildCoreOps(aiDir, projectName, description, readmeSummary, detection, contexts, force, notes, ledgerFor('core.adf')),
    },
    {
      file: path.join(aiDir, 'state.adf'),
      build: () => buildStateOps(aiDir, detection, force),
    },
    {
      file: path.join(aiDir, 'backend.adf'),
      build: () => buildBackendOps(aiDir, detection, force),
    },
    {
      file: path.join(aiDir, 'frontend.adf'),
      build: () => buildFrontendOps(aiDir, detection, force),
    },
  ];

  for (const task of fileTasks) {
    if (!fs.existsSync(task.file)) {
      results.push({ file: task.file, ops: 0, status: 'missing' });
      continue;
    }

    const notes: string[] = [];
    const built = task.build(notes);
    const ledger = ledgers.get(path.basename(task.file));
    const note = {
      ...(notes.length > 0 ? { reason: notes.join('; ') } : {}),
      ...(ledger?.notAdded ? { notAdded: ledger.notAdded } : {}),
      // Not a `reason`: bootstrap warns for every reason, and the record's own row already warns.
      ...(ledger?.blocked ? { constraintsSkipped: ledger.blocked } : {}),
    };
    const ops = built ? normalizeOps(built) : null;
    if (!ops || ops.length === 0) {
      results.push({ file: task.file, ops: 0, status: 'skipped', ...note });
      continue;
    }

    // Edit in place (#354): only the affected lines change; a result that does not
    // re-parse as exactly the intended change is not written.
    const edit = applyOpsAsText(fs.readFileSync(task.file, 'utf-8'), ops);
    if (edit.status === 'refused') {
      // Nothing was written, so nothing is recorded as added or offered.
      if (ledger) { ledger.add = []; ledger.offer = []; }
      results.push({ file: task.file, ops: 0, status: 'refused', reason: `could not be edited in place: ${edit.detail}` });
      continue;
    }
    if (!dryRun) fs.writeFileSync(task.file, edit.next);

    const constraintsAdded = (ledger?.add ?? []).map(normalizeValue);
    results.push({ file: task.file, ops: ops.length, status: 'populated', changes: ops.map(describeOp), ...(constraintsAdded.length > 0 ? { constraintsAdded } : {}), ...note });
  }

  // The record changes only when something was added or offered, so a run with
  // nothing to do leaves .populate.json untouched, byte for byte.
  const recordRow = updatePopulateRecord(recordPath, recordRead, writeProblem, ledgers, dryRun);
  if (recordRow) results.push(recordRow);

  internal.report?.(results);

  if (internal.embedded) {
    // Called by bootstrap, which renders `results` itself; its own JSON report
    // is the only document on stdout.
  } else if (options.format === 'json') {
    console.log(JSON.stringify({
      dryRun,
      projectName,
      detection: {
        preset: detection.suggestedPreset,
        confidence: detection.confidence,
        runtime: detection.runtime,
        frameworks: detection.frameworks,
      },
      results,
    }, null, 2));
  } else {
    const prefix = dryRun ? '[dry-run] ' : '';
    console.log(`  ${prefix}ADF context populated from codebase signals:`);
    console.log(`    Project: ${projectName}${description ? ' — ' + description : ''}`);
    console.log(`    Stack: ${detection.suggestedPreset} (${detection.confidence} confidence)`);
    if (detection.frameworks.length > 0) {
      console.log(`    Frameworks: ${detection.frameworks.join(', ')}`);
    }
    console.log('');
    for (const r of results) {
      if (r.status === 'missing') continue;
      const icon = r.status === 'populated' || r.status === 'recorded' ? '[ok]' : r.status === 'refused' ? '[refused]' : '[skip]';
      // core.adf's skip never suggests --force (#371): there it would also re-add
      // constraints the user deleted. The other modules' only content is CONTEXT/STATE.
      const skipped = path.basename(r.file) !== 'core.adf'
        ? 'already customized — use --force to overwrite'
        : r.constraintsSkipped
        ? `CONTEXT already customized; ${r.constraintsSkipped}`
        : 'CONTEXT already customized; no stack constraints to add';
      const extra = [r.reason, r.constraintsSkipped].filter(Boolean).map(x => `; ${x}`).join('');
      const detail = r.status === 'recorded'
        ? (r.changes ?? []).join('; ')
        : r.status === 'populated'
        ? `${r.ops} op${r.ops === 1 ? '' : 's'} applied${extra}`
        : r.reason ?? skipped;
      console.log(`    ${icon} ${r.file}  (${detail})`);
    }
    if (dryRun) {
      console.log('');
      console.log('  Run without --dry-run to apply.');
    }
  }

  return EXIT_CODE.SUCCESS;
}

function updatePopulateRecord(
  file: string,
  read: RecordRead,
  writeProblem: string | null,
  ledgers: Map<string, ConstraintLedger>,
  dryRun: boolean,
): PopulateResult | null {
  if (writeProblem !== null) {
    return {
      file, ops: 0, status: 'refused',
      reason: `cannot be written (${writeProblem}), so populate added no stack constraints this run; fix its permissions`,
    };
  }
  if (read.status === 'invalid') {
    // Reported on every run while it lasts (once per run); never rewritten. The
    // wording has no "left as is": bootstrap appends that itself.
    return {
      file, ops: 0, status: 'refused',
      reason: `could not be read (${read.detail}), so populate added no stack constraints this run; fix or delete it`,
    };
  }
  const pending = [...ledgers].filter(([, l]) => l.add.length > 0 || l.offer.length > 0);
  if (pending.length === 0) return null;
  const next = cloneRecord(read.record);
  for (const [key, l] of pending) {
    const k = recordKey(key) ?? key;
    const entry = next.constraints.get(k) ?? { added: [], offered: [] };
    entry.added.push(...l.add.map(normalizeValue));
    entry.offered.push(...l.offer.map(normalizeValue));
    next.constraints.set(k, entry);
  }
  const text = serializePopulateRecord(next);
  if (read.status === 'ok' && fs.readFileSync(file, 'utf-8') === text) return null;
  if (!dryRun) {
    try {
      fs.writeFileSync(file, text);
    } catch (err) {
      // Checked writable above; a failure now (a race) is reported, never thrown.
      const msg = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ');
      return {
        file, ops: 0, status: 'refused',
        reason: `could not be written (${msg}), so this run's stack constraints are not recorded; fix its permissions and check CONSTRAINTS by hand`,
      };
    }
  }
  const label = file.split(path.sep).join('/');
  return { file, ops: 0, status: 'recorded', changes: [`${read.status === 'absent' ? 'Created' : 'Updated'} ${label}`] };
}

/** Charter's longest rule with its citation fits well inside this; nothing longer is a rule of ours. */
const MAX_CONSTRAINT = 300;

// ============================================================================
// core.adf ops
// ============================================================================

function buildCoreOps(
  aiDir: string,
  projectName: string,
  description: string | undefined,
  readmeSummary: string | undefined,
  detection: DetectionResult,
  contexts: PackageContext[],
  force: boolean,
  notes: string[],
  ledger: ConstraintLedger,
): TextPatchOperation[] | null {
  const filePath = path.join(aiDir, 'core.adf');
  const input = fs.readFileSync(filePath, 'utf-8');
  const doc = parseAdf(input);
  const ops: TextPatchOperation[] = [];

  // Build CONTEXT items from signals
  const contextItems: string[] = [
    `project: ${projectName}${description ? ' — ' + description : ''}`,
  ];
  // The README's first sentence, unless it only repeats the package description.
  const said = (text: string) => normalizeValue(text).toLowerCase().replace(/[.!]+$/, '');
  // Labelled as the README's words, so they read as a quotation and not as a line of Charter's.
  if (readmeSummary && !(description && said(readmeSummary).includes(said(description)))) contextItems.push(`readme: ${readmeSummary}`);
  if (detection.runtime.length > 0) contextItems.push(`runtime: ${detection.runtime.join(', ')}`);
  if (detection.frameworks.length > 0) contextItems.push(`stack: ${detection.frameworks.join(', ')}`);
  if (detection.monorepo) contextItems.push('monorepo: true');
  // The repository's own rules for AI-assisted work: pointed at, not interpreted.
  const agentPolicy = findAgentPolicy();
  if (agentPolicy) contextItems.push(`agent policy: ${agentPolicy.file} — this repository's own rules for AI-assisted contributions; read it before changing anything`);

  const contextSection = doc.sections.find(s => s.key === 'CONTEXT');
  if (!contextSection) {
    ops.push({
      op: 'ADD_SECTION',
      key: 'CONTEXT',
      decoration: '\u{1F4CB}',
      content: { type: 'list', items: contextItems },
    });
  } else if (force || isUntouchedScaffold(contextSection, filePath)) {
    ops.push({
      op: 'REPLACE_SECTION',
      key: 'CONTEXT',
      content: { type: 'list', items: contextItems },
    });
  }

  // Stack-specific constraints (#371). Additive only, and only into a CONSTRAINTS
  // the user has not edited: missing (and never recorded), or the template's
  // bullets plus any of the bullets populate itself added earlier. A constraint
  // populate has added or offered before is never added again, even after it was
  // deleted. Under --force, any constraint not present is appended, as before.
  // An unreadable record could hide constraints the user deleted: add none (#371).
  if (ledger.blocked !== undefined) return ops.length > 0 ? ops : null;

  const constraintsSection = doc.sections.find(s => s.key === 'CONSTRAINTS');
  const existingItems = constraintsSection?.content.type === 'list' ? constraintsSection.content.items : [];
  const recorded = ledger.recorded;
  // Compared without the `(source: ...)` suffix: a rule that was deleted stays
  // deleted when its evidence changes (one more commit in the log, a renamed config).
  const ruleOf = (value: string) => stripSource(normalizeValue(value));
  const known = new Set([...(recorded?.added ?? []), ...(recorded?.offered ?? [])].map(ruleOf));
  const wanted: string[] = [];
  /** Every constraint populate writes names where in the repository it comes from. */
  const addConstraint = (rule: string, source: string, matchFn: (item: string) => boolean) => {
    if (existingItems.some(matchFn)) return;
    if (!force && known.has(ruleOf(rule))) return;
    // A constraint is Charter's wording plus a checked citation. One that would
    // carry anything else (a control character, more than a line) is not written.
    const value = withSource(rule, source);
    if (value.length > MAX_CONSTRAINT || cleanRepoText(value, MAX_CONSTRAINT) !== value) return;
    wanted.push(value);
  };

  // Commit convention: only where the repository itself shows it (a commitlint
  // config, CONTRIBUTING, or a log that already follows it). Never a default.
  const commitSource = conventionalCommitsSource();
  if (commitSource) {
    addConstraint('Use Conventional Commits', commitSource, item => /conventional commits/i.test(item));
  }

  // ESM import extensions: gated on TypeScript's moduleResolution, not on
  // package.json `type` (#294). Every ESM package must agree that extensions
  // are required before the rule is emitted — one bundler package vetoes it.
  const esmContexts = contexts.filter(ctx => readJsonFile(path.resolve(ctx.source))?.type === 'module');
  const esmSignals = esmContexts.map(ctx => esmExtensionSignal(ctx, contexts));
  const requiresEsmExtensions =
    esmSignals.includes('required') && !esmSignals.includes('not-required');
  // Cited by the package.json that says "module" and, when one was read, the tsconfig: nothing that is not there.
  const esmEvidence = esmContexts.filter((ctx, i) => esmSignals[i] === 'required' && isPlainRepoPath(ctx.source))[0];
  if (requiresEsmExtensions && esmEvidence) {
    const tsconfig = esmTsconfig(esmEvidence);
    addConstraint(
      'Use .js extensions for all ESM imports (never .ts in import paths)',
      `${esmEvidence.source} "type": "module"${tsconfig ? ` and ${tsconfig} module settings` : ''}`,
      item => item.includes('.js extensions') || (item.includes('ESM') && item.includes('import'))
    );
  }

  // Only for a repo that deploys a Worker (a wrangler config), and not one that
  // turns Node.js APIs on: for a multi-runtime library the rule is false.
  const wranglerConfig = detection.signals.hasCloudflare ? findWranglerConfig(contexts) : undefined;
  if (wranglerConfig && isPlainRepoPath(wranglerConfig) && !wranglerEnablesNode(wranglerConfig)) {
    addConstraint(
      'No Node.js-specific APIs in Worker handlers; use CF-native APIs (fetch, KV, D1, R2)',
      wranglerConfig,
      item => item.includes('Worker handler') || (item.includes('Node') && item.includes('CF'))
    );
  }

  // Only when a package already depends on another through `workspace:`, and
  // with the spelling the repository uses (`workspace:*` is not `workspace:^`).
  const workspaceUse = detection.signals.hasPnpm && detection.monorepo ? firstWorkspaceDependency(contexts) : undefined;
  if (workspaceUse) {
    addConstraint(
      `Internal packages depend on each other through the pnpm ${workspaceUse.spec} protocol`,
      workspaceUse.source,
      item => item.includes('workspace') || (item.includes('pnpm') && item.includes('package'))
    );
  }

  if (wanted.length === 0) return ops.length > 0 ? ops : null;

  const offer = (why: ConstraintsNotAdded['why']) => {
    const state = why === 'removed' ? 'was removed' : why === 'not-a-list' ? 'is not a list' : 'has been edited';
    const values = wanted.map(normalizeValue);
    notes.push(
      `CONSTRAINTS ${state}, so populate did not add the stack constraint${values.length === 1 ? '' : 's'}: `
      + `${values.join(' | ')}. Add ${values.length === 1 ? 'it' : 'them'} by hand if you want ${values.length === 1 ? 'it' : 'them'}`,
    );
    ledger.notAdded = { section: 'CONSTRAINTS', why, constraints: values };
    ledger.offer.push(...values);
  };

  if (!constraintsSection) {
    // Recreated only while populate has no record for this file: a recorded file
    // whose CONSTRAINTS is gone had it deleted on purpose.
    if (recorded && !force) {
      offer('removed');
    } else {
      ops.push({
        op: 'ADD_SECTION',
        key: 'CONSTRAINTS',
        decoration: '\u26A0', // as parsed; the text edit writes it as the scaffold's U+26A0 U+FE0F
        weight: 'load-bearing',
        content: { type: 'list', items: wanted },
        // Right after the later of GUIDE and CONTEXT, as in the scaffold (CONTEXT,
        // GUIDE, CONSTRAINTS). CONTEXT always exists by now: a missing one is added
        // by the op above, at the end of the file, and CONSTRAINTS follows it.
        anchor: { after: ['GUIDE', 'CONTEXT'] },
      });
      ledger.add.push(...wanted);
    }
    return ops.length > 0 ? ops : null;
  }

  // An emptied section parses as empty text, not as an empty list.
  const empty = normalized(constraintsSection).length === 0;
  const appendable = constraintsSection.content.type === 'list' && existingItems.length > 0;
  if (appendable && (force || isTemplateConstraints(constraintsSection, filePath, recorded?.added ?? []))) {
    for (const value of wanted) ops.push({ op: 'ADD_BULLET', section: 'CONSTRAINTS', value });
    ledger.add.push(...wanted);
  } else if (force && empty) {
    // No bullet to append after; --force fills the empty section.
    ops.push({ op: 'REPLACE_SECTION', key: 'CONSTRAINTS', content: { type: 'list', items: wanted } });
    ledger.add.push(...wanted);
  } else {
    offer(appendable || empty ? 'edited' : 'not-a-list');
  }

  return ops.length > 0 ? ops : null;
}

/** The first dependency a package declares on a sibling through pnpm's `workspace:` protocol. */
function firstWorkspaceDependency(contexts: PackageContext[]): { spec: string; source: string } | undefined {
  for (const ctx of contexts) {
    for (const deps of [ctx.dependencies, ctx.devDependencies, ctx.peerDependencies]) {
      for (const [name, version] of Object.entries(deps ?? {})) {
        // A package.json is untrusted text. Only an npm-grammar name, a plain
        // `workspace:` range and an ordinary path are ever quoted in a rule.
        if (!isNpmName(name) || !isWorkspaceRange(version) || !isPlainRepoPath(ctx.source)) continue;
        // `workspace:^1.2.0` and `workspace:^` are the same convention.
        const spec = /^workspace:[*^~]/.test(version) ? version.slice(0, 'workspace:'.length + 1) : 'workspace:';
        return { spec, source: `${ctx.source} "${name}": "${version}"` };
      }
    }
  }
  return undefined;
}

// ============================================================================
// ESM extension detection (#294)
// ============================================================================

/**
 * Whether relative ESM imports in a package need an explicit `.js` extension.
 *
 * 'unknown' means "could not tell" and never produces a rule: the constraint
 * lands under CONSTRAINTS [load-bearing], where a wrong entry tells agents to
 * rewrite correct code.
 */
type EsmExtensionSignal = 'required' | 'not-required' | 'unknown';

/** moduleResolution (or the `module` value that implies it) that needs extensions. */
const EXTENSION_REQUIRING_RESOLUTION = new Set(['node16', 'nodenext']);

/** Only one level of `extends` is followed; a full resolver is out of scope. */
const MAX_EXTENDS_DEPTH = 1;

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch {
    // Missing, unreadable, or JSONC (comments/trailing commas) that JSON.parse
    // rejects. All resolve to 'unknown' at the call site.
    return null;
  }
}

/**
 * package.json `type: "module"` says nothing about import extensions — a Vite
 * app is ESM with `moduleResolution: "bundler"`, where extensionless relative
 * imports are the correct convention. TypeScript's moduleResolution is the
 * signal that actually decides it.
 */
/** The tsconfig that decides for a package: its own, else the root's. Repo-relative; undefined when neither exists. */
function esmTsconfig(ctx: PackageContext): string | undefined {
  const dir = path.dirname(ctx.source).replace(/\\/g, '/');
  const candidates = dir === '.' ? ['tsconfig.json'] : [`${dir}/tsconfig.json`, 'tsconfig.json'];
  return candidates.find(rel => fs.existsSync(path.resolve(rel)));
}

function esmExtensionSignal(ctx: PackageContext, contexts: PackageContext[]): EsmExtensionSignal {
  const tsconfig = esmTsconfig(ctx);
  if (tsconfig) return readModuleResolution(path.resolve(tsconfig), 0);

  // No tsconfig anywhere: native Node ESM does require extensions, but only
  // claim that when TypeScript is not in play at all.
  return usesTypeScript(ctx, contexts) ? 'unknown' : 'required';
}

function readModuleResolution(tsconfigPath: string, depth: number): EsmExtensionSignal {
  const config = readJsonFile(tsconfigPath);
  if (!config) return 'unknown';

  const compilerOptions = config.compilerOptions as Record<string, unknown> | undefined;
  // `module: node16|nodenext` implies the matching moduleResolution in TS.
  const declared = compilerOptions?.moduleResolution ?? compilerOptions?.module;
  if (typeof declared === 'string') {
    return EXTENSION_REQUIRING_RESOLUTION.has(declared.toLowerCase()) ? 'required' : 'not-required';
  }

  // Array `extends` (TS 5.0+) and bare package names (@tsconfig/node20,
  // astro/tsconfigs/strict) are not resolved; neither are project references.
  const extendsPath = config.extends;
  if (depth >= MAX_EXTENDS_DEPTH || typeof extendsPath !== 'string') return 'unknown';
  if (!extendsPath.startsWith('.') && !path.isAbsolute(extendsPath)) return 'unknown';
  if (isNetworkPath(extendsPath)) return 'unknown'; // reading it would contact a host the repo chose

  const resolved = path.resolve(path.dirname(tsconfigPath), extendsPath);
  const basePath = fs.existsSync(resolved) ? resolved : `${resolved}.json`;
  if (!fs.existsSync(basePath)) return 'unknown';
  return readModuleResolution(basePath, depth + 1);
}

/**
 * Deliberately bounded: only the package itself and the repo root are consulted.
 * A monorepo confining `typescript` to a sibling outside the scanned set reports
 * false here. That is reachable only when no tsconfig exists anywhere in the
 * scanned tree, which is already the weakest branch; widening the search would
 * cost more false negatives than it prevents.
 */
function usesTypeScript(ctx: PackageContext, contexts: PackageContext[]): boolean {
  const root = contexts.find(c => c.source === 'package.json');
  return [ctx, root].some(c =>
    Boolean(c?.dependencies?.typescript || c?.devDependencies?.typescript)
  );
}

// ============================================================================
// state.adf ops
// ============================================================================

function buildStateOps(
  aiDir: string,
  detection: DetectionResult,
  force: boolean
): PatchOperation[] | null {
  const filePath = path.join(aiDir, 'state.adf');
  const input = fs.readFileSync(filePath, 'utf-8');
  const doc = parseAdf(input);

  const stateSection = doc.sections.find(s => s.key === 'STATE');
  if (!stateSection) return null;
  if (!force && !isUntouchedScaffold(stateSection, filePath)) return null;

  const stackSummary = [
    ...detection.runtime,
    ...detection.frameworks,
  ].join(', ');
  // 'minimal' is the absence of a detected stack, not a kind of project.
  const what = stackSummary || (detection.suggestedPreset === 'minimal' ? '' : detection.suggestedPreset);

  return [{
    op: 'REPLACE_SECTION',
    key: 'STATE',
    content: {
      type: 'map',
      entries: [
        { key: 'CURRENT', value: what ? `Charter initialized — ${what} project` : 'Charter initialized' },
        { key: 'NEXT', value: 'Author project-specific constraints in core.adf' },
      ],
    },
  }];
}

// ============================================================================
// backend.adf ops
// ============================================================================

function buildBackendOps(
  aiDir: string,
  detection: DetectionResult,
  force: boolean
): PatchOperation[] | null {
  const filePath = path.join(aiDir, 'backend.adf');
  if (!fs.existsSync(filePath)) return null;

  const input = fs.readFileSync(filePath, 'utf-8');
  const doc = parseAdf(input);

  const contextSection = doc.sections.find(s => s.key === 'CONTEXT');
  if (contextSection && !force && !isUntouchedScaffold(contextSection, filePath)) return null;

  const items: string[] = [];
  if (detection.signals.hasWorker || detection.signals.hasCloudflare) {
    items.push('Cloudflare Workers edge runtime (wrangler deploy)');
  }
  if (detection.signals.hasHono) {
    items.push('Hono for routing (a package.json dependency)');
  }
  if (!detection.signals.hasWorker && detection.signals.hasBackend) {
    // Only what package.json shows: which server framework the code depends on.
    const servers = detection.frameworks.filter(f => ['express', 'fastify', 'nestjs', '@nestjs/core', 'koa'].includes(f));
    if (servers.length > 0) items.push(`Server framework: ${servers.join(', ')} (package.json dependencies)`);
    // Rust: the names are Charter's own list, matched in Cargo.toml.
    if (detection.runtime.includes('rust') && detection.frameworks.length > 0) {
      items.push(`Server framework: ${detection.frameworks.join(', ')} (Cargo.toml dependencies)`);
    }
  }
  if (items.length === 0) {
    items.push('Backend module — add service/API/database constraints and rules');
  }

  const op: PatchOperation = contextSection
    ? { op: 'REPLACE_SECTION', key: 'CONTEXT', content: { type: 'list', items } }
    : { op: 'ADD_SECTION', key: 'CONTEXT', decoration: '\u{1F4CB}', content: { type: 'list', items } };

  return [op];
}

// ============================================================================
// frontend.adf ops
// ============================================================================

function buildFrontendOps(
  aiDir: string,
  detection: DetectionResult,
  force: boolean
): PatchOperation[] | null {
  const filePath = path.join(aiDir, 'frontend.adf');
  if (!fs.existsSync(filePath)) return null;

  const input = fs.readFileSync(filePath, 'utf-8');
  const doc = parseAdf(input);

  const contextSection = doc.sections.find(s => s.key === 'CONTEXT');
  if (contextSection && !force && !isUntouchedScaffold(contextSection, filePath)) return null;

  const items: string[] = [];
  if (detection.signals.hasReact) items.push('React (a package.json dependency)');
  if (detection.signals.hasVite) items.push('Vite for build tooling and dev server');
  if (items.length === 0) {
    items.push('Frontend module — add framework-specific constraints and rules');
  }

  const op: PatchOperation = contextSection
    ? { op: 'REPLACE_SECTION', key: 'CONTEXT', content: { type: 'list', items } }
    : { op: 'ADD_SECTION', key: 'CONTEXT', decoration: '\u{1F4CB}', content: { type: 'list', items } };

  return [op];
}

// ============================================================================
// Helpers
// ============================================================================

function readRootPackageJson(): { name?: string; description?: string; type?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}
