/**
 * charter adf migrate
 *
 * Scans existing agent config files (CLAUDE.md, .cursorrules, AGENTS.md, GEMINI.md,
 * copilot-instructions.md), classifies their content using the ADX-002 decision tree,
 * and migrates structured blocks into ADF modules. Replaces originals with thin pointers.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { COPILOT_INSTRUCTIONS_FILE, copilotPointer, isGithubCopilotFile, isProtectedCopilotAlias } from './copilot-pointer';
import {
  parseAdf,
  formatAdf,
  applyPatches,
  parseManifest,
  parseMarkdownSections,
  buildMigrationPlan,
} from '@stackbilt/adf';
import type { AdfDocument, PatchOperation, MigrationItem, MigrationPlan, TriggerMap } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { itemsForAdf, stayItemText } from './code-block-text';
import { buildArchitectureSummary, writePointers } from './migrate-pointers';
import { assertModulesReadable, backupModule, copyMergeRun, mergeSection, moduleSections, needsBackup, newMergeRun, readModule, replacedNote, sectionAsItems, writeModule } from './migrate-merge';
import type { MergeRun, MergeStrategy } from './migrate-merge';
import { POINTER_CLAUDE_MD_HYBRID, pointerTemplateFor } from './pointer-templates';
import { withoutPreflightLines } from './preflight-block';
import {
  CHARTER_OWNED_MARKERS,
  MODULE_INDEX_START,
  MODULE_INDEX_END,
} from './adf';
import { registerModules, toRegisterAction, dedupePlannedRegistrations } from './adf-manifest-register';
import type { ModuleRegistration, RegisterAction } from './adf-manifest-register';
import { inferVendorMode, isVendorFile, recordedModeOf, recordVendorModes, recordWrittenVendorModes } from './adf-vendor';
import { assertKeepsText } from './adf-unread';

export const MIGRATE_RECORDED_UNMANAGED = '{file} is recorded as unmanaged; skipped. Name it explicitly to migrate it: charter adf migrate --source {file}';

// ============================================================================
// Constants
// ============================================================================

// AGENTS.md is the name bootstrap, `adf init --emit-pointers` and the `agents`
// compile target write; lowercase agents.md stays as a legacy spelling, matching
// tidy's VENDOR_FILES and doctor's list (#343). AGENTS.md comes first so that on a
// case-insensitive filesystem, where both names hit the same file, it is reported
// under the canonical name and the duplicate is dropped by discoverAgentConfigFiles.
export const AGENT_CONFIG_FILES = [
  'CLAUDE.md',
  '.cursorrules',
  'AGENTS.md',
  'agents.md',
  'GEMINI.md',
  COPILOT_INSTRUCTIONS_FILE,
  'copilot-instructions.md',
];

/**
 * Identify a file by device and inode (Node reports the NTFS file index as ino on
 * Windows), so two names for one file compare equal even where realpath(3) does
 * not canonicalise the final component's case (macOS APFS). Falls back to
 * realpathSync.native, then the resolved path, when the filesystem reports no ino.
 */
export function fileIdentity(fullPath: string): string {
  try {
    // bigint: NTFS file indexes exceed 2^53, so a number ino can collide (#318).
    const st = fs.statSync(fullPath, { bigint: true });
    if (st.ino) return `${st.dev}:${st.ino}`;
  } catch {
    // Fall through to the path-based identities below.
  }
  try {
    return fs.realpathSync.native(fullPath);
  } catch {
    return fullPath;
  }
}

/**
 * Return the AGENT_CONFIG_FILES entries that exist in the current directory.
 * Names that are the same file (AGENTS.md and agents.md on a case-insensitive
 * filesystem, or a hard link) are reported once, under the first-listed name, so one file is
 * never migrated twice.
 */
export function discoverAgentConfigFiles(): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  for (const name of AGENT_CONFIG_FILES) {
    const fullPath = path.resolve(name);
    if (!fs.existsSync(fullPath)) continue;
    const identity = fileIdentity(fullPath);
    if (seen.has(identity)) continue;
    seen.add(identity);
    found.push(name);
  }
  return found;
}


// ============================================================================
// Command Entry
// ============================================================================

export async function adfMigrateCommand(options: CLIOptions, args: string[]): Promise<number> {
  const dryRun = args.includes('--dry-run');
  const noBackup = args.includes('--no-backup');
  const keepSummary = args.includes('--keep-summary');
  const audit = args.includes('--audit');
  const replaceMode = args.includes('--replace');
  const coexist = !replaceMode; // default: coexist; opt-out with --replace
  const sourceFile = getFlag(args, '--source');
  const mergeStrategy = (getFlag(args, '--merge-strategy') || 'dedupe') as MergeStrategy;
  const aiDir = getFlag(args, '--ai-dir') || '.ai';

  if (!['append', 'dedupe', 'replace'].includes(mergeStrategy)) {
    throw new CLIError(`Invalid --merge-strategy: ${mergeStrategy}. Use append, dedupe, or replace.`);
  }

  // Detect source files. Bare discovery leaves a file recorded unmanaged alone;
  // naming it with --source migrates it (#318).
  const sources = sourceFile
    ? [sourceFile]
    : discoverAgentConfigFiles();
  const leftAlone = new Set(sourceFile ? [] : sources.filter(f => isVendorFile(f) && recordedModeOf(aiDir, f) === 'unmanaged'));

  if (sources.length === 0) {
    if (options.format === 'json') {
      console.log(JSON.stringify({ migrated: false, reason: 'No agent config files found', scanned: AGENT_CONFIG_FILES }, null, 2));
    } else {
      console.log('  No agent config files found to migrate.');
      console.log(`  Looked for: ${AGENT_CONFIG_FILES.join(', ')}`);
    }
    return EXIT_CODE.SUCCESS;
  }

  if (mergeStrategy === 'replace') assertModulesReadable(aiDir);

  const results: SourceMigrationResult[] = [];
  const plannedModules = new Set<string>();
  const run = newMergeRun();
  if (!dryRun) assertTextFits(sources.filter(s => !leftAlone.has(s)), aiDir, mergeStrategy, options);

  for (const source of sources) {
    if (leftAlone.has(source)) {
      const detail = MIGRATE_RECORDED_UNMANAGED.replace(/\{file\}/g, source);
      const lineCount = fs.readFileSync(source, 'utf-8').split('\n').length;
      results.push({ source, skipped: true, skipReason: detail, lineCount, sectionCount: 0, actions: [{ type: 'SKIP', target: source, detail }], registrations: [] });
      continue;
    }
    const result = migrateSource(source, aiDir, mergeStrategy, dryRun, noBackup, keepSummary, options, coexist, run);
    if (dryRun) dedupePlannedRegistrations(result, plannedModules);
    results.push(result);
  }
  writePointers(run.pointers, w => console.warn(`Warning: ${w}`));

  // Output
  if (options.format === 'json') {
    const output: Record<string, unknown> = { dryRun, mergeStrategy, sources: results };
    if (audit) output.audit = results.map(r => buildAuditReport(r));
    console.log(JSON.stringify(output, null, 2));
  } else {
    for (const r of results) {
      printTextResult(r, dryRun);
    }

    if (audit) {
      for (const r of results) {
        printAuditReport(r);
      }
    }

    if (dryRun) {
      console.log('');
      console.log('  Run without --dry-run to apply.');
    }
  }

  return EXIT_CODE.SUCCESS;
}

// ============================================================================
// Per-source Migration
// ============================================================================

export interface SourceMigrationResult {
  source: string;
  skipped: boolean;
  skipReason?: string;
  lineCount: number;
  sectionCount: number;
  plan?: ReturnType<typeof buildMigrationPlan>;
  actions: MigrationAction[];
  /** Manifest registrations for this source's target modules (#239); empty when skipped. */
  registrations: ModuleRegistration[];
}

type MigrationAction = { type: 'MERGE' | 'KEEP' | 'BACKUP' | 'SKIP'; target: string; detail: string } | RegisterAction;

// ============================================================================
// Module Index — shared helpers for #52 and #53
// ============================================================================

/**
 * Generate a markdown table summarizing all modules from the manifest.
 * Used in the hybrid CLAUDE.md template and by `charter adf context`.
 */
export function generateModuleIndex(aiDir: string): string {
  const manifestPath = path.join(aiDir, 'manifest.adf');
  if (!fs.existsSync(manifestPath)) return '';
  try {
    const doc = parseAdf(fs.readFileSync(manifestPath, 'utf-8'));
    const manifest = parseManifest(doc);

    let table = '| Module | Triggers | Load |\n|--------|----------|------|\n';
    for (const mod of manifest.defaultLoad) {
      table += `| ${mod} | _(always loaded)_ | DEFAULT |\n`;
    }
    for (const mod of manifest.onDemand) {
      table += `| ${mod.path} | ${mod.triggers.join(', ')} | ON_DEMAND |\n`;
    }
    return table;
  } catch {
    return '';
  }
}

/**
 * Inject or update the module index table between sentinel comments in a file.
 * No-op if the file doesn't exist or lacks sentinels.
 */
export function updateModuleIndex(filePath: string, aiDir: string): void {
  if (isProtectedCopilotAlias(filePath, recordedModeOf(aiDir, COPILOT_INSTRUCTIONS_FILE) === 'unmanaged',
    content => inferVendorMode(COPILOT_INSTRUCTIONS_FILE, content).inferredMode === 'unmanaged')) return;
  const fullPath = path.resolve(filePath);
  if (!fs.existsSync(fullPath)) return;
  let content = fs.readFileSync(fullPath, 'utf-8');
  const index = generateModuleIndex(aiDir);
  if (!index) return; // No manifest to read: the index it has is the better one
  const re = new RegExp(
    escapeRegexStr(MODULE_INDEX_START) + '[\\s\\S]*?' + escapeRegexStr(MODULE_INDEX_END),
  );
  const block = `${MODULE_INDEX_START}\n${index}${MODULE_INDEX_END}`;
  // Up to date already, CRLF or not: leave the file alone
  if (re.test(content) && re.exec(content)![0].replace(/\r\n/g, '\n') !== block) {
    content = content.replace(re, () => block);
    fs.writeFileSync(fullPath, content);
  }
}

function escapeRegexStr(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Plan every source before the first is merged: that throws where the text cannot go.
 * A run that stops partway has written what comes before, and append adds that again
 * the next time (#541).
 */
export function assertTextFits(sources: string[], aiDir: string, mergeStrategy: MergeStrategy, options: CLIOptions): void {
  const run = { ...newMergeRun(), quiet: true };
  for (const source of sources) migrateSource(source, aiDir, mergeStrategy, true, true, false, options, true, run);
}

/** Merge one source into its modules. It becomes a pointer when the caller runs writePointers(run.pointers). */
export function migrateSource(
  sourcePath: string,
  aiDir: string,
  mergeStrategy: MergeStrategy,
  dryRun: boolean,
  noBackup: boolean,
  keepSummary: boolean,
  options: CLIOptions,
  coexist: boolean,
  run: MergeRun,
): SourceMigrationResult {
  const fullPath = path.resolve(sourcePath);
  if (!fs.existsSync(fullPath)) {
    return {
      source: sourcePath,
      skipped: true,
      skipReason: 'File not found',
      lineCount: 0,
      sectionCount: 0,
      actions: [],
      registrations: [],
    };
  }

  const content = fs.readFileSync(fullPath, 'utf-8');

  // Skip if already a thin pointer
  if (CHARTER_OWNED_MARKERS.some(marker => content.includes(marker))) {
    return {
      source: sourcePath,
      skipped: true,
      skipReason: 'Already a thin pointer',
      lineCount: content.split('\n').length,
      sectionCount: 0,
      actions: [{ type: 'SKIP', target: sourcePath, detail: 'Already a thin pointer' }],
      registrations: [],
    };
  }

  const lines = content.split('\n');
  // A copied preflight block is Charter's text, never a rule; edits inside it are the user's (#448).
  const sections = parseMarkdownSections(withoutPreflightLines(content));

  // Load existing ADF for dedup
  let existingAdf: AdfDocument | undefined;
  if (mergeStrategy === 'dedupe') {
    try {
      const core = readModule(aiDir, 'core.adf', run);
      if (core !== undefined) existingAdf = parseAdf(core);
    } catch {
      // If parse fails, proceed without dedup
    }
  }

  // Build trigger map from manifest for content-based module routing
  let triggerMap: TriggerMap | undefined;
  const manifestPath = path.join(aiDir, 'manifest.adf');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifestDoc = parseAdf(run.manifestText ?? fs.readFileSync(manifestPath, 'utf-8'));
      const manifest = parseManifest(manifestDoc);
      triggerMap = {};
      for (const mod of manifest.onDemand) {
        if (mod.triggers.length > 0) {
          triggerMap[mod.path] = mod.triggers.map(t => t.toLowerCase());
        }
      }
    } catch {
      // Manifest parse failed — proceed without content-based routing
    }
  }

  const plan = buildMigrationPlan(sections, existingAdf, triggerMap);
  const actions: MigrationAction[] = [];

  // Group migrate items by target module and section
  const moduleGroups = groupByModule(plan.migrateItems);

  // Counted as the merge below will write them
  const counted = copyMergeRun(run);
  const written: MigrationItem[] = [];
  const moduleBackups = new Map<string, MigrationAction>();
  for (const [module, sectionGroups] of Object.entries(moduleGroups)) {
    const existing = moduleSections(aiDir, module, run);
    let replaces = false;
    if (mergeStrategy === 'dedupe') counted.seen.addSections(existing);
    const counts = Object.entries(sectionGroups).flatMap(([sec, items]) => {
      const copies = existing.filter(s => s.key === sec);
      const merge = mergeSection(aiDir, module, copies, sec, items, mergeStrategy, counted);
      // Here, so that a plan throws for metrics too. replace never adds to an old section,
      // though `copies` can still hold one that this source replaces under another name
      if (mergeStrategy !== 'replace' && merge.texts.length > 0 && copies.length > 0) sectionAsItems(module, copies[0]);
      replaces ||= merge.replaces !== undefined;
      written.push(...merge.items);
      return merge.texts.length > 0 ? [`${merge.texts.length} ${sec}${replacedNote(merge)}`] : [];
    });
    if (counts.length === 0) continue;
    if (replaces && !noBackup && needsBackup(aiDir, module, counted)) {
      const target = path.join(aiDir, module);
      moduleBackups.set(module, { type: 'BACKUP', target, detail: `copied to ${path.join(aiDir, '.backup')} before it is replaced` });
      actions.push(moduleBackups.get(module)!);
    }
    actions.push({
      type: 'MERGE',
      target: path.join(aiDir, module),
      detail: `+${counts.join(', +')}`,
    });
  }
  const registerAt = actions.length;
  // A module that is not there, and that all its text is a duplicate for, is not created
  const mergedModules = new Set(written.map(i => i.classification.targetModule));
  const targetModules = plan.targetModules.filter(m => mergedModules.has(m) || readModule(aiDir, m, run) !== undefined);

  if (plan.stayItems.length > 0) {
    const envItems = plan.stayItems.filter(i =>
      i.classification.reason.includes('Environment') || i.classification.reason.includes('runtime')
    );
    actions.push({
      type: 'KEEP',
      target: sourcePath,
      detail: `thin pointer + ${envItems.length} retained env rules`,
    });
  } else {
    actions.push({
      type: 'KEEP',
      target: sourcePath,
      detail: 'thin pointer (no retained items)',
    });
  }

  if (!noBackup) {
    actions.push({
      type: 'BACKUP',
      target: `${sourcePath}.pre-adf-migrate.bak`,
      detail: `Backup of ${sourcePath}`,
    });
  }

  // Register target modules in manifest.adf (#239). The writer is append-only and,
  // under dry-run, writes nothing. In a real run it runs after the module merge and
  // before the pointer, so the hybrid CLAUDE.md module index sees the new entries.
  const warn = (w: string) => run.quiet ? undefined : options.format === 'json' ? console.warn(`Warning: ${w}`) : console.log(`  Warning: ${w}`);
  const register = () => registerModules(manifestPath, targetModules, plan.migrateItems, { dryRun, onWarning: warn, manifestText: run.manifestText });
  let registration = dryRun ? register() : undefined;
  if (dryRun) run.manifestText = registration?.text ?? run.manifestText;

  // Callers drop recorded-unmanaged files from discovery, so reaching one here is
  // an explicit --source: an intent change. Record pointer first (upsert), and
  // restore the unmanaged entry if the migration then fails (#318, CP-6).
  const vendorName = path.relative(process.cwd(), fullPath).split(path.sep).join('/');
  const switchMode = !dryRun && isVendorFile(vendorName) && recordedModeOf(aiDir, vendorName) === 'unmanaged';
  const upsert = (mode: 'pointer' | 'unmanaged') => isVendorFile(vendorName)
    && recordVendorModes(manifestPath, [{ file: vendorName, mode }], 'upsert', { onWarning: warn }).results.every(r => r.status !== 'skipped');
  if (switchMode && !upsert('pointer')) {
    const detail = 'Its mode could not be recorded as pointer; nothing was migrated. Run: charter adf vendor status';
    return { source: sourcePath, skipped: true, skipReason: detail, lineCount: lines.length, sectionCount: 0, actions: [{ type: 'SKIP', target: sourcePath, detail }], registrations: [] };
  }

  const undo = () => {
    if (switchMode && !upsert('unmanaged')) warn(`${vendorName} is still recorded as pointer; restore it with: charter adf vendor set ${vendorName} unmanaged`);
  };

  if (dryRun) {
    // The same merge in memory, so that the next source is planned on what this one would leave (#538)
    for (const module of moduleBackups.keys()) needsBackup(aiDir, module, run);
    for (const [module, sectionGroups] of Object.entries(moduleGroups)) {
      applyMigrationToModule(aiDir, module, sectionGroups, mergeStrategy, run, true);
    }
  } else {
    try {
      // Backup
      if (!noBackup) {
        fs.writeFileSync(`${fullPath}.pre-adf-migrate.bak`, content);
      }

      // Ensure .ai/ exists
      fs.mkdirSync(aiDir, { recursive: true });

      // Merge into ADF modules
      for (const [module, action] of moduleBackups) {
        needsBackup(aiDir, module, run);
        action.detail = `copied to ${backupModule(aiDir, module, warn)}`;
      }
      for (const [module, sectionGroups] of Object.entries(moduleGroups)) {
        applyMigrationToModule(aiDir, module, sectionGroups, mergeStrategy, run);
      }

      const { registrations } = registration = register();
      run.pointers.push({
        source: sourcePath,
        fullPath,
        undo,
        // With retained STAY items (and optional architecture summary)
        write: () => writePointerWithRetained(fullPath, sourcePath, plan.stayItems, keepSummary ? { ...plan, migrateItems: written } : undefined, coexist, aiDir),
        after: [
          () => recordWrittenVendorModes(aiDir, [sourcePath], 'pointer', 'adf migrate', warn),
          // CLAUDE.md can be a pointer from before this run. For its own .ai always: a run
          // that failed can have added a module (#538). Another --ai-dir only if this run did.
          () => {
            const own = path.relative('.ai', aiDir) === '';
            if (path.basename(sourcePath) !== 'CLAUDE.md' && (own || registrations.some(r => r.status === 'added'))) updateModuleIndex('CLAUDE.md', aiDir);
          },
        ],
      });
    } catch (err: unknown) {
      undo();
      throw err;
    }
  }

  const registrations = registration?.registrations ?? [];
  actions.splice(registerAt, 0, ...registrations.map(r => toRegisterAction(r, manifestPath)));

  return {
    source: sourcePath,
    skipped: false,
    lineCount: lines.length,
    sectionCount: sections.length,
    plan,
    actions,
    registrations,
  };
}

// ============================================================================
// ADF Module Mutation
// ============================================================================

function groupByModule(
  items: MigrationItem[]
): Record<string, Record<string, MigrationItem[]>> {
  const result: Record<string, Record<string, MigrationItem[]>> = {};

  for (const item of items) {
    const mod = item.classification.targetModule;
    const sec = item.classification.targetSection;
    if (!result[mod]) result[mod] = {};
    if (!result[mod][sec]) result[mod][sec] = [];
    result[mod][sec].push(item);
  }

  return result;
}

function applyMigrationToModule(
  aiDir: string,
  module: string,
  sectionGroups: Record<string, MigrationItem[]>,
  mergeStrategy: MergeStrategy,
  run: MergeRun,
  dryRun = false,
): void {
  // Load or create module document
  const before = readModule(aiDir, module, run);
  if (before !== undefined) assertKeepsText(path.join(aiDir, module), before);
  let doc: AdfDocument = before === undefined ? { version: '0.1', sections: [] } : parseAdf(before);

  const ops: PatchOperation[] = [];
  // dedupe: what the module holds counts as seen, in a text section too (#448)
  if (mergeStrategy === 'dedupe') run.seen.addSections(doc.sections);

  for (const [sectionKey, items] of Object.entries(sectionGroups)) {
    const copies = doc.sections.filter(s => s.key === sectionKey);
    const [existingSection] = copies;
    const weight = items.some(i => i.classification.weight === 'load-bearing')
      ? 'load-bearing' as const
      : 'advisory' as const;
    const { texts: newItems, replaces } = mergeSection(aiDir, module, copies, sectionKey, items, mergeStrategy, run);
    if (newItems.length === 0) continue;

    if (!existingSection) {
      // Add new section with all items as list
      ops.push({
        op: 'ADD_SECTION',
        key: sectionKey,
        content: { type: 'list', items: newItems },
        weight,
      });
    } else if (replaces) {
      // One section for all copies, without the text on the header line
      doc.sections = doc.sections.filter(s => s === existingSection || s.key !== sectionKey);
      delete existingSection.inline;
      if (copies.some(s => s.weight === 'load-bearing')) existingSection.weight = 'load-bearing';
      ops.push({ op: 'REPLACE_SECTION', key: sectionKey, content: { type: 'list', items: newItems } });
    } else {
      const items = [...sectionAsItems(module, existingSection), ...newItems];
      ops.push({ op: 'REPLACE_SECTION', key: sectionKey, content: { type: 'list', items } });
    }
  }

  if (ops.length > 0) {
    doc = applyPatches(doc, ops);
  }

  // Post-patch weight promotion
  for (const [sectionKey, items] of Object.entries(sectionGroups)) {
    if (items.some(i => i.classification.weight === 'load-bearing')) {
      const section = doc.sections.find(s => s.key === sectionKey);
      if (section && section.weight !== 'load-bearing') {
        section.weight = 'load-bearing';
      }
    }
  }

  if (doc.sections.length > 0 || before !== undefined) writeModule(aiDir, module, formatAdf(doc), run, dryRun);
}

// ============================================================================
// Pointer Generation
// ============================================================================

function writePointerWithRetained(
  fullPath: string,
  fileName: string,
  stayItems: MigrationItem[],
  plan?: MigrationPlan,
  coexist: boolean = false,
  aiDir: string = '.ai',
): void {
  const baseName = path.basename(fileName);

  // Coexist mode for CLAUDE.md: use hybrid template with module index
  if (coexist && baseName === 'CLAUDE.md') {
    let pointer = POINTER_CLAUDE_MD_HYBRID;

    // Populate module index
    const index = generateModuleIndex(aiDir);
    if (index) {
      pointer = pointer.replace(
        `${MODULE_INDEX_START}\n${MODULE_INDEX_END}`,
        `${MODULE_INDEX_START}\n${index}${MODULE_INDEX_END}`,
      );
    }

    // Add retained env items
    const envItems = stayItems.filter(i =>
      i.classification.reason.includes('Environment') ||
      i.classification.reason.includes('runtime') ||
      i.classification.reason.includes('STAY')
    );
    if (envItems.length > 0) {
      const envSection = '\n## Environment\n' +
        envItems.map(i => stayItemText(i.element)).join('\n') + '\n';
      pointer = pointer.replace(/## Environment[\s\S]*$/, envSection.trim() + '\n');
    }

    // --keep-summary
    if (plan && plan.migrateItems.length > 0) {
      pointer += buildArchitectureSummary(plan);
    }

    fs.writeFileSync(fullPath, pointer);
    return;
  }

  // Replace mode (original behavior): thin pointer for all files
  let pointer = isGithubCopilotFile(fileName) ? copilotPointer(aiDir) : pointerTemplateFor(baseName);

  if (!pointer) {
    // Generic pointer for files without a template
    pointer = `# ${baseName}\n\n` +
      '> This project uses [ADF](https://github.com/Stackbilt-dev/charter) for AI agent context management.\n' +
      '> All stack rules, constraints, and architectural guidance live in `.ai/`.\n' +
      '> **Do not duplicate ADF rules here.**\n\n' +
      'See `.ai/manifest.adf` for the module routing manifest.\n';
  }

  // Add retained env items
  const envItems = stayItems.filter(i =>
    i.classification.reason.includes('Environment') ||
    i.classification.reason.includes('runtime') ||
    i.classification.reason.includes('STAY')
  );

  if (envItems.length > 0) {
    // If pointer already has ## Environment, replace that section
    // Otherwise append
    const envSection = '\n## Environment\n' +
      envItems.map(i => stayItemText(i.element)).join('\n') + '\n';

    if (pointer.includes('## Environment')) {
      // Replace from ## Environment to end (or next ##)
      pointer = pointer.replace(/## Environment[\s\S]*$/, envSection.trim() + '\n');
    } else {
      pointer += envSection;
    }
  }

  // --keep-summary: inject auto-generated architecture summary for agent orientation (#39)
  if (plan && plan.migrateItems.length > 0) {
    pointer += buildArchitectureSummary(plan);
  }

  fs.writeFileSync(fullPath, pointer);
}

// ============================================================================
// Output
// ============================================================================

function printTextResult(result: SourceMigrationResult, dryRun: boolean): void {
  console.log(`  Source: ${result.source} (${result.lineCount} lines, ${result.sectionCount} sections)`);

  if (result.skipped) {
    console.log(`    Skipped: ${result.skipReason}`);
    console.log('');
    return;
  }

  if (result.plan) {
    // Print per-section breakdown
    for (const item of result.plan.items) {
      const arrow = item.classification.decision === 'STAY' ? 'STAY' : item.classification.targetSection;
      const weight = item.classification.decision === 'MIGRATE' ? ` [${item.classification.weight}]` : '';
      const module = item.classification.decision === 'MIGRATE' ? `  ${item.classification.targetModule}` : '';
      const reason = item.classification.decision === 'STAY' ? ` (${item.classification.reason})` : '';
      const preview = item.element.content.length > 50
        ? item.element.content.slice(0, 47) + '...'
        : item.element.content;
      console.log(`    "${preview}"  → ${arrow}${weight}${module}${reason}`);
    }
    console.log('');

    // Print plan summary
    console.log('  Plan:');
    for (const action of result.actions) {
      console.log(`    ${action.type} ${action.target}  (${action.detail})`);
    }
  }
  console.log('');
}

// ============================================================================
// Audit Report (#40)
// ============================================================================

interface AuditModuleSummary {
  module: string;
  constraints: number;
  context: number;
  advisory: number;
  total: number;
  potentialMisroutes: string[];
}

interface AuditReport {
  source: string;
  modules: AuditModuleSummary[];
}

function buildAuditReport(result: SourceMigrationResult): AuditReport {
  if (!result.plan) return { source: result.source, modules: [] };

  const moduleMap = new Map<string, AuditModuleSummary>();

  for (const item of result.plan.migrateItems) {
    const mod = item.classification.targetModule;
    if (!moduleMap.has(mod)) {
      moduleMap.set(mod, { module: mod, constraints: 0, context: 0, advisory: 0, total: 0, potentialMisroutes: [] });
    }
    const entry = moduleMap.get(mod)!;
    const count = itemsForAdf(item).length;
    entry.total += count;
    if (item.classification.targetSection === 'CONSTRAINTS') entry.constraints += count;
    if (item.classification.targetSection === 'CONTEXT') entry.context += count;
    if (item.classification.targetSection === 'ADVISORY') entry.advisory += count;

    // Flag potential misroutes: routed to core.adf but has non-zero scores for specialized modules
    if (mod === 'core.adf' && item.classification.routingTrace) {
      const scores = item.classification.routingTrace.candidateScores;
      const betterModule = Object.entries(scores)
        .filter(([m, s]) => m !== 'core.adf' && s > 0)
        .sort(([, a], [, b]) => (b as number) - (a as number))[0];
      if (betterModule) {
        const preview = item.element.content.length > 50
          ? item.element.content.slice(0, 47) + '...'
          : item.element.content;
        entry.potentialMisroutes.push(`"${preview}" (score: ${betterModule[0]}=${betterModule[1]})`);
      }
    }
  }

  return { source: result.source, modules: [...moduleMap.values()] };
}

function printAuditReport(result: SourceMigrationResult): void {
  if (!result.plan || result.skipped) return;

  const report = buildAuditReport(result);
  console.log(`  Audit: ${report.source}`);

  if (report.modules.length === 0) {
    console.log('    No items migrated.');
    return;
  }

  for (const mod of report.modules) {
    const parts: string[] = [];
    if (mod.constraints > 0) parts.push(`${mod.constraints} constraints`);
    if (mod.context > 0) parts.push(`${mod.context} context`);
    if (mod.advisory > 0) parts.push(`${mod.advisory} advisory`);
    console.log(`    ${mod.module}: ${parts.join(', ')} (${mod.total} total)`);
    for (const misroute of mod.potentialMisroutes) {
      console.log(`      [?] possible misroute: ${misroute}`);
    }
  }
  console.log('');
}

