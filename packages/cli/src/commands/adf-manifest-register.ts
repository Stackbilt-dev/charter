/**
 * Shared manifest.adf module registration (#239).
 *
 * One writer for every command that adds modules to `.ai/manifest.adf` on the
 * user's behalf: `charter adf migrate` registers the modules it routes content
 * into, and `charter bootstrap` registers orphaned modules. The writer is
 * append-only: an entry whose parsed path is already in DEFAULT_LOAD or
 * ON_DEMAND is never moved or merged with new triggers. The one rewrite: on a
 * case-insensitive filesystem, a DEFAULT_LOAD entry for core.adf or state.adf
 * spelled in another case is respelled to the name on disk (#349).
 *
 * ON_DEMAND triggers are inferred from the headings of the items routed to the
 * module (see inferTriggers). `charter adf create` keeps its own upsert writer.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf, parseManifest, formatTriggerEntry } from '@stackbilt/adf';
import type { AdfDocument, MigrationItem } from '@stackbilt/adf';
import { classifyModuleLoad, isRequiredDefaultLoad, normalizeModulePath } from './adf-wiring';
import { NAMED_MODULE_DEFAULT_TRIGGERS } from './adf-named-scaffolds';

// ============================================================================
// Trigger inference constants
// ============================================================================

/** Hard cap on seeded + inferred triggers per ON_DEMAND module. */
export const MAX_TRIGGERS = 6;

/** Tokens shorter than this are dropped unless listed in ALLOWED_SHORT_TOKENS. */
export const MIN_TOKEN_LEN = 3;

/** Score multiplier for RoutingTrace.headingKeyword over plain heading tokens. */
export const HEADING_KEYWORD_WEIGHT = 2;

/** The 2-letter terms in the classifier's heading-route vocabulary. */
export const ALLOWED_SHORT_TOKENS: readonly string[] = ['ui', 'ci', 'cd', 'db', 'kv', 'd1', 'r2'];

/**
 * Words common in CLAUDE.md / AGENTS.md headings that carry no routing signal
 * (#349): document structure, process and directive words, and filler. The
 * router matches a trigger against each word of the task (exactly, or as a
 * long enough prefix stem: see isKeywordMatch in @stackbilt/adf), so these would
 * load the module for almost every request. Domain words (deployment, testing, database, auth,
 * docker, api, ...) are deliberately absent. A word that is also the module's
 * own file stem is still used (see inferTriggers).
 */
export const GENERIC_HEADING_WORDS: readonly string[] = [
  // document structure
  'rules', 'rule', 'guidelines', 'guideline', 'guide', 'notes', 'note', 'overview', 'section',
  'project', 'introduction', 'intro', 'summary', 'details', 'reference', 'info', 'information',
  'misc', 'miscellaneous', 'general', 'other', 'others', 'additional', 'appendix', 'faq', 'tips',
  'usage', 'getting', 'started', 'quick', 'start', 'basics', 'basic', 'things', 'stuff', 'items',
  'list', 'todo', 'context', 'key', 'important', 'common', 'main', 'new',
  // process and repository-shape words
  'workflow', 'workflows', 'process', 'processes', 'steps', 'step', 'phase', 'stage', 'release',
  'releases', 'changes', 'change', 'updates', 'update', 'development', 'dev', 'working', 'work',
  'setup', 'conventions', 'convention', 'practices', 'practice', 'best', 'standards', 'standard',
  'patterns', 'pattern', 'structure', 'organization', 'commands', 'command', 'files', 'file',
  'code', 'apps', 'app', 'components', 'images', 'tasks', 'task',
  // task verbs and generic nouns ("How to Add a New Endpoint", "Known Issues")
  'add', 'fix', 'create', 'remove', 'implement', 'write', 'run', 'running', 'make', 'known',
  'considerations', 'instructions', 'requirements', 'prerequisites', 'examples', 'support',
  'engineering',
  // directive and filler words
  'via', 'using', 'use', 'when', 'how', 'what', 'why', 'where', 'which', 'who', 'all', 'any',
  'each', 'every', 'some', 'more', 'most', 'only', 'also', 'not', 'dont', 'don', 'can', 'should',
  'must', 'will', 'may', 'always', 'never', 'avoid', 'here', 'there', 'then', 'than', 'over',
  'under', 'out', 'before', 'after', 'during', 'without', 'within', 'between', 'per', 'etc',
  'one', 'two', 'three', 'first', 'next', 'last',
];

/**
 * Generic English function words. Shared with `adf suggest`'s near-miss
 * keyword detector so both filter the same list.
 */
export const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'these', 'those',
  'it', 'its', 'as', 'at', 'by', 'from', 'into', 'about', 'my', 'our', 'your',
]);

const ALLOWED_SHORT = new Set(ALLOWED_SHORT_TOKENS);
const GENERIC = new Set(GENERIC_HEADING_WORDS);

// ============================================================================
// Types
// ============================================================================

export type LoadPolicy = 'DEFAULT_LOAD' | 'ON_DEMAND';

/**
 * planned            computed, not written (only appears under --dry-run).
 * added              appended to manifest.adf in this run.
 * already-registered the parsed path was already in DEFAULT_LOAD or ON_DEMAND.
 * skipped            registration impossible; see skipReason.
 */
export type RegistrationStatus = 'planned' | 'added' | 'already-registered' | 'skipped';

export type SkipReason = 'manifest-missing' | 'manifest-unparseable' | 'section-not-list';

export type TriggerInferenceSource = 'named-seed' | 'heading-keyword' | 'heading-token' | 'stem-fallback';

export interface ModuleRegistration {
  /** Module path relative to the .ai directory, normalized. */
  module: string;
  loadPolicy: LoadPolicy;
  /** Triggers written (or that would be written) after "Triggers on:". Empty for DEFAULT_LOAD. */
  triggers: string[];
  /** classifyModuleLoad(module).reason; for ON_DEMAND, the inference summary is appended. */
  reason: string;
  status: RegistrationStatus;
  /** Present iff status is 'skipped'. */
  skipReason?: SkipReason;
  /** Where each trigger came from; same length and order as `triggers`. */
  triggerSources: TriggerInferenceSource[];
  /**
   * 'already-registered' only: the spelling the manifest lists the module
   * under, when it differs from `module` (case-insensitive filesystem, #349).
   */
  registeredAs?: string;
  /**
   * 'already-registered' only: the DEFAULT_LOAD entry `registeredAs` was
   * respelled to `module`, the name on disk ('written'), or would be under
   * dryRun ('planned').
   */
  respelled?: 'written' | 'planned';
}

export interface RegisterManifestModulesResult {
  manifestPath: string;
  /** True iff manifest.adf was rewritten (never under dry-run). */
  written: boolean;
  registrations: ModuleRegistration[];
  /** The manifest with the new entries, written or not; undefined when nothing is added. */
  text?: string;
}

export interface RegisterOptions {
  dryRun?: boolean;
  onWarning?: (message: string) => void;
  /** Compare module paths case-insensitively. Default: isCaseInsensitiveDir(the manifest's directory). */
  caseInsensitive?: boolean;
  /** Read this in place of the file: the manifest as an earlier source of a dry run would leave it. */
  manifestText?: string;
}

type ParsedManifest = ReturnType<typeof parseManifest>;

// ============================================================================
// Trigger inference
// ============================================================================

/**
 * Split text into trigger candidates: lowercase, split on anything but
 * alphanumerics, keeping `.`, `-` and `_` only inside a word (`next.js`,
 * `wasm-pack`, `auth_scoped`). Markdown punctuation and backticks are dropped.
 */
export function tokenizeTriggerText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[._-]{2,}/g, ' ')
    .split(/[^a-z0-9._-]+/)
    .map(t => t.replace(/^[._-]+|[._-]+$/g, ''))
    .filter(t => t.length > 0);
}

/**
 * A heading token worth keeping as a trigger. Stopwords, numbers and version
 * numbers (`2`, `404`, `2024`, `1.2`, `v2.1`, `v20.x`, `v2.0-beta`, `v2.0-beta-2`) and short tokens outside
 * ALLOWED_SHORT_TOKENS never are; generic heading words are, only when they
 * are part of the module's own stem (`release` for release.adf).
 */
function isUsableToken(token: string, stemTokens: ReadonlySet<string>): boolean {
  if (STOPWORDS.has(token) || /^v?[0-9]+(?:[._-](?:[0-9]+|x))*(?:-[a-z]+(?:[._-]?[0-9]+)?)?$/.test(token)) return false;
  if (GENERIC.has(token) && !stemTokens.has(token)) return false;
  return token.length >= MIN_TOKEN_LEN || ALLOWED_SHORT.has(token);
}

/**
 * The key two module paths are compared by when deciding whether they name
 * one file: the normalized path, lowercased when `caseInsensitive` (#349).
 * Only fold where the filesystem does: on Linux `Infra.adf` and `infra.adf`
 * are two files and the loader opens the exact name.
 */
export function moduleKey(modulePath: string, caseInsensitive: boolean): string {
  const normalized = normalizeModulePath(modulePath);
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

/**
 * True when `dir` is on a case-insensitive filesystem (Windows and macOS by
 * default): `name` (an entry of `dir`, in any case) is also found with its
 * case swapped, and both spellings are one file. Where the filesystem reports
 * inode numbers, they are compared; where it reports 0 (some Windows
 * filesystems), both spellings being listed as entries of `dir` means two files.
 * So a manifest actually spelled `MANIFEST.ADF` is detected too.
 */
export function isCaseInsensitiveDir(dir: string, name = 'manifest.adf'): boolean {
  const swapped = [...name].map(c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
  if (swapped === name) return false;
  try {
    const a = fs.statSync(path.join(dir, name), { bigint: true, throwIfNoEntry: false });
    const b = fs.statSync(path.join(dir, swapped), { bigint: true, throwIfNoEntry: false });
    if (!a || !b) return false;
    if (a.ino !== 0n && b.ino !== 0n) return a.dev === b.dev && a.ino === b.ino;
    const entries = fs.readdirSync(dir);
    return !(entries.includes(name) && entries.includes(swapped));
  } catch {
    return false;
  }
}

/**
 * The spelling `module` has on disk under `dir`, when a case-insensitive
 * lookup finds exactly one entry for it; otherwise undefined.
 */
function onDiskSpelling(dir: string, module: string): string | undefined {
  const full = path.join(dir, module);
  const base = path.basename(full).toLowerCase();
  try {
    const hits = fs.readdirSync(path.dirname(full)).filter(f => f.toLowerCase() === base);
    if (hits.length !== 1) return undefined;
    return normalizeModulePath(path.posix.join(path.posix.dirname(normalizeModulePath(module)), hits[0]));
  } catch {
    return undefined;
  }
}

/** The stem fallback trigger: the module's file stem, lowercased and tokenized. */
function stemTrigger(module: string): string {
  const stem = path.posix.basename(module, '.adf');
  return tokenizeTriggerText(stem).join('-') || stem.toLowerCase();
}

/**
 * Infer ON_DEMAND triggers for `module` from the migrated items routed to it.
 *
 * Seeds from NAMED_MODULE_DEFAULT_TRIGGERS take the first slots. Then each
 * item contributes its routing trace's heading keyword (weight
 * HEADING_KEYWORD_WEIGHT, only when the heading route chose this module) and
 * the tokens of its source heading (weight 1). Tokens that already trigger
 * another ON_DEMAND module are dropped. Highest score first, ties by first
 * appearance, capped at MAX_TRIGGERS. Falls back to the module stem.
 */
export function inferTriggers(
  module: string,
  items: readonly MigrationItem[],
  manifest?: Pick<ParsedManifest, 'onDemand'>,
): { triggers: string[]; triggerSources: TriggerInferenceSource[] } {
  const target = normalizeModulePath(module);
  const taken = new Set<string>();
  for (const mod of manifest?.onDemand ?? []) {
    if (normalizeModulePath(mod.path) === target) continue;
    for (const t of mod.triggers) taken.add(t.trim().toLowerCase());
  }

  const triggers: string[] = [];
  const triggerSources: TriggerInferenceSource[] = [];
  const push = (t: string, source: TriggerInferenceSource): void => {
    if (triggers.length < MAX_TRIGGERS && !triggers.includes(t)) {
      triggers.push(t);
      triggerSources.push(source);
    }
  };

  const stem = path.posix.basename(target, '.adf');
  for (const seed of NAMED_MODULE_DEFAULT_TRIGGERS[stem] ?? []) push(seed.trim().toLowerCase(), 'named-seed');
  const stemTokens = new Set(tokenizeTriggerText(stem).flatMap(t => t.split(/[._-]/)));

  const scores = new Map<string, { score: number; source: TriggerInferenceSource; order: number }>();
  for (const item of items) {
    if (normalizeModulePath(item.classification.targetModule) !== target) continue;
    const perItem = new Map<string, TriggerInferenceSource>();
    const trace = item.classification.routingTrace;
    if (trace?.headingKeyword && normalizeModulePath(trace.headingModule) === target) {
      for (const t of tokenizeTriggerText(trace.headingKeyword)) perItem.set(t, 'heading-keyword');
    }
    for (const t of tokenizeTriggerText(item.sourceHeading)) {
      if (!perItem.has(t)) perItem.set(t, 'heading-token');
    }
    for (const [token, source] of perItem) {
      if (!isUsableToken(token, stemTokens) || taken.has(token)) continue;
      const weight = source === 'heading-keyword' ? HEADING_KEYWORD_WEIGHT : 1;
      const entry = scores.get(token);
      if (entry) {
        entry.score += weight;
        if (source === 'heading-keyword') entry.source = source;
      } else {
        scores.set(token, { score: weight, source, order: scores.size });
      }
    }
  }

  const ranked = [...scores.entries()].sort(([, a], [, b]) => b.score - a.score || a.order - b.order);
  for (const [token, { source }] of ranked) push(token, source);

  if (triggers.length === 0) push(stemTrigger(target), 'stem-fallback');
  return { triggers, triggerSources };
}

/** Plan one module's registration (status 'planned'); the writer resolves it. */
export function planModuleRegistration(
  module: string,
  items: readonly MigrationItem[],
  manifest?: Pick<ParsedManifest, 'onDemand'>,
): ModuleRegistration {
  const load = classifyModuleLoad(module);
  if (load.defaultLoad) {
    return { module: load.module, loadPolicy: 'DEFAULT_LOAD', triggers: [], reason: load.reason, status: 'planned', triggerSources: [] };
  }
  const { triggers, triggerSources } = inferTriggers(load.module, items, manifest);
  return {
    module: load.module,
    loadPolicy: 'ON_DEMAND',
    triggers,
    reason: `${load.reason}; ${summarizeSources(triggerSources)}`,
    status: 'planned',
    triggerSources,
  };
}

function summarizeSources(sources: readonly TriggerInferenceSource[]): string {
  if (sources.length === 1 && sources[0] === 'stem-fallback') return 'triggers fall back to the module stem';
  const counts: Array<[TriggerInferenceSource, string]> = [
    ['named-seed', 'named-module seed(s)'],
    ['heading-keyword', 'heading keyword(s)'],
    ['heading-token', 'heading token(s)'],
  ];
  const parts = counts
    .map(([src, label]) => [sources.filter(s => s === src).length, label] as const)
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);
  return `triggers inferred from ${parts.join(', ')}`;
}

// ============================================================================
// Shared writer
// ============================================================================

const SECTION_DECORATION: Record<LoadPolicy, string> = { DEFAULT_LOAD: '\u{1F4E6}', ON_DEMAND: '\u{1F4C2}' };

// Same version grammar as @stackbilt/adf's parser.
const VERSION_RE = /^ADF\s*:\s*(.+)$/i;
const LIST_ITEM_PREFIX_RE = /^(\s*-\s+)\S/;

const cleanLine = (line: string) => line.replace(/\r$/, '').trimEnd();

/**
 * The section key of a header line, or null for any other line. parseAdf itself
 * reads the line, so a text edit finds the sections parseAdf sees: a copy of its
 * pattern missed keys of several words (#520). Only the text before a lone \r
 * counts, since callers split on \n and parseAdf also ends a line there.
 */
function sectionKeyOf(line: string): string | null {
  if (!line.includes(':')) return null;
  return parseAdf(`ADF: 0.1\n${line.split('\r', 1)[0]}`).sections[0]?.key ?? null;
}

/** Line index and key of every section header. */
export function sectionIndex(lines: readonly string[]): Array<{ line: number; key: string }> {
  const start = lines.length > 0 && VERSION_RE.test(cleanLine(lines[0])) ? 1 : 0;
  const index: Array<{ line: number; key: string }> = [];
  for (let line = start; line < lines.length; line++) {
    const key = sectionKeyOf(lines[line]);
    if (key !== null) index.push({ line, key });
  }
  return index;
}

/** Line indexes of every section header, and of the `key` headers among them. */
export function sectionHeaders(lines: readonly string[], key: string): { headers: number[]; own: number[] } {
  const index = sectionIndex(lines);
  return { headers: index.map(s => s.line), own: index.filter(s => s.key === key).map(s => s.line) };
}

/**
 * Insert one bullet into the last `key` section of the manifest text (the one
 * parseManifest reads), after its last list item and with that item's
 * indentation and bullet style. A missing section is appended as a new block
 * at the end of the file, headed by `decoration` (the DEFAULT_LOAD and
 * ON_DEMAND decorations by default). Line endings (CRLF or LF) and the
 * trailing-newline state are kept; no other byte changes.
 */
export function insertManifestBullet(
  text: string,
  key: string,
  bullet: string,
  decoration: string | undefined = SECTION_DECORATION[key as LoadPolicy],
): string {
  const crlf = text.includes('\r\n');
  const eol = crlf ? '\r\n' : '\n';
  const lines = text.split('\n');
  const clean = cleanLine;
  const { headers, own } = sectionHeaders(lines, key);

  if (own.length === 0) {
    const block = `${decoration ? `${decoration} ` : ''}${key}:${eol}  - ${bullet}`;
    if (text.length === 0) return `${block}${eol}`;
    return text.endsWith('\n') ? `${text}${eol}${block}${eol}` : `${text}${eol}${eol}${block}`;
  }

  const header = own[own.length - 1];
  const next = headers.find(i => i > header) ?? lines.length;
  let after = header;
  let prefix = '  - ';
  for (let i = header + 1; i < next; i++) {
    const match = clean(lines[i]).match(LIST_ITEM_PREFIX_RE);
    if (match) {
      after = i;
      prefix = match[1];
    }
  }
  if (after === lines.length - 1) {
    // Inserting after the final line of a file with no trailing newline.
    lines[after] += crlf ? '\r' : '';
    lines.splice(after + 1, 0, prefix + bullet);
  } else {
    lines.splice(after + 1, 0, prefix + bullet + (crlf ? '\r' : ''));
  }
  return lines.join('\n');
}

/**
 * Replace the text of list item `itemIndex` (0-based, as parseAdf counts the
 * items) in the last `key` section, keeping that line's indentation, bullet
 * and line ending. Returns null when the section or item is not found. No
 * other byte changes.
 */
export function replaceManifestBullet(text: string, key: string, itemIndex: number, bullet: string): string | null {
  const lines = text.split('\n');
  const { headers, own } = sectionHeaders(lines, key);
  if (own.length === 0) return null;
  const header = own[own.length - 1];
  const next = headers.find(i => i > header) ?? lines.length;
  let seen = 0;
  for (let i = header + 1; i < next; i++) {
    const match = cleanLine(lines[i]).match(LIST_ITEM_PREFIX_RE);
    if (!match) continue;
    if (seen++ === itemIndex) {
      lines[i] = match[1] + bullet + (lines[i].endsWith('\r') ? '\r' : '');
      return lines.join('\n');
    }
  }
  return null;
}

/**
 * Remove the line of list item `itemIndex` (0-based, as parseAdf counts the
 * items) from the last `key` section. Returns null when the section or item is
 * not found. Line endings and every other line are kept; when the removed line
 * was the file's last, the trailing-newline state is kept too. Callers re-parse
 * the result and compare it with the expected document (the same guard as
 * insertManifestBullet and replaceManifestBullet).
 */
export function removeManifestBullet(text: string, key: string, itemIndex: number): string | null {
  const lines = text.split('\n');
  const { headers, own } = sectionHeaders(lines, key);
  if (own.length === 0) return null;
  const header = own[own.length - 1];
  const next = headers.find(i => i > header) ?? lines.length;
  let seen = 0;
  for (let i = header + 1; i < next; i++) {
    if (!LIST_ITEM_PREFIX_RE.test(cleanLine(lines[i]))) continue;
    if (seen++ !== itemIndex) continue;
    lines.splice(i, 1);
    // The removed line had no newline of its own: the one before it now ends the file.
    if (i === lines.length && i > 0) lines[i - 1] = lines[i - 1].replace(/\r$/, '');
    return lines.join('\n');
  }
  return null;
}

function skipAll(manifestPath: string, entries: ModuleRegistration[], skipReason: SkipReason): RegisterManifestModulesResult {
  return { manifestPath, written: false, registrations: entries.map(e => ({ ...e, status: 'skipped', skipReason })) };
}

export function lastSectionIndex(doc: AdfDocument, key: string): number {
  for (let i = doc.sections.length - 1; i >= 0; i--) {
    if (doc.sections[i].key === key) return i;
  }
  return -1;
}

/** An existing entry, reported as the manifest has it: real section, triggers as spelled. */
function alreadyRegistered(entry: ModuleRegistration, policy: LoadPolicy, triggers: readonly string[], spelled: string): ModuleRegistration {
  const as = spelled !== entry.module ? ` as ${spelled}` : '';
  return {
    module: entry.module,
    loadPolicy: policy,
    triggers: [...triggers],
    reason: `already registered${as} under ${policy}; existing entry kept, triggers not inferred`,
    status: 'already-registered',
    triggerSources: [],
    ...(spelled !== entry.module ? { registeredAs: spelled } : {}),
  };
}

/** Index, as parseAdf counts list items, of the item whose path is `modulePath`; -1 if none. */
function listItemIndex(section: AdfDocument['sections'][number] | undefined, modulePath: string): number {
  if (section?.content.type !== 'list') return -1;
  return section.content.items.findIndex(item => normalizeModulePath(item) === modulePath);
}

/**
 * Register planned modules in manifest.adf. Append-only and idempotent: an
 * entry already present (matched by normalized parsed path, in either section)
 * is left untouched and reported 'already-registered' with its real placement.
 *
 * The manifest is parsed only to decide; new bullets are inserted as text, so
 * every other byte (comments, ordering, line endings) survives. Before writing,
 * the edited text is re-parsed and must equal the old document plus exactly
 * the new entries (and any respelled required entry); otherwise nothing is
 * written. Under dryRun nothing is written and would-be additions stay 'planned'.
 *
 * On a case-insensitive filesystem, a required DEFAULT_LOAD module (core.adf,
 * state.adf) listed under another spelling (`Core.adf`) is one file, so it is
 * not added again: its DEFAULT_LOAD bullet is respelled in place to the name
 * on disk (status 'already-registered', `respelled`), because doctor
 * checks the exact name. When that edit fails the guard, the entry is kept and
 * a warning says to rename it. Listed under ON_DEMAND, it is reported and left.
 */
export function registerManifestModules(
  manifestPath: string,
  planned: readonly ModuleRegistration[],
  options: RegisterOptions = {},
): RegisterManifestModulesResult {
  const warn = options.onWarning ?? (() => undefined);
  // One registration per module: a repeated module keeps its first entry.
  const fold = options.caseInsensitive ?? isCaseInsensitiveDir(path.dirname(manifestPath));
  const keyOf = (p: string): string => moduleKey(p, fold);
  const entries = planned.filter((e, i) => planned.findIndex(o => keyOf(o.module) === keyOf(e.module)) === i);

  if (!fs.existsSync(manifestPath)) {
    if (entries.length > 0) {
      const verb = options.dryRun ? 'would be' : 'were';
      warn(`${manifestPath} not found; ${entries.length} module(s) ${verb} written but not registered. Run: charter adf init`);
    }
    return skipAll(manifestPath, entries, 'manifest-missing');
  }

  let text: string;
  let doc: AdfDocument;
  let manifest: ParsedManifest;
  try {
    text = options.manifestText ?? fs.readFileSync(manifestPath, 'utf-8');
    doc = parseAdf(text);
    manifest = parseManifest(doc);
  } catch {
    if (entries.length > 0) {
      warn(`${manifestPath} could not be parsed; ${entries.length} module(s) were not registered. Fix the manifest or run: charter doctor`);
    }
    return skipAll(manifestPath, entries, 'manifest-unparseable');
  }

  // DEFAULT_LOAD wins when a module is listed in both sections.
  // Keyed by moduleKey: on a case-insensitive filesystem `Infra.adf` finds an
  // existing `infra.adf` entry. `exact` holds the spellings as listed: a
  // required module found only under another spelling is respelled (below).
  const existing = new Map<string, { policy: LoadPolicy; triggers: readonly string[]; path: string }>();
  for (const mod of manifest.onDemand) existing.set(keyOf(mod.path), { policy: 'ON_DEMAND', triggers: mod.triggers, path: normalizeModulePath(mod.path) });
  for (const mod of manifest.defaultLoad) existing.set(keyOf(mod), { policy: 'DEFAULT_LOAD', triggers: [], path: normalizeModulePath(mod) });
  const exact = new Set([...manifest.onDemand.map(m => m.path), ...manifest.defaultLoad].map(normalizeModulePath));

  const expected: AdfDocument = JSON.parse(JSON.stringify(doc));
  const registrations: ModuleRegistration[] = [];
  const pending: number[] = [];
  let next = text;

  const respelled: number[] = [];
  const sameFileWarning = (spelled: string, module: string): string =>
    `${spelled} and ${module} are the same file here; ${module} was not added again. Rename ${spelled} to ${module} under DEFAULT_LOAD in ${manifestPath}`;

  for (const entry of entries) {
    const found = existing.get(keyOf(entry.module));
    const required = isRequiredDefaultLoad(entry.module);
    // An entry found under another spelling (case-insensitive filesystem only)
    // is the same file. Doctor checks a required module by its exact name, so a
    // required module's DEFAULT_LOAD bullet is respelled below rather than
    // given a second bullet, which `adf bundle` would load twice.
    if (found && (exact.has(entry.module) || !required || found.policy === 'ON_DEMAND')) {
      if (required && found.policy === 'ON_DEMAND') {
        const as = found.path !== entry.module ? ` as ${entry.module}` : '';
        warn(`${found.path} is listed under ON_DEMAND in ${manifestPath}; not moved. Move ${found.path} from ON_DEMAND to DEFAULT_LOAD${as} in .ai/manifest.adf`);
      }
      registrations.push(alreadyRegistered(entry, found.policy, found.triggers, found.path));
      continue;
    }
    if (found) {
      // Respell to the name on disk (the planned name when no file is found).
      const target = onDiskSpelling(path.dirname(manifestPath), entry.module) ?? entry.module;
      if (target === found.path) {
        registrations.push(alreadyRegistered(entry, 'DEFAULT_LOAD', [], found.path));
        continue;
      }
      const reg = alreadyRegistered({ ...entry, module: target }, 'DEFAULT_LOAD', [], found.path);
      // Same guard as the appends: the re-parsed edit must differ from the
      // document only in that one item.
      const idx = lastSectionIndex(expected, 'DEFAULT_LOAD');
      const itemIndex = idx === -1 ? -1 : listItemIndex(expected.sections[idx], found.path);
      const candidate = itemIndex === -1 ? null : replaceManifestBullet(next, 'DEFAULT_LOAD', itemIndex, target);
      const candidateExpected: AdfDocument = JSON.parse(JSON.stringify(expected));
      const content = idx === -1 ? undefined : candidateExpected.sections[idx].content;
      if (content?.type === 'list' && itemIndex !== -1) content.items[itemIndex] = target;
      let ok = false;
      try {
        ok = candidate !== null && JSON.stringify(parseAdf(candidate)) === JSON.stringify(candidateExpected);
      } catch {
        ok = false;
      }
      if (!ok || candidate === null) {
        warn(sameFileWarning(found.path, target));
        registrations.push(reg);
        continue;
      }
      next = candidate;
      expected.sections[idx] = candidateExpected.sections[idx];
      existing.set(keyOf(target), { policy: 'DEFAULT_LOAD', triggers: [], path: target });
      exact.delete(found.path);
      exact.add(target);
      respelled.push(registrations.length);
      registrations.push({
        ...reg,
        respelled: options.dryRun ? 'planned' : 'written',
        reason: `already registered as ${found.path} under DEFAULT_LOAD, the same file here; entry ${options.dryRun ? 'would be ' : ''}respelled to ${target}`,
      });
      continue;
    }

    const key = entry.loadPolicy;
    const idx = lastSectionIndex(expected, key);
    const section = idx === -1 ? undefined : expected.sections[idx];
    // A header with no items parses as empty text; it is an empty list.
    const emptyText = section?.content.type === 'text' && section.content.value === '';
    if (section && section.content.type !== 'list' && !emptyText) {
      warn(`${key} in ${manifestPath} is not a list; ${entry.module} was not registered`);
      registrations.push({ ...entry, status: 'skipped', skipReason: 'section-not-list' });
      continue;
    }

    const bullet = key === 'DEFAULT_LOAD'
      ? entry.module
      : formatTriggerEntry({ path: entry.module, triggers: entry.triggers, loadPolicy: 'ON_DEMAND' });
    next = insertManifestBullet(next, key, bullet);
    if (!section) {
      expected.sections.push({ key, decoration: SECTION_DECORATION[key], content: { type: 'list', items: [bullet] } });
    } else if (section.content.type === 'list') {
      section.content.items.push(bullet);
    } else {
      section.content = { type: 'list', items: [bullet] };
    }
    existing.set(keyOf(entry.module), { policy: key, triggers: entry.triggers, path: entry.module });
    exact.add(entry.module);
    pending.push(registrations.length);
    registrations.push({ ...entry, status: options.dryRun ? 'planned' : 'added' });
  }

  if (pending.length === 0 && respelled.length === 0) return { manifestPath, written: false, registrations };

  // Guard: the edit must change nothing but the new entries.
  let safe = false;
  try {
    safe = JSON.stringify(parseAdf(next)) === JSON.stringify(expected);
  } catch {
    safe = false;
  }
  if (!safe) {
    if (pending.length > 0) {
      warn(`${manifestPath} could not be updated without changing its other entries; ${pending.length} module(s) were not registered. Fix the manifest or run: charter doctor`);
    }
    for (const i of pending) registrations[i] = { ...registrations[i], status: 'skipped', skipReason: 'manifest-unparseable' };
    for (const i of respelled) {
      const { respelled: _dropped, ...reg } = registrations[i];
      const spelled = reg.registeredAs ?? reg.module;
      warn(sameFileWarning(spelled, reg.module));
      registrations[i] = { ...reg, reason: `already registered as ${spelled} under DEFAULT_LOAD, the same file here; existing entry kept` };
    }
    return { manifestPath, written: false, registrations };
  }

  const written = !options.dryRun;
  if (written) fs.writeFileSync(manifestPath, next);
  return { manifestPath, written, registrations, text: next };
}

/**
 * Plan and register `modules`. `items` are the migrated items that routed to
 * them (empty for bootstrap orphans, which then get the stem fallback).
 */
export function registerModules(
  manifestPath: string,
  modules: readonly string[],
  items: readonly MigrationItem[],
  options: RegisterOptions = {},
): RegisterManifestModulesResult {
  let manifest: ParsedManifest | undefined;
  try {
    if (fs.existsSync(manifestPath)) manifest = parseManifest(parseAdf(options.manifestText ?? fs.readFileSync(manifestPath, 'utf-8')));
  } catch {
    // The writer reports an unparseable manifest as skipped.
  }
  // Where two spellings name one file, plan it once from the items of both.
  const fold = options.caseInsensitive ?? isCaseInsensitiveDir(path.dirname(manifestPath));
  const keyOf = (p: string): string => moduleKey(p, fold);
  const unique = modules.filter((m, i) => modules.findIndex(o => keyOf(o) === keyOf(m)) === i);
  const planned = unique.map(m => planModuleRegistration(
    m,
    items
      .filter(i => keyOf(i.classification.targetModule) === keyOf(m))
      .map(i => (i.classification.targetModule === m ? i : { ...i, classification: { ...i.classification, targetModule: m } })),
    manifest,
  ));
  return registerManifestModules(manifestPath, planned, { ...options, caseInsensitive: fold });
}

// ============================================================================
// Migrate output
// ============================================================================

export interface RegisterAction {
  type: 'REGISTER';
  target: string;
  detail: string;
  module: string;
  loadPolicy: LoadPolicy;
  status: RegistrationStatus;
}

/** `infra.adf → ON_DEMAND: deploy, ci [planned]` */
export function formatRegisterDetail(reg: ModuleRegistration): string {
  const as = reg.registeredAs ? ` as ${reg.registeredAs}` : '';
  const respelled = reg.respelled === 'written' ? `; respelled to ${reg.module}`
    : reg.respelled === 'planned' ? `; would be respelled to ${reg.module}`
    : '';
  const suffix = reg.status === 'planned' ? ' [planned]'
    : reg.status === 'already-registered' ? ` [already registered${as}${respelled}]`
    : reg.status === 'skipped' ? ` [skipped: ${reg.skipReason}]`
    : '';
  return reg.loadPolicy === 'ON_DEMAND'
    ? `${reg.module} → ON_DEMAND: ${reg.triggers.join(', ')}${suffix}`
    : `${reg.module} → DEFAULT_LOAD${suffix}`;
}

export function toRegisterAction(reg: ModuleRegistration, manifestPath: string): RegisterAction {
  return {
    type: 'REGISTER',
    target: manifestPath,
    detail: formatRegisterDetail(reg),
    module: reg.module,
    loadPolicy: reg.loadPolicy,
    status: reg.status,
  };
}

/**
 * Dry-run only: report each planned module once across sources. A later
 * source's planned registration of an already-planned module becomes
 * 'already-registered', and says which entry that is: it is not in the file yet.
 */
export function dedupePlannedRegistrations(
  result: { registrations: ModuleRegistration[]; actions: Array<{ type: string }> },
  plannedSoFar: Set<string>,
): void {
  for (const reg of result.registrations) {
    if (!plannedSoFar.has(reg.module)) {
      if (reg.status === 'planned') plannedSoFar.add(reg.module);
      continue;
    }
    if (reg.status === 'skipped') continue;
    reg.status = 'already-registered';
    reg.reason = 'planned by an earlier source in this run; reported once';
    const action = result.actions.find((a): a is RegisterAction => a.type === 'REGISTER' && (a as RegisterAction).module === reg.module);
    if (action) {
      action.status = reg.status;
      action.detail = formatRegisterDetail(reg);
    }
  }
}
