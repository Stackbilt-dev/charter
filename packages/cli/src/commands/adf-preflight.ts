/**
 * Preflight answer for `charter adf context --files` (#447, first slice).
 *
 * Assembles one answer an agent reads before editing: the load-bearing rules
 * of the on-demand modules a file resolves (with source locations), its live
 * ceiling headroom (#443), whether a contract test pins it (#445), the first
 * test to run (#444), a live git fingerprint (#440) and the next actions
 * these imply. A part with no evidence says `unknown` (see adf-preflight-parts.ts).
 *
 * Shared by the CLI and MCP `getProjectContext` so both give the same answer.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf, resolveModules } from '@stackbilt/adf';
import type { Manifest, AdfSection } from '@stackbilt/adf';
import { computeFileCeilings, displayFrom } from './adf-ceilings';
import type { FileCeiling } from './adf-ceilings';
import { aiParentDir, fileRoutingKeywords, relativizeFilePath, resolvePathTokenRoot } from './adf-path-tokens';
import { computePreflightParts, formatPreflightParts, preflightNextActions } from './adf-preflight-parts';
import type { PreflightParts } from './adf-preflight-parts';

export interface BindingRule {
  module: string;
  section: string;
  rule: string;
  file: string;
  line: number;
}

/** A resolved on-demand module that is missing, unreadable or rejected by the ADF parser; its rules are unknown. */
export interface UnreadableModule {
  module: string;
  file: string;
  reason: string;
}

/**
 * Rules and headroom, plus the evidence parts (adf-preflight-parts.ts):
 * `contract` (#445), `tests`/`testsUnknown` (#444), `fresh` (#440).
 */
export interface Preflight extends PreflightParts {
  rules: BindingRule[];
  ceilings: FileCeiling[];
  unreadable: UnreadableModule[];
  /** What to do next, from the evidence above; empty when none applies. */
  nextActions: string[];
  /**
   * Resolved on-demand modules that no file's own path keywords trigger:
   * they came from the task or `--keywords` only (#460). Their rules stay in
   * `rules`, but they never make a file bind.
   */
  taskModules: string[];
}

/** Split a comma-separated --files value. */
export function splitFiles(filesFlag: string): string[] {
  return filesFlag.split(',').map(f => f.trim()).filter(Boolean);
}

/**
 * Labels for the files in the text answer: repo-relative where possible, so
 * `C:\repo\.github\workflows\ci.yml` and `.github/workflows/ci.yml` read the same.
 */
export function fileLabels(
  aiDir: string,
  files: string[],
  cwd: string = process.cwd(),
  root: string = resolvePathTokenRoot(aiDir, cwd),
): string[] {
  const project = aiParentDir(aiDir, cwd);
  return files.map(f => relativizeFilePath(f, root, cwd, project) ?? f);
}

function sectionItems(section: AdfSection): string[] {
  const c = section.content;
  if (c.type === 'list') return c.items;
  if (c.type === 'map') return c.entries.map(e => `${e.key}: ${e.value}`);
  if (c.type === 'text') return c.value ? [c.value] : [];
  // Metric entries are reported through `ceilings`, measured live.
  return [];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches the section header line for `key` the way the ADF parser reads one
 * (SECTION_HEADER_RE): optional emoji, the key, optional
 * `[load-bearing]`/`[advisory]`, then `:`. Other text that merely mentions
 * the key never matches.
 */
export function sectionHeaderRe(key: string): RegExp {
  return new RegExp(
    `^(?:(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic})\\uFE0F*\\s+)?${escapeRegExp(key)}\\s*(?:\\[(?:load-bearing|advisory)\\]\\s*)?:`,
    'u',
  );
}

/**
 * Any section header, as the ADF parser's SECTION_HEADER_RE reads one. A
 * section's body runs until the next such line, so column-0 list items
 * (`- item`, which the parser accepts) stay inside their section.
 */
const ANY_SECTION_HEADER_RE =
  /^(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})️*\s+)?[A-Z][A-Z0-9_]*(?:[ \t]+[A-Z0-9_]+)*\s*(?:\[(?:load-bearing|advisory)\]\s*)?:/u;

/**
 * 1-based line of each item in the `occurrence`-th section headed `key`;
 * an item not found falls back to the header line.
 */
export function locate(lines: string[], key: string, items: string[], occurrence = 0): number[] {
  const headerRe = sectionHeaderRe(key);
  let header = -1;
  for (let i = 0, seen = 0; i < lines.length; i++) {
    if (!headerRe.test(lines[i])) continue;
    if (seen++ === occurrence) { header = i; break; }
  }
  let cursor = header + 1;
  return items.map((item) => {
    for (let i = cursor; i < lines.length; i++) {
      if (ANY_SECTION_HEADER_RE.test(lines[i])) break;
      if (lines[i].includes(item)) {
        cursor = i + 1;
        return i + 1;
      }
    }
    return header + 1;
  });
}

export interface ModuleRules {
  rules: BindingRule[];
  unreadable: UnreadableModule[];
}

/**
 * Load-bearing rules of the resolved ON_DEMAND modules. DEFAULT_LOAD modules
 * apply to every file, so they are not what binds a particular one.
 *
 * A module the parser rejects, or one that is missing or can't be read, goes
 * to `unreadable` with the reason instead of failing the command: `adf
 * context` without `--bundle` did not parse modules before #447, so neither
 * may change its exit code.
 *
 * `root` is the repo root that `file` is shown relative to.
 */
export function readBindingRules(
  aiDir: string,
  manifest: Manifest,
  resolvedModules: string[],
  root: string = resolvePathTokenRoot(aiDir),
): ModuleRules {
  const onDemand = new Set(manifest.onDemand.map(m => m.path));
  const out: ModuleRules = { rules: [], unreadable: [] };
  for (const mod of resolvedModules) {
    if (!onDemand.has(mod) || manifest.defaultLoad.includes(mod)) continue;
    // join, not resolve: a module path from the manifest must not leave the disk (`//host/x.adf`).
    const modPath = path.join(path.resolve(aiDir), mod);
    const file = displayFrom(root, modPath);
    // A module the manifest routes to but that can't be read is reported, not
    // skipped: skipping printed it as "(no load-bearing rules)" (#461).
    const raw = readModuleText(modPath);
    if (typeof raw !== 'string') {
      out.unreadable.push({ module: mod, file, reason: raw.reason });
      continue;
    }
    let sections: AdfSection[];
    try {
      sections = parseAdf(raw).sections;
    } catch (err) {
      out.unreadable.push({ module: mod, file, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const seen = new Map<string, number>();
    for (const section of sections) {
      const occurrence = seen.get(section.key) ?? 0;
      seen.set(section.key, occurrence + 1);
      if (section.weight !== 'load-bearing') continue;
      const items = sectionItems(section);
      const at = locate(lines, section.key, items, occurrence);
      items.forEach((rule, i) => out.rules.push({ module: mod, section: section.key, rule, file, line: at[i] }));
    }
  }
  return out;
}

/**
 * Why a module read failed, without the absolute path Node puts in its error
 * messages (the answer stays the same on every machine).
 */
export function readFailureReason(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not found';
  if (code === 'EACCES' || code === 'EPERM') return `permission denied (${code})`;
  if (code === 'EISDIR') return 'not a file';
  return code ? `read failed (${code})` : 'read failed';
}

/** The module's text, or why it can't be read: `not found`, `not a file`, `permission denied`, or the error code. */
function readModuleText(modPath: string): string | { reason: string } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(modPath);
  } catch (err) {
    return { reason: readFailureReason(err) };
  }
  if (!stat.isFile()) return { reason: 'not a file' };
  try {
    return fs.readFileSync(modPath, 'utf-8');
  } catch (err) {
    return { reason: readFailureReason(err) };
  }
}

/** Rules only (kept for existing callers); see `readBindingRules` for unreadable modules. */
export function collectBindingRules(
  aiDir: string,
  manifest: Manifest,
  resolvedModules: string[],
): BindingRule[] {
  return readBindingRules(aiDir, manifest, resolvedModules).rules;
}

export function buildPreflight(
  aiDir: string,
  manifest: Manifest,
  resolvedModules: string[],
  files: string[],
  cwd: string = process.cwd(),
  root: string = resolvePathTokenRoot(aiDir, cwd),
): Preflight {
  // Locations are repo-relative, not cwd-relative, so the answer is the same
  // from any subdirectory and from `charter serve` (absolute aiDir). Rules,
  // ceilings and labels all resolve files against this one root.
  const { rules, unreadable } = readBindingRules(path.resolve(cwd, aiDir), manifest, resolvedModules, root);
  const ceilings = computeFileCeilings(aiDir, manifest, files, { cwd, root });
  const parts = computePreflightParts(root, files, fileLabels(aiDir, files, cwd, root), cwd, aiParentDir(aiDir, cwd));
  // Modules the files' own path keywords trigger; the rest came from the task.
  const fromFiles = new Set(resolveModules(manifest, fileRoutingKeywords(files, aiDir, cwd, root)));
  const taskModules = onDemandModules(manifest, resolvedModules).filter(m => !fromFiles.has(m));
  return {
    rules,
    ceilings,
    unreadable,
    ...parts,
    nextActions: preflightNextActions(rules, ceilings, unreadable, parts, taskModules),
    taskModules,
  };
}

/** The resolved modules that are ON_DEMAND and not also DEFAULT_LOAD, in order. */
function onDemandModules(manifest: Manifest, resolvedModules: string[]): string[] {
  const onDemand = new Set(manifest.onDemand.map(m => m.path));
  return resolvedModules.filter(m => onDemand.has(m) && !manifest.defaultLoad.includes(m));
}

/**
 * For each resolved on-demand module, the labels of the files whose own path
 * keywords trigger it. A module no single file triggers came from the task
 * or `--keywords` (`Preflight.taskModules`) and maps to an empty list.
 * Text output only.
 */
export function moduleFileAttribution(
  manifest: Manifest,
  resolvedModules: string[],
  files: string[],
  labels: string[],
  aiDir: string,
  cwd: string = process.cwd(),
  root: string = resolvePathTokenRoot(aiDir, cwd),
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const mod of resolvedModules) out.set(mod, []);
  files.forEach((f, i) => {
    for (const mod of resolveModules(manifest, fileRoutingKeywords([f], aiDir, cwd, root))) {
      out.get(mod)?.push(labels[i]);
    }
  });
  return out;
}

/**
 * True when a file's own path keywords resolve an on-demand module, a
 * ceiling tracks one of the files, or a contract test pins one of them. A
 * module only the task or `--keywords` resolves (`taskModules`) does not count.
 */
export function preflightBinds(manifest: Manifest, resolvedModules: string[], p: Preflight): boolean {
  return p.ceilings.length > 0 || p.contract.pinned === true ||
    onDemandModules(manifest, resolvedModules).some(m => !p.taskModules.includes(m));
}

const PAD = '           ';

/** One line per load-bearing rule of `mod`, or one line saying why there is none. */
function moduleLines(mod: string, p: Preflight, suffix: string): string[] {
  const bad = p.unreadable.find(u => u.module === mod);
  if (bad) return [`${mod} (unreadable: ${bad.reason})  (${bad.file})${suffix}`];
  const modRules = p.rules.filter(r => r.module === mod);
  if (modRules.length === 0) return [`${mod} (no load-bearing rules)${suffix}`];
  return modRules.map(r => `${mod} → "${r.rule}"  (${r.file}:${r.line})${suffix}`);
}

/** `label` on the first line, the padding on the rest. */
function labelled(label: string, lines: string[]): string[] {
  return lines.map((l, i) => `${i === 0 ? label : PAD}${l}`);
}

/**
 * Human-readable preflight block. One short line when nothing binds the
 * files and the task loads no module of its own; the task's modules follow
 * under `For task:` when it does.
 */
export function formatPreflight(
  manifest: Manifest,
  resolvedModules: string[],
  p: Preflight,
  files: string[],
  attribution?: Map<string, string[]>,
): string[] {
  const taskLines = p.taskModules.flatMap(mod => moduleLines(mod, p, ''));
  const forTask = labelled('For task:  ', taskLines);
  if (!preflightBinds(manifest, resolvedModules, p)) {
    const list = files.join(', ');
    if (taskLines.length === 0) return [`Nothing binds ${list}: no on-demand module or ceiling applies. Default modules only.`];
    // Nothing binds the files, but the task loads modules of its own (#460).
    const head = files.length > 1
      ? `Nothing binds ${list} themselves (no module their paths trigger, no ceiling, no contract pin). The task loads:`
      : `Nothing binds ${list} itself (no module its path triggers, no ceiling, no contract pin). The task loads:`;
    return [head, ...forTask];
  }
  const out: string[] = [];
  // With several files, name the file(s) each module and ceiling applies to.
  const many = files.length > 1;
  const binds = onDemandModules(manifest, resolvedModules).filter(m => !p.taskModules.includes(m)).flatMap((mod) => {
    const owners = attribution?.get(mod);
    // No suffix when the module applies to every file: the list would be noise.
    const forWhom = !many || !owners || owners.length === 0 || owners.length === files.length ? '' : ` for ${owners.join(', ')}`;
    return moduleLines(mod, p, forWhom);
  });
  if (binds.length === 0) binds.push('no on-demand module (default modules only)');
  out.push(...labelled('Binds:     ', binds), ...forTask);

  const head = p.ceilings.length === 0
    ? [many ? 'no ceiling tracks these files' : 'no ceiling tracks this file']
    : p.ceilings.map(c => `${c.metric} ${c.value}/${c.ceiling} → ${c.headroom} lines left [${c.status}] (${c.module})${many ? ` for ${c.file}` : ''}`);
  out.push(...labelled('Headroom:  ', head));

  out.push(...formatPreflightParts(p, files));
  return out;
}

export interface PreflightAnswer {
  preflight: Preflight;
  binds: boolean;
  /** The human-readable block, one line per entry. */
  lines: string[];
}

/**
 * Everything `--files` (CLI) and `files` (MCP) answer, from one repo root
 * lookup: rules, ceilings, labels and per-file attribution all resolve the
 * files the same way, so the answer is the same from any cwd.
 */
export function preflightAnswer(
  aiDir: string,
  manifest: Manifest,
  resolvedModules: string[],
  files: string[],
  cwd: string = process.cwd(),
  root: string = resolvePathTokenRoot(aiDir, cwd),
): PreflightAnswer {
  const preflight = buildPreflight(aiDir, manifest, resolvedModules, files, cwd, root);
  const labels = fileLabels(aiDir, files, cwd, root);
  const attribution = files.length > 1
    ? moduleFileAttribution(manifest, resolvedModules, files, labels, aiDir, cwd, root)
    : undefined;
  return {
    preflight,
    binds: preflightBinds(manifest, resolvedModules, preflight),
    lines: formatPreflight(manifest, resolvedModules, preflight, labels, attribution),
  };
}
