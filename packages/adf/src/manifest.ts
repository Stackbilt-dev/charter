/**
 * ADF Manifest — parsing, trigger resolution, and module routing.
 *
 * Extracts structured manifest data from parsed ADF documents, resolves
 * which ON_DEMAND modules to load for a given task, and produces trigger
 * match reports for observability.
 */

import type {
  AdfDocument,
  Manifest,
  ManifestModule,
  SyncEntry,
  ManifestVendorEntry,
  BundleResult,
} from './types';
import { AdfParseError } from './errors';

// ============================================================================
// Manifest Parsing
// ============================================================================

/**
 * Whether a path from a manifest leads out of the folder that holds it. The manifest
 * comes with the repository and callers read and write what it names, so such a path
 * could reach any file of the user's. `\` separates too, and a part made only of
 * dots and spaces is refused unless it is `.` or `..`, since Windows drops the ones
 * at its end.
 */
export function leavesModuleDir(path: string): boolean {
  let depth = 0;
  for (const part of path.split(/[\\/]/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') depth--;
    else if (/^[. ]+$/.test(part)) return true;
    else depth++;
    if (depth < 0) return true;
  }
  return /^\s*[A-Za-z]:/.test(path);
}

/**
 * Extract a Manifest from a parsed ADF document (manifest.adf). Throws when a module
 * or SYNC source is outside the manifest's folder.
 */
export function parseManifest(doc: AdfDocument): Manifest {
  const manifest: Manifest = {
    version: doc.version,
    defaultLoad: [],
    onDemand: [],
    rules: [],
    sync: [],
    cadence: [],
    metrics: [],
    vendors: [],
  };

  for (const section of doc.sections) {
    switch (section.key) {
      case 'ROLE': {
        if (section.content.type === 'text') {
          manifest.role = section.content.value;
        }
        break;
      }
      case 'DEFAULT_LOAD': {
        if (section.content.type === 'list') {
          manifest.defaultLoad = section.content.items.map(i => i.trim());
        }
        break;
      }
      case 'ON_DEMAND': {
        if (section.content.type === 'list') {
          manifest.onDemand = section.content.items.map(parseTriggerEntry);
        }
        break;
      }
      case 'RULES': {
        if (section.content.type === 'list') {
          manifest.rules = section.content.items.map(i => i.trim());
        }
        break;
      }
      case 'SYNC': {
        if (section.content.type === 'list') {
          manifest.sync = section.content.items.map(parseSyncEntry).filter((e): e is SyncEntry => e !== null);
        }
        break;
      }
      case 'VENDORS': {
        // The last VENDORS section wins outright: an empty or non-list one means no entries.
        manifest.vendors = section.content.type === 'list' ? section.content.items.map(parseVendorEntry) : [];
        break;
      }
      case 'CADENCE': {
        if (section.content.type === 'map') {
          manifest.cadence = section.content.entries.map(e => ({
            check: e.key,
            frequency: e.value,
          }));
        }
        break;
      }
      case 'METRICS': {
        if (section.content.type === 'map') {
          const sources = section.content.entries.map(e => ({
            key: e.key,
            path: e.value,
          }));
          // Callers read these files, and on Windows touching `\\host\share` or `//host/share`
          // contacts that host, which a cloned repo must not be able to choose.
          const isNetwork = (p: string): boolean => /^[\\/]{2}/.test(p);
          manifest.metrics = sources.filter(s => !isNetwork(s.path));
          const network = sources.filter(s => isNetwork(s.path));
          if (network.length > 0) manifest.networkMetrics = network;
        }
        break;
      }
      case 'BUDGET': {
        if (section.content.type === 'map') {
          const maxTokens = section.content.entries.find(e => e.key === 'MAX_TOKENS');
          if (maxTokens) {
            const parsed = parseInt(maxTokens.value, 10);
            if (!isNaN(parsed)) {
              manifest.tokenBudget = parsed;
            }
          }
        }
        break;
      }
    }
  }

  const outside = [...manifest.defaultLoad, ...manifest.onDemand.map(m => m.path), ...manifest.sync.map(s => s.source)].filter(leavesModuleDir);
  if (outside.length > 0) {
    throw new AdfParseError(`manifest.adf names files outside its own folder, which Charter does not open: ${outside.join(', ')}. Move them into the folder and correct the paths.`);
  }
  return manifest;
}

/**
 * Parse a SYNC entry like:
 *   "governance.adf -> src/adf-read.ts"
 * Split at the first arrow that has text before it. Not one pattern, here and in parseTriggerEntry: `.`
 * does not match U+2028 or U+2029, so an entry with one was dropped, or read as a path with no triggers,
 * and a pattern for the whole entry is quadratic on a long run of spaces (#520).
 */
function parseSyncEntry(entry: string): SyncEntry | null {
  const arrow = entry.indexOf('->', 1);
  if (arrow === -1 || arrow + 2 === entry.length) return null;
  return { source: entry.slice(0, arrow).trim(), target: entry.slice(arrow + 2).trim() };
}

/** `<file>: <mode>`. Anything else keeps its raw text with null file and mode. */
const VENDOR_ENTRY_RE = /^(\S+?)\s*:\s*(pointer|compiled|unmanaged)$/;

/**
 * Parse a VENDORS entry like:
 *   "CLAUDE.md: pointer"
 * Never throws (#318): a malformed item keeps its raw text with null file and mode.
 */
function parseVendorEntry(entry: string): ManifestVendorEntry {
  const raw = entry.trim();
  const match = raw.match(VENDOR_ENTRY_RE);
  return match ? { raw, file: match[1], mode: match[2] } : { raw, file: null, mode: null };
}

const BUDGET_SUFFIX_RE = /\[budget\s*:\s*(\d+)\]$/i;
const TRIGGERS_OPEN_RE = /\(Triggers?(?:\s+on)?\s*:/i;

/**
 * Parse a single ON_DEMAND entry like:
 *   "frontend.adf (Triggers on: React, CSS, UI)"
 *   "frontend.adf (Triggers: React, CSS, UI)" (legacy)
 *   "frontend.adf (Triggers on: React, CSS, UI) [budget: 1200]"
 */
function parseTriggerEntry(entry: string): ManifestModule {
  // Extract optional [budget: N] suffix first
  let remaining = entry.trimEnd();
  let tokenBudget: number | undefined;
  const budgetMatch = remaining.match(BUDGET_SUFFIX_RE);
  if (budgetMatch) {
    tokenBudget = parseInt(budgetMatch[1], 10);
    remaining = remaining.slice(0, budgetMatch.index!).trim();
  }

  // The text before the first "(Triggers on:" is the path; the triggers run to the last ")"
  const open = remaining.endsWith(')') ? remaining.slice(1).match(TRIGGERS_OPEN_RE) : null;
  const inner = open ? remaining.slice(1 + open.index! + open[0].length, -1) : '';
  if (open && inner) {
    const path = remaining.slice(0, 1 + open.index!).trim();
    const triggers = inner
      .split(',')
      .map(t => t.trim())
      .filter(t => t.length > 0);
    const mod: ManifestModule = { path, triggers, loadPolicy: 'ON_DEMAND' };
    if (tokenBudget !== undefined) mod.tokenBudget = tokenBudget;
    return mod;
  }

  // No trigger syntax — just a path (possibly with budget)
  const mod: ManifestModule = { path: remaining.trim(), triggers: [], loadPolicy: 'ON_DEMAND' };
  if (tokenBudget !== undefined) mod.tokenBudget = tokenBudget;
  return mod;
}

/**
 * Format a ManifestModule back into an ON_DEMAND bullet string — the
 * inverse of parseTriggerEntry. Single source of truth for the bullet
 * format so writers (e.g. `adf suggest --emit-ops`) can't drift from what
 * parseTriggerEntry actually accepts.
 */
export function formatTriggerEntry(mod: ManifestModule): string {
  const budgetSuffix = mod.tokenBudget !== undefined ? ` [budget: ${mod.tokenBudget}]` : '';
  if (mod.triggers.length === 0) {
    return `${mod.path}${budgetSuffix}`;
  }
  return `${mod.path} (Triggers on: ${mod.triggers.join(', ')})${budgetSuffix}`;
}

// ============================================================================
// Module Resolution
// ============================================================================

/**
 * Resolve which modules to load given a manifest and task keywords.
 * Always includes defaultLoad modules; adds ON_DEMAND modules whose
 * triggers match any keyword (case-insensitive).
 *
 * `phrases` are triggers that the task names as a whole (`matchTriggerPhrases`): each matches by equality
 * only, without the prefix stem that single words have.
 */
export function resolveModules(manifest: Manifest, taskKeywords: string[], phrases: string[] = []): string[] {
  const resolved = new Set<string>(manifest.defaultLoad);
  const lowerKeywords = taskKeywords.map(k => k.toLowerCase());
  const named = new Set(phrases.map(p => p.toLowerCase()));

  for (const mod of manifest.onDemand) {
    for (const trigger of mod.triggers) {
      if (named.has(trigger.toLowerCase()) || matchesTrigger(trigger, lowerKeywords)) {
        resolved.add(mod.path);
        break;
      }
    }
  }

  return [...resolved];
}

/**
 * Check if a single trigger matches a single keyword via exact or prefix stemming.
 * Prefix match requires minimum 4 chars and >=66% length ratio. Both must already be lowercase.
 */
export function isKeywordMatch(trigger: string, keyword: string): boolean {
  if (keyword === trigger) return true;
  if (trigger.length >= 4 && keyword.startsWith(trigger) && isPrefixStem(trigger, keyword)) return true;
  if (keyword.length >= 4 && trigger.startsWith(keyword) && isPrefixStem(keyword, trigger)) return true;
  return false;
}

/**
 * Match a trigger against task keywords with prefix stemming.
 */
function matchesTrigger(trigger: string, keywords: string[]): boolean {
  const t = trigger.toLowerCase();
  return keywords.some(k => isKeywordMatch(t, k));
}

/** Check if prefix is plausibly a stem of the full word (>=66% length ratio). */
function isPrefixStem(prefix: string, full: string): boolean {
  return prefix.length / full.length >= 0.66;
}

// ============================================================================
// Trigger Reporting
// ============================================================================

/**
 * Build a trigger match report for observability.
 * Shows which triggers matched which keywords and why each module was loaded.
 * A trigger in `phrases` (see `resolveModules`) has itself, lowercased, as the last matched keyword.
 */
export function buildTriggerReport(
  manifest: Manifest,
  resolvedPaths: string[],
  taskKeywords: string[],
  phrases: string[] = [],
): BundleResult['triggerMatches'] {
  const matches: BundleResult['triggerMatches'] = [];
  const lowerKeywords = taskKeywords.map(k => k.toLowerCase());
  const named = new Set(phrases.map(p => p.toLowerCase()));
  const defaultLoadSet = new Set(manifest.defaultLoad);

  for (const mod of manifest.onDemand) {
    for (const trigger of mod.triggers) {
      const t = trigger.toLowerCase();
      const matchedKeywords = lowerKeywords.filter(k => isKeywordMatch(t, k));
      if (named.has(t) && !matchedKeywords.includes(t)) matchedKeywords.push(t);
      const isDefault = defaultLoadSet.has(mod.path);
      matches.push({
        module: mod.path,
        trigger,
        matched: matchedKeywords.length > 0,
        matchedKeywords,
        loadReason: isDefault ? 'default' : 'trigger',
      });
    }
  }
  return matches;
}
