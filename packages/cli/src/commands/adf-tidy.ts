/**
 * charter adf tidy
 *
 * Scans vendor config files for content beyond the thin pointer, classifies
 * and routes it to the appropriate ADF modules, and restores the thin pointer.
 * Designed as a composable primitive for the pre-commit hook (#24).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { copilotPointer, isGithubCopilotFile } from './copilot-pointer';
import {
  parseAdf,
  formatAdf,
  applyPatches,
  parseManifest,
  parseMarkdownSections,
  isExactDuplicate,
  buildMigrationPlan,
  stripCharterSentinels,
  codeFenceMask,
  findCodeFences,
  COMPILE_BANNER_MARKER,
} from '@stackbilt/adf';
import type { AdfDocument, PatchOperation, MigrationItem, TriggerMap } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { getFlag, getFlagValues } from '../flags';
import { POINTER_MARKERS } from './adf';
import { codeBlockItem, stayItemText, textSectionItem } from './code-block-text';
import { editedSessionStart, pointerTemplateFor } from './pointer-templates';
import { splitPreflightBlock, withEditedBlocks, withoutPristineBlocks } from './preflight-block';
import { discoverAgentConfigFiles, fileIdentity } from './adf-migrate';
import { charterTemplateLines, isVendorFile, resolveVendorMode } from './adf-vendor';
import { isGeneratedContextModule } from './generated-context';
import type { ModeSource, VendorFile, VendorMode } from './adf-vendor';

// ============================================================================
// Constants
// ============================================================================

/** Compile target for each file `adf compile` can write, for remediation text. */
const COMPILE_TARGET_OF: Record<string, string> = {
  'CLAUDE.md': 'claude',
  'AGENTS.md': 'agents',
  '.cursorrules': 'cursor',
  'GEMINI.md': 'gemini',
};

type TidySkipReason =
  | 'banner'
  | 'recorded-compiled'
  | 'recorded-unmanaged'
  | 'inferred-unmanaged'
  | 'recorded-pointer-no-marker';

export const TIDY_MSG = {
  compiledBanner: '{file} is `charter adf compile` output, not a thin pointer — skipping. Its content is generated from {aiDir}/, so tidy will not ingest it. Edit the {aiDir}/ modules and re-run: charter adf compile --write',
  recordedCompiledPointer: '{file} is recorded as compiled but has no compile banner — skipping. If it is meant to be a pointer: charter adf vendor set {file} pointer, then charter adf tidy --source {file}. To regenerate it as compiled output instead{discards}: charter adf compile --target {target} --write',
  recordedCompiledHand: '{file} is recorded as compiled but has no compile banner — skipping. If it is hand-authored: charter adf vendor set {file} unmanaged. To regenerate it as compiled output instead (discards its hand-authored content): charter adf compile --target {target} --write --force',
  unmanaged: '{file} is unmanaged ({source}) — skipping. To move its rules into {aiDir}/: charter adf migrate --source {file}',
  pointerNoMarker: '{file} is recorded as a pointer but has no Charter pointer marker — skipping rather than guessing. See: charter adf vendor status',
  sourceMissingValue: '--source needs a file path, e.g. --source CLAUDE.md. Repeat it to tidy several files.',
  printPathsWithJson: '--print-paths prints plain paths; it cannot be combined with --format json.',
} as const;

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? values[key] : whole));
}

/**
 * The skip warning for a file recorded compiled that carries no banner. The
 * content-preserving fix comes first: regenerating would discard what the file
 * holds beyond .ai/ (#318).
 */
function recordedCompiledWarning(file: string, aiDir: string, target: string, hasMarker: boolean): string {
  if (!hasMarker) return fill(TIDY_MSG.recordedCompiledHand, { file, target });
  const n = countExtractable(file, aiDir);
  const discards = n > 0 ? ` (discards ${n} item(s) not in ${aiDir}/)` : '';
  return fill(TIDY_MSG.recordedCompiledPointer, { file, target, discards });
}

/** The repo-root vendor name `file` refers to, or null for any other path. */
function vendorNameOf(file: string): VendorFile | null {
  const name = path.relative(process.cwd(), path.resolve(file)).split(path.sep).join('/');
  return isVendorFile(name) ? name : null;
}

// ============================================================================
// Types
// ============================================================================

const SECTION_SIZE_WARN_THRESHOLD = 20;

interface TidyFileResult {
  file: string;
  /**
   * `compiled` — `adf compile` output (banner) or recorded compiled; tidy leaves it alone (#296).
   * `unmanaged` — recorded unmanaged, or a hand-authored file with no Charter marker (#318).
   */
  status: 'clean' | 'tidied' | 'not-found' | 'compiled' | 'unmanaged';
  itemsExtracted: number;
  routing: Record<string, number>;
  /** The repo-root vendor name, or null for any other --source path (old marker logic). */
  vendorFile: VendorFile | null;
  mode: VendorMode | null;
  source: ModeSource | null;
  /** Set iff status is compiled or unmanaged. */
  skipReason: TidySkipReason | null;
}

interface TidyGate {
  vendorFile: VendorFile | null;
  mode: VendorMode | null;
  source: ModeSource | null;
  /** Set when the file must not be processed. */
  skip?: { status: 'compiled' | 'unmanaged'; skipReason: TidySkipReason; warning: string | null };
}

/**
 * Decide from the vendor-mode record whether tidy may process `file` (#318).
 * Only a pointer that carries no banner and at least one POINTER_MARKERS is
 * processed. The banner is checked first, whatever the record says (#296).
 * A non-vendor path keeps today's marker logic. Never writes the record.
 */
function tidyGate(file: string, content: string, aiDir: string, named: boolean): TidyGate {
  const vendorFile = vendorNameOf(file);
  const r = vendorFile ? resolveVendorMode(aiDir, vendorFile) : null;
  const gate: TidyGate = { vendorFile, mode: r?.mode ?? null, source: r?.source ?? null };
  const skip = (status: 'compiled' | 'unmanaged', skipReason: TidySkipReason, warning: string | null): TidyGate =>
    ({ ...gate, skip: { status, skipReason, warning } });

  if (content.includes(COMPILE_BANNER_MARKER)) {
    return skip('compiled', 'banner', fill(TIDY_MSG.compiledBanner, { file, aiDir }));
  }
  if (!r) return gate;
  const hasMarker = POINTER_MARKERS.some(marker => content.includes(marker));
  if (r.mode === 'compiled') {
    return skip('compiled', 'recorded-compiled',
      recordedCompiledWarning(file, aiDir, COMPILE_TARGET_OF[r.file] ?? 'all', hasMarker));
  }
  if (r.mode === 'unmanaged') {
    // An unrecorded hand-authored file was silently 'not-found' before #318; it
    // is explained only when named with --source, so whole-tree runs stay quiet.
    const recorded = r.source === 'recorded';
    return skip('unmanaged', recorded ? 'recorded-unmanaged' : 'inferred-unmanaged',
      recorded || named ? fill(TIDY_MSG.unmanaged, { file, aiDir, source: r.source }) : null);
  }
  if (!hasMarker) return skip('unmanaged', 'recorded-pointer-no-marker', fill(TIDY_MSG.pointerNoMarker, { file }));
  return gate;
}

interface ModuleSizeWarning {
  module: string;
  section: string;
  itemCount: number;
}

interface ItemRoute {
  item: string;
  targetModule: string;
  targetSection: string;
  headingModule: string;
  phraseOverride?: string;
  candidateScores: Record<string, number>;
}

interface TidyResult {
  dryRun: boolean;
  files: TidyFileResult[];
  totalExtracted: number;
  modulesModified: string[];
  moduleWarnings: ModuleSizeWarning[];
  /** Explanations for files tidy deliberately did not process. */
  warnings: string[];
  /** Populated when --verbose: per-item routing trace for each migrated item. */
  itemRoutes?: ItemRoute[];
  /** The files tidy wrote (or would write under --dry-run), repo-relative POSIX (#320). Additive. */
  paths: TidyPaths;
}

interface TidyPaths {
  /** Vendor files with status 'tidied', in source order. */
  vendor: string[];
  /** `${aiDir}/${module}` for each modulesModified entry, in that order. */
  modules: string[];
}

/** A path relative to the working directory, with forward slashes. */
function repoRelative(p: string): string {
  return path.relative(process.cwd(), path.resolve(p)).split(path.sep).join('/');
}

/**
 * The --source values with names for the same physical file dropped, keeping
 * the first spelling: AGENTS.md and agents.md on a case-insensitive mount, or a
 * hard link (#320). A missing path is keyed by its resolved path.
 */
function dedupeSources(sources: string[]): string[] {
  const seen = new Set<string>();
  return sources.filter(source => {
    const full = path.resolve(source);
    const key = fs.existsSync(full) ? `id:${fileIdentity(full)}` : `path:${full}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ============================================================================
// Command Entry
// ============================================================================

export async function adfTidyCommand(options: CLIOptions, args: string[]): Promise<number> {
  const dryRun = args.includes('--dry-run');
  const ciMode = args.includes('--ci');
  const verbose = args.includes('--verbose');
  const printPaths = args.includes('--print-paths');
  const sources = dedupeSources(getFlagValues(args, '--source', TIDY_MSG.sourceMissingValue));
  const named = sources.length > 0;
  const aiDir = getFlag(args, '--ai-dir') || '.ai';
  if (printPaths && options.format === 'json') throw new CLIError(TIDY_MSG.printPathsWithJson);

  // Determine which files to scan. discoverAgentConfigFiles reports one physical
  // file once, so AGENTS.md and agents.md on a case-insensitive mount are not
  // walked twice (#302).
  const targets = named ? sources : discoverAgentConfigFiles();

  if (targets.length === 0) {
    if (options.format === 'json') {
      console.log(JSON.stringify({ dryRun, files: [], totalExtracted: 0, modulesModified: [], moduleWarnings: [], warnings: [], paths: { vendor: [], modules: [] } }, null, 2));
    } else if (!printPaths) {
      console.log('  No vendor config files found.');
    }
    return EXIT_CODE.SUCCESS;
  }

  // Load trigger map from manifest
  const triggerMap = loadTriggerMap(aiDir);

  const fileResults: TidyFileResult[] = [];
  const warnings: string[] = [];
  const allModuleGroups: Record<string, Record<string, MigrationItem[]>> = {};
  // Vendor files are rewritten only after every module is written: if a module
  // write fails, the vendor file still holds the text (#448).
  const restores: Array<() => void> = [];

  for (const file of targets) {
    const fullPath = path.resolve(file);
    const content = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8') : null;
    const gate = content === null
      ? { vendorFile: vendorNameOf(file), mode: null, source: null }
      : tidyGate(file, content, aiDir, named);
    const base = { file, vendorFile: gate.vendorFile, mode: gate.mode, source: gate.source, skipReason: null };

    if (gate.skip) {
      fileResults.push({ ...base, status: gate.skip.status, skipReason: gate.skip.skipReason, itemsExtracted: 0, routing: {} });
      if (gate.skip.warning) warnings.push(gate.skip.warning);
      continue;
    }

    const result = analyzeVendorFile(file, aiDir, triggerMap);

    if (!result || result.compiled) {
      fileResults.push({ ...base, status: 'not-found', itemsExtracted: 0, routing: {} });
      continue;
    }

    if (result.migrateItems.length === 0) {
      if (result.needsRestore) {
        fileResults.push({ ...base, status: 'tidied', itemsExtracted: 0, routing: {} });
        restores.push(() => restorePointer(file, result, aiDir));
      } else {
        fileResults.push({ ...base, status: 'clean', itemsExtracted: 0, routing: {} });
      }
      continue;
    }

    // Group items by module
    const moduleGroups = groupByModule(result.migrateItems);
    const routing: Record<string, number> = {};
    for (const [mod, sections] of Object.entries(moduleGroups)) {
      const count = Object.values(sections).reduce((sum, items) => sum + items.length, 0);
      routing[mod] = count;
      // Accumulate for batch write
      if (!allModuleGroups[mod]) allModuleGroups[mod] = {};
      for (const [sec, items] of Object.entries(sections)) {
        if (!allModuleGroups[mod][sec]) allModuleGroups[mod][sec] = [];
        allModuleGroups[mod][sec].push(...items);
      }
    }

    fileResults.push({
      ...base,
      status: 'tidied',
      itemsExtracted: result.migrateItems.length,
      routing,
    });

    restores.push(() => restorePointer(file, result, aiDir));
  }

  // Apply accumulated changes to ADF modules, then restore the thin pointers (if not dry-run)
  if (!dryRun) {
    for (const [module, sectionGroups] of Object.entries(allModuleGroups)) {
      const modulePath = path.join(aiDir, module);
      applyMigrationToModule(modulePath, sectionGroups);
    }
    for (const restore of restores) restore();
  }

  const totalExtracted = fileResults.reduce((sum, f) => sum + f.itemsExtracted, 0);
  const modulesModified = Object.keys(allModuleGroups);

  // Check module health — warn when sections grow past the threshold.
  // In dry-run mode project counts (current + incoming); otherwise read written files.
  const moduleWarnings: ModuleSizeWarning[] = dryRun
    ? projectModuleWarnings(aiDir, allModuleGroups)
    : scanModuleWarnings(aiDir, modulesModified);

  // Collect per-item routing trace when --verbose, in JSON mode, or in dry-run
  // (dry-run always shows the plan so users can review before applying — #198)
  let itemRoutes: ItemRoute[] | undefined;
  if (verbose || options.format === 'json' || dryRun) {
    itemRoutes = [];
    for (const [, sectionGroups] of Object.entries(allModuleGroups)) {
      for (const [, items] of Object.entries(sectionGroups)) {
        for (const item of items) {
          const trace = item.classification.routingTrace;
          itemRoutes.push({
            item: item.element.content.slice(0, 100),
            targetModule: item.classification.targetModule,
            targetSection: item.classification.targetSection,
            headingModule: trace?.headingModule ?? item.classification.targetModule,
            phraseOverride: trace?.phraseOverride,
            candidateScores: trace?.candidateScores ?? {},
          });
        }
      }
    }
  }

  const paths: TidyPaths = {
    vendor: fileResults.filter(f => f.status === 'tidied').map(f => repoRelative(f.file)),
    modules: modulesModified.map(m => repoRelative(path.join(aiDir, m))),
  };
  const result: TidyResult = { dryRun, files: fileResults, totalExtracted, modulesModified, moduleWarnings, warnings, itemRoutes, paths };

  // Output
  if (options.format === 'json') {
    console.log(JSON.stringify(result, null, 2));
  } else if (printPaths) {
    // stdout is exactly one typed line per file written, for the pre-commit hook.
    for (const warning of warnings) console.error(`  ⚠ ${warning}`);
    for (const p of paths.vendor) console.log(`vendor ${p}`);
    for (const p of paths.modules) console.log(`module ${p}`);
  } else {
    printTextResult(result);
  }

  // Exit codes: in --ci mode, exit 1 if bloat was found (for pre-commit gating)
  if (ciMode && totalExtracted > 0 && dryRun) {
    return EXIT_CODE.POLICY_VIOLATION;
  }

  return EXIT_CODE.SUCCESS;
}

// ============================================================================
// Analysis
// ============================================================================

interface AnalysisResult {
  migrateItems: MigrationItem[];
  stayItems: MigrationItem[];
  /** The user's own lines from the pointer's header area, kept when the file is rewritten (#448). */
  headerLines: string[];
  needsRestore: boolean;
  /** The file is `adf compile` output — nothing to ingest, nothing to restore. */
  compiled?: boolean;
}

/**
 * How many items `adf tidy --dry-run` would extract from one pointer file into
 * aiDir: what `adf compile --check` uses to tell a clean pointer from a bloated
 * one (#318). 0 for a missing file, compile output, or a file with no pointer
 * marker. Read-only.
 */
export function countExtractable(filePath: string, aiDir: string): number {
  const result = analyzeVendorFile(filePath, aiDir, loadTriggerMap(aiDir));
  return result && !result.compiled ? result.migrateItems.length : 0;
}

function analyzeVendorFile(
  filePath: string,
  aiDir: string,
  triggerMap: TriggerMap | undefined,
): AnalysisResult | null {
  const fullPath = path.resolve(filePath);
  if (!fs.existsSync(fullPath)) return null;

  const content = fs.readFileSync(fullPath, 'utf-8');

  // Compile output is rendered FROM .ai/. Everything past its banner is the
  // compiled ruleset, so ingesting it would copy .ai/ back into .ai/ and restore
  // rules the user deliberately deleted (#296). Checked before the pointer test
  // because a compile artifact is Charter-owned but is not a thin pointer.
  if (content.includes(COMPILE_BANNER_MARKER)) {
    return { migrateItems: [], stayItems: [], headerLines: [], needsRestore: false, compiled: true };
  }

  // If it's not a thin pointer at all, skip — use `adf migrate` instead
  if (!POINTER_MARKERS.some(marker => content.includes(marker))) {
    return null;
  }

  // Extract content beyond the thin pointer
  const { bloat: beyondPointer, headerLines } = extractBeyondPointer(content, filePath, aiDir);
  if (!beyondPointer.trim()) {
    return { migrateItems: [], stayItems: [], headerLines, needsRestore: false };
  }

  // Parse and classify the extracted content
  const sections = parseMarkdownSections(beyondPointer);

  // Load ALL existing ADF modules for dedup (not just core.adf — items may have
  // been routed to any domain module in a previous session).
  const existingAdf = loadAllAdfModules(aiDir);

  const plan = buildMigrationPlan(sections, existingAdf, triggerMap);
  return {
    migrateItems: plan.migrateItems,
    stayItems: plan.stayItems,
    headerLines,
    needsRestore: true,
  };
}

/**
 * Extract content that was added beyond the thin pointer.
 *
 * Strategy: scan for H2 sections that aren't ## Environment — those are bloat.
 * Any content before the first H2 that isn't part of the pointer is also bloat.
 * The ## Environment section and its items are legitimate retained content.
 */

/** True for H2 headings that should stay in the vendor file verbatim (#198). */
function isRetainedHeading(trimmedLine: string): boolean {
  return (
    /^## (Environment|Module Index)$/.test(trimmedLine) ||
    /^## Session\b/i.test(trimmedLine) ||
    /^## .*\b(Protocol|Receipt|Provenance|Registration)\b/i.test(trimmedLine)
  );
}

/**
 * Read all retained sections (Environment + operational protocol headings) from
 * vendor file content and return them as a verbatim block to re-append after the
 * thin pointer, without any unedited preflight block (the pointer has its own,
 * #448). A `## ` line inside a code fence is not a heading. Used by
 * restorePointer to preserve section structure (#198), and by the compile
 * overwrite guard to detect user notes worth refusing over (#295).
 */
export function readRetainedSections(content: string): string {
  const lines = withoutPristineBlocks(content).split('\n');
  const inCode = codeFenceMask(lines);
  const out: string[] = [];
  let inRetained = false;

  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!inCode[i] && trimmed.startsWith('## ')) {
      // Session Start was part of the generated CLAUDE.md pointer through 2.x, so it
      // is not carried here. restorePointer keeps any lines the user wrote in it.
      if (trimmed === '## Session Start') {
        inRetained = false;
        continue;
      }
      inRetained = isRetainedHeading(trimmed);
      if (inRetained) out.push(line);
      continue;
    }
    if (inRetained) out.push(line);
  }

  // Trim trailing blank lines
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out.length > 0 ? '\n\n' + out.join('\n') + '\n' : '';
}

function extractBeyondPointer(content: string, fileName: string, aiDir: string): { bloat: string; headerLines: string[] } {
  const baseName = path.basename(fileName);
  const template = isGithubCopilotFile(fileName) ? copilotPointer(aiDir) : pointerTemplateFor(baseName);

  if (!template) return { bloat: '', headerLines: [] };

  // Strip charter-managed sentinel blocks before scanning for bloat.
  // Without this, tidy treats the module index table as user-authored content.
  // The preflight block goes first (#448): it is never bloat, and one the user
  // edited stays in place (restorePointer keeps it) instead of moving into .ai/.
  const lines = stripCharterSentinels(splitPreflightBlock(content).rest).split('\n');
  const inCode = codeFenceMask(lines);
  const bloatLines: string[] = [];
  // A header-shaped line no Charter template has is the user's: kept, not dropped (#448).
  const generated = new Set([...charterTemplateLines(), ...template.split('\n').map(l => l.trim())]);
  const headerLines: string[] = [];
  let inEnvironmentSection = false;
  let inPointerHeader = true; // Start true — skip the pointer preamble

  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim();

    // Detect pointer header lines — skip them
    if (inPointerHeader) {
      if (
        trimmed === '' ||
        trimmed.startsWith('#') && !trimmed.startsWith('## ') ||
        trimmed.startsWith('>') ||
        trimmed.startsWith('<!--') ||
        POINTER_MARKERS.some(m => trimmed.includes(m)) ||
        trimmed.includes('.ai/manifest.adf') ||
        trimmed.includes('auto-managed by Charter') ||
        trimmed.includes('module routing manifest') ||
        trimmed.includes('See `.ai/') ||
        trimmed.startsWith('See .ai/')
      ) {
        if (trimmed !== '' && !generated.has(trimmed)) headerLines.push(line.replace(/\r$/, ''));
        continue;
      }
      // Once we hit a non-pointer line, we're past the header
      if (trimmed.startsWith('## ')) {
        inPointerHeader = false;
        // Fall through to section detection below
      } else {
        inPointerHeader = false;
        // Non-header, non-section content — treat as bloat
        bloatLines.push(line);
        continue;
      }
    }

    // Section detection: a `## ` line inside a code fence is not a heading
    if (!inCode[i] && trimmed.startsWith('## ')) {
      // Charter-managed and operational protocol sections retained in the vendor file (#198).
      const retained = isRetainedHeading(trimmed);
      if (retained) {
        inEnvironmentSection = true;
        continue;
      } else {
        inEnvironmentSection = false;
        // Non-retained H2 section = bloat
        bloatLines.push(line);
        continue;
      }
    }

    if (inEnvironmentSection) {
      // Environment items are retained — not bloat
      continue;
    }

    // Everything else after the pointer that's not in ## Environment = bloat
    bloatLines.push(line);
  }

  return { bloat: bloatLines.join('\n'), headerLines };
}

// ============================================================================
// Module Mutation (reused from adf-migrate pattern)
// ============================================================================

function groupByModule(
  items: MigrationItem[],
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
  modulePath: string,
  sectionGroups: Record<string, MigrationItem[]>,
): void {
  let doc: AdfDocument;
  if (fs.existsSync(modulePath)) {
    doc = parseAdf(fs.readFileSync(modulePath, 'utf-8'));
  } else {
    doc = { version: '0.1', sections: [] };
  }

  const ops: PatchOperation[] = [];

  for (const [sectionKey, items] of Object.entries(sectionGroups)) {
    const existingSection = doc.sections.find(s => s.key === sectionKey);
    const weight = items.some(i => i.classification.weight === 'load-bearing')
      ? 'load-bearing' as const
      : 'advisory' as const;
    // The same item from two vendor files, or twice in one, is written once
    const newItems = items.map(i => formatItemForAdf(i))
      .filter((text, n, all) => !all.slice(0, n).some(earlier => isExactDuplicate(earlier, text)));

    if (!existingSection) {
      ops.push({
        op: 'ADD_SECTION',
        key: sectionKey,
        content: { type: 'list', items: newItems },
        weight,
      });
    } else if (existingSection.content.type === 'text') {
      const existingText = existingSection.content.value.trim();
      ops.push({
        op: 'REPLACE_SECTION',
        key: sectionKey,
        content: { type: 'list', items: existingText ? [textSectionItem(existingText), ...newItems] : newItems },
      });
    } else {
      for (const formatted of newItems) {
        // Dedup against existing content: only the same text, never a near-duplicate (#448)
        if (existingSection.content.type === 'list') {
          const isDup = existingSection.content.items.some(existing =>
            isExactDuplicate(existing, formatted)
          );
          if (isDup) continue;
        }
        ops.push({ op: 'ADD_BULLET', section: sectionKey, value: formatted });
      }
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

  fs.writeFileSync(modulePath, formatAdf(doc));
}

function formatItemForAdf(item: MigrationItem): string {
  const el = item.element;
  switch (el.type) {
    case 'rule':
      return el.content;
    case 'code-block': {
      // Preserve the full code block so nothing is lost on round-trip (#198).
      // Wrap in a fenced block so the ADF formatter keeps it as a text body.
      return codeBlockItem(el);
    }
    case 'table-row':
      return el.content;
    case 'table-block':
      return el.content;
    case 'prose':
      return el.content;
  }
  return el.content;
}

// ============================================================================
// Pointer Restoration
// ============================================================================

/**
 * Put text that stays in the vendor file under its kept ## Environment heading,
 * or a new one. It goes first in it: a fence the user left open runs to the end
 * of the file, so nothing can be added after it.
 */
function withStayText(retained: string, stay: string[]): string {
  if (stay.length === 0) return retained;
  const lines = retained.split('\n');
  const inCode = codeFenceMask(lines);
  const at = lines.findIndex((l, i) => !inCode[i] && l.trim() === '## Environment');
  if (at === -1) return `\n\n## Environment\n${stay.join('\n')}${retained}`;
  return [...lines.slice(0, at + 1), ...stay, ...lines.slice(at + 1)].join('\n');
}

/**
 * Everything tidy leaves in the vendor file, as it goes under ## Environment:
 * the user's header lines, then each item that stays, whatever the reason
 * (#448). Only an item .ai/ already has word for word, or a line of a Charter
 * pointer template, is left out.
 */
function stayText(analysis: Pick<AnalysisResult, 'stayItems' | 'headerLines'>): string[] {
  const generated = charterTemplateLines();
  const items = analysis.stayItems.filter(i => !i.classification.reason.startsWith('Already exists')).map(i => stayItemText(i.element));
  return [...analysis.headerLines, ...items.filter(text => !generated.has(text.trim()))];
}

function restorePointer(filePath: string, analysis: Pick<AnalysisResult, 'stayItems' | 'headerLines'>, aiDir: string): void {
  const fullPath = path.resolve(filePath);
  const baseName = path.basename(filePath);
  let pointer = isGithubCopilotFile(filePath) ? copilotPointer(aiDir) : pointerTemplateFor(baseName);

  if (!pointer) {
    pointer = `# ${baseName}\n\n` +
      '> **DO NOT add rules, constraints, or context to this file.**\n' +
      '> All project rules are managed in `.ai/` by Charter.\n' +
      '> See `.ai/manifest.adf` for the module routing manifest.\n';
  }

  // Read current file before overwriting — used to preserve retained sections.
  const { rest: currentContent, edited } = splitPreflightBlock(fs.readFileSync(fullPath, 'utf-8'));

  // Text that stays goes under ## Environment. Before #448 only code was kept
  // when the file had a kept section; other text that should stay was dropped.
  const stay = stayText(analysis);

  // Re-append user-authored retained sections (Environment, custom Session *,
  // Protocol, etc.) from
  // the current file verbatim so that operational protocol blocks survive the rewrite
  // (#198). readRetainedSections() covers the same heading set as extractBeyondPointer.
  // The user's own lines in a generated area are kept too (#448). They go last,
  // unless a fence left open in the retained text would swallow them.
  const retainedBlock = readRetainedSections(currentContent);
  const session = editedSessionStart(currentContent);
  const sessionFirst = session !== '' && findCodeFences(retainedBlock.split('\n')).some(f => f.open);
  if (retainedBlock) {
    // Drop any existing ## Environment block already in `pointer` — it will be
    // replaced by the verbatim block from the current file (which is fresher).
    pointer = pointer.replace(/\n## Environment[\s\S]*$/, '');
    if (sessionFirst) pointer = pointer.trimEnd() + session.trimEnd();
    pointer = pointer.trimEnd() + withStayText(retainedBlock, stay);
  } else if (stay.length > 0) {
    const envSection = `\n## Environment\n${stay.join('\n')}\n`;
    pointer = pointer.includes('## Environment')
      ? pointer.replace(/## Environment[\s\S]*$/, () => envSection.trim() + '\n')
      : pointer + envSection;
  }

  if (session && !sessionFirst) pointer = pointer.trimEnd() + session;
  fs.writeFileSync(fullPath, withEditedBlocks(pointer, edited));
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Load and merge all .adf modules in aiDir into a single synthetic AdfDocument
 * for dedup checking. This ensures items previously routed to any domain module
 * (backend.adf, security.adf, etc.) are recognized as duplicates on re-injection.
 * The generated context.adf is not the user's text, so it is left out (#448).
 */
function loadAllAdfModules(aiDir: string): AdfDocument | undefined {
  if (!fs.existsSync(aiDir)) return undefined;

  const allSections: AdfDocument['sections'] = [];

  let files: string[];
  try {
    files = fs.readdirSync(aiDir).filter(f => f.endsWith('.adf') && f !== 'manifest.adf');
  } catch {
    return undefined;
  }

  for (const file of files) {
    try {
      const text = fs.readFileSync(path.join(aiDir, file), 'utf-8');
      if (isGeneratedContextModule(file, text)) continue;
      const doc = parseAdf(text);
      allSections.push(...doc.sections);
    } catch {
      // skip unparseable modules
    }
  }

  if (allSections.length === 0) return undefined;
  return { sections: allSections } as AdfDocument;
}

/**
 * Scan written modules post-apply for sections that exceed the warning threshold.
 */
function scanModuleWarnings(aiDir: string, modules: string[]): ModuleSizeWarning[] {
  const warnings: ModuleSizeWarning[] = [];
  for (const mod of modules) {
    const p = path.join(aiDir, mod);
    if (!fs.existsSync(p)) continue;
    try {
      const doc = parseAdf(fs.readFileSync(p, 'utf-8'));
      for (const section of doc.sections) {
        if (section.content.type !== 'list') continue;
        const count = section.content.items.length;
        if (count >= SECTION_SIZE_WARN_THRESHOLD) {
          warnings.push({ module: mod, section: section.key, itemCount: count });
        }
      }
    } catch { /* skip unparseable */ }
  }
  return warnings;
}

/**
 * Project module sizes in dry-run mode: current items + incoming items per section.
 */
function projectModuleWarnings(
  aiDir: string,
  allModuleGroups: Record<string, Record<string, MigrationItem[]>>,
): ModuleSizeWarning[] {
  const warnings: ModuleSizeWarning[] = [];
  for (const [mod, sectionGroups] of Object.entries(allModuleGroups)) {
    const p = path.join(aiDir, mod);
    const currentCounts: Record<string, number> = {};
    if (fs.existsSync(p)) {
      try {
        const doc = parseAdf(fs.readFileSync(p, 'utf-8'));
        for (const section of doc.sections) {
          if (section.content.type === 'list') {
            currentCounts[section.key] = section.content.items.length;
          }
        }
      } catch { /* skip */ }
    }
    for (const [sectionKey, items] of Object.entries(sectionGroups)) {
      const projected = (currentCounts[sectionKey] ?? 0) + items.length;
      if (projected >= SECTION_SIZE_WARN_THRESHOLD) {
        warnings.push({ module: mod, section: sectionKey, itemCount: projected });
      }
    }
  }
  return warnings;
}

function loadTriggerMap(aiDir: string): TriggerMap | undefined {
  const manifestPath = path.join(aiDir, 'manifest.adf');
  if (!fs.existsSync(manifestPath)) return undefined;

  try {
    const manifestDoc = parseAdf(fs.readFileSync(manifestPath, 'utf-8'));
    const manifest = parseManifest(manifestDoc);
    const triggerMap: TriggerMap = {};
    for (const mod of manifest.onDemand) {
      if (mod.triggers.length > 0) {
        triggerMap[mod.path] = mod.triggers.map(t => t.toLowerCase());
      }
    }
    return triggerMap;
  } catch {
    return undefined;
  }
}

// ============================================================================
// Output
// ============================================================================

function printTextResult(result: TidyResult): void {
  const tidied = result.files.filter(f => f.status === 'tidied');
  const clean = result.files.filter(f => f.status === 'clean');

  // Printed before the early return below: a run whose only file was skipped has
  // nothing tidied, and "all clean" alone would leave the skip unexplained (#296).
  for (const warning of result.warnings) {
    console.log(`  ⚠ ${warning}`);
  }

  if (tidied.length === 0) {
    if (clean.length > 0 || result.warnings.length === 0) {
      console.log('  All remaining vendor files are clean.');
    }
    return;
  }

  const label = result.dryRun ? 'Would tidy' : 'Tidied';
  console.log(`  ${label} ${tidied.length} vendor file(s):`);

  for (const f of tidied) {
    const routes = Object.entries(f.routing)
      .map(([mod, count]) => `${mod} (${count})`)
      .join(', ');
    console.log(`    ${f.file}: ${f.itemsExtracted} items \u2192 ${routes}`);
  }

  // In dry-run mode always show per-item routing (not just with --verbose) so
  // users can review the plan before applying (#198).
  if (result.dryRun && result.itemRoutes && result.itemRoutes.length > 0) {
    console.log('');
    console.log('  Routing plan (run without --dry-run to apply, or adjust triggers first):');
    for (const r of result.itemRoutes) {
      const firstLine = r.item.split('\n')[0];
      const preview = firstLine.length > 70 ? firstLine.slice(0, 67) + '...' : firstLine;
      console.log(`    "${preview}"`);
      console.log(`      \u2192 ${r.targetModule} / ${r.targetSection}`);
    }
  }

  if (clean.length > 0) {
    console.log(`  ${clean.length} file(s) already clean.`);
  }

  // Verbose: per-item routing rationale
  if (result.itemRoutes && result.itemRoutes.length > 0) {
    console.log('');
    console.log('  Routing trace:');
    for (const r of result.itemRoutes) {
      const preview = r.item.length > 60 ? r.item.slice(0, 57) + '...' : r.item;
      const via = r.phraseOverride
        ? `phrase override (${r.phraseOverride})`
        : `scores: ${Object.entries(r.candidateScores).map(([m, s]) => `${m}=${s}`).join(', ')}`;
      console.log(`    "${preview}"`);
      console.log(`      → ${r.targetModule} / ${r.targetSection}  [${via}]`);
    }
  }

  if (result.moduleWarnings.length > 0) {
    console.log('');
    console.log('  ⚠ Module size warnings:');
    for (const w of result.moduleWarnings) {
      console.log(`    ${w.module} > ${w.section}: ${w.itemCount} items — consider running: charter adf prune`);
    }
  }

  if (result.dryRun) {
    console.log('');
    console.log('  Run without --dry-run to apply.');
  }
}
