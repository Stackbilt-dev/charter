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

import * as path from 'node:path';
import { parseAdf, resolveModules } from '@stackbilt/adf';
import type { Manifest, AdfSection } from '@stackbilt/adf';
import { computeFileCeilings, displayFrom } from './adf-ceilings';
import type { FileCeiling } from './adf-ceilings';
import { sectionIndex } from './adf-manifest-register';
import { locate, readModuleText, sectionItems } from './adf-rule-source';
import { aiParentDir, canonicalRepoFile, fileRoutingKeywords, relativizeFilePath, resolvePathTokenRoot } from './adf-path-tokens';
import { readPathRulesWithin, rulesIn } from './adf-path-rules';
import type { PathRule } from './adf-path-rules';
import { alsoChangesBlock, computePreflightParts, formatPreflightParts, knownRunFirstLines, preflightNextActions } from './adf-preflight-parts';
import type { PreflightParts } from './adf-preflight-parts';
import { listRepoFiles } from './contract-pins';

export { locate, readFailureReason } from './adf-rule-source';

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
  /**
   * Rules, in any module the manifest lists (default ones included), whose
   * text names one of the files by its path, a folder above it or a glob
   * (adf-path-rules.ts). Any of them makes the file bind.
   */
  pathRules: PathRule[];
  /**
   * Set only when Charter stopped matching globs at its work limit: the
   * globs in rules that match one of the files but were not checked to the
   * end. Whether they bind is unknown, so the text answer does not say
   * "Nothing binds".
   */
  pathRulesUnchecked?: string[];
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
  // A path outside the repo is shown as given, with `/` on Windows like every other path in the answer.
  const asGiven = (f: string): string => process.platform === 'win32' ? f.replace(/\\/g, '/') : f;
  return files.map(f => relativizeFilePath(f, root, cwd, project) ?? asGiven(f));
}

export interface ModuleRules {
  rules: BindingRule[];
  unreadable: UnreadableModule[];
}

/**
 * Load-bearing rules of the resolved ON_DEMAND modules. DEFAULT_LOAD modules
 * apply to every file, so they are not what binds a particular one. A rule
 * on a section's header line comes before the section's items.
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
    const index = sectionIndex(lines);
    const seen = new Map<string, number>();
    for (const section of sections) {
      const occurrence = seen.get(section.key) ?? 0;
      seen.set(section.key, occurrence + 1);
      if (section.weight !== 'load-bearing') continue;
      // The text on the header line, above a list, is a rule too (`CONSTRAINTS [load-bearing]: Keep exit codes`).
      if (section.inline) {
        const header = index.filter(s => s.key === section.key)[occurrence]?.line;
        out.rules.push({ module: mod, section: section.key, rule: section.inline, file, line: header === undefined ? 0 : header + 1 });
      }
      const items = sectionItems(section);
      const at = locate(lines, section.key, items, occurrence, index);
      items.forEach((rule, i) => out.rules.push({ module: mod, section: section.key, rule, file, line: at[i] }));
    }
  }
  return out;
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
  const labels = fileLabels(aiDir, files, cwd, root);
  const project = aiParentDir(aiDir, cwd);
  // One `git ls-files` for the contract tests and for the rules that name a file.
  const repoFiles = listRepoFiles(root);
  const parts = computePreflightParts(root, files, labels, cwd, project, repoFiles);
  const named = readPathRulesWithin(path.resolve(cwd, aiDir), manifest, files.flatMap((f, i) => {
    const asked = relativizeFilePath(f, root, cwd, project);
    // Where the disk ignores case, `src/A.ts` opens `src/a.ts`: the rules are read for the name on disk
    // too, which is how the contract, the tests and the ceilings find the file. Only the case may differ.
    // The name as asked stays: after a case-only rename it is the one git and the rules still have.
    const real = canonicalRepoFile(f, root, cwd, project);
    const onDisk = real === null ? null : path.relative(root, real).split(path.sep).join('/');
    const spellings = asked !== null && onDisk !== null && onDisk !== asked && onDisk.toLowerCase() === asked.toLowerCase() ? [asked, onDisk] : [asked];
    return spellings.map((rel) => {
      const fromProject = rel === null ? '' : path.relative(project, path.join(root, rel)).split(path.sep).join('/');
      const projectRel = fromProject === '' || fromProject === rel || fromProject.startsWith('..') || path.isAbsolute(fromProject) ? null : fromProject;
      return { rel, projectRel, label: labels[i] };
    });
  }), root, repoFiles);
  const pathRules = named.rules;
  // Modules the files' own path keywords trigger; the rest came from the task.
  const fromFiles = new Set(resolveModules(manifest, fileRoutingKeywords(files, aiDir, cwd, root)));
  const taskModules = onDemandModules(manifest, resolvedModules).filter(m => !fromFiles.has(m));
  return {
    rules,
    ceilings,
    unreadable,
    ...parts,
    nextActions: [
      ...preflightNextActions(rules, ceilings, unreadable, parts, taskModules, pathRules),
      ...(named.unchecked.length > 0 ? [uncheckedNote(named.unchecked)] : []),
    ],
    taskModules,
    pathRules,
    ...(named.unchecked.length > 0 ? { pathRulesUnchecked: named.unchecked } : {}),
  };
}

/** What the text answer says about the globs the work limit left unchecked. */
function uncheckedWhy(unchecked: string[]): string {
  const n = unchecked.length;
  return `${n} glob${n === 1 ? '' : 's'} in .ai/ rules match${n === 1 ? 'es' : ''} but ${n === 1 ? 'was' : 'were'} not checked to the end (first: ${unchecked[0]}), because Charter reached its limit for glob matching`;
}

/** Said when the glob work limit left globs that match the files unchecked. */
function uncheckedNote(unchecked: string[]): string {
  const more = unchecked.length > 1 ? ` and ${unchecked.length - 1} more` : '';
  return `Read the rules in .ai/ that hold the glob ${unchecked[0]}${more}: it matches the file, but Charter reached its limit for glob matching before it could tell whether the glob is narrow enough to bind`;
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
 * True when a file's own path keywords resolve an on-demand module, a rule
 * names one of the files by its path, a ceiling tracks one of them, or a
 * contract test pins one of them. A
 * module only the task or `--keywords` resolves (`taskModules`) does not count.
 */
export function preflightBinds(manifest: Manifest, resolvedModules: string[], p: Preflight): boolean {
  return p.ceilings.length > 0 || p.contract.pinned === true || p.pathRules.length > 0 ||
    onDemandModules(manifest, resolvedModules).some(m => !p.taskModules.includes(m));
}

const PAD = '           ';

/**
 * One line per load-bearing rule of `mod`, or one line saying why there is
 * none. A rule in `shown` (`shownKey`) is already printed, word for word, as
 * a rule that names the file, and is left out. Only the same text in the same
 * section counts. A section the parser keeps as one block of text (a wrapped
 * item, `path: note` rows) is one entry here and, when `rulesIn` can take it
 * apart, several rules: the ones already printed are left out and each of
 * the others gets its own line, so that none goes missing. A block with none
 * printed, and one that cannot be taken apart, stays as it is.
 */
function moduleLines(mod: string, p: Preflight, suffix: string, shown: ReadonlySet<string> = new Set()): string[] {
  const bad = p.unreadable.find(u => u.module === mod);
  if (bad) return [`${mod} (unreadable: ${bad.reason})  (${bad.file})${suffix}`];
  const modRules = p.rules.filter(r => r.module === mod);
  if (modRules.length === 0) return [`${mod} (no load-bearing rules)${suffix}`];
  return modRules.flatMap((r) => {
    const each = rulesIn(r.rule).map(item => item.text);
    const left = each.filter(rule => !shown.has(shownKey({ ...r, rule })));
    return (left.length === each.length ? [r.rule] : left).map(rule => `${mod} → "${rule}"  (${r.file}:${r.line})${suffix}`);
  });
}

/** The section a rule is in and what it says, with runs of white space as one space. */
function shownKey(r: { file: string; section: string; rule: string }): string {
  return `${r.file}:${r.section}:${r.rule.trim().replace(/\s+/g, ' ')}`;
}

/**
 * One line per rule that names a file: the rule, where it is, and the path
 * in it that matched. A rule outside a load-bearing section says so: it may
 * describe the file more than it constrains it.
 */
function pathRuleLines(p: Preflight, fileCount: number): string[] {
  return p.pathRules.map((r) => {
    const forWhom = fileCount > 1 && r.for.length < fileCount ? ` for ${r.for.join(', ')}` : '';
    const weight = r.weight === 'load-bearing' ? '' : `, ${r.weight ?? 'no weight'}`;
    return `${r.module} → "${r.rule}"  (${r.file}:${r.line}, names ${r.names}${weight})${forWhom}`;
  });
}

/** `label` on the first line, the padding on the rest. */
function labelled(label: string, lines: string[]): string[] {
  return lines.map((l, i) => `${i === 0 ? label : PAD}${l}`);
}

/**
 * Human-readable preflight block. One short line when nothing binds the
 * files and the task loads no module of its own; the task's modules follow
 * under `For task:` when it does. "Nothing binds" is about rules, ceilings
 * and contract pins only: a first test that direct evidence names is still
 * printed after it, as `Run first:`.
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
    const runFirst = [...labelled('Run first: ', knownRunFirstLines(p)), ...alsoChangesBlock(p)];
    // Not "Nothing binds": a glob that matches the file was left unchecked, so that is not known.
    if (p.pathRulesUnchecked?.length) {
      return [
        `Unknown whether a rule binds ${list}: ${uncheckedWhy(p.pathRulesUnchecked)}. No other rule, on-demand module or ceiling applies.`,
        ...forTask, ...runFirst,
      ];
    }
    if (taskLines.length === 0) return [`Nothing binds ${list}: no on-demand module or ceiling applies. Default modules only.`, ...runFirst];
    // Nothing binds the files, but the task loads modules of its own (#460).
    const head = files.length > 1
      ? `Nothing binds ${list} themselves (no module their paths trigger, no ceiling, no contract pin). The task loads:`
      : `Nothing binds ${list} itself (no module its path triggers, no ceiling, no contract pin). The task loads:`;
    return [head, ...forTask, ...runFirst];
  }
  const out: string[] = [];
  // With several files, name the file(s) each module and ceiling applies to.
  const many = files.length > 1;
  // Rules that name the file come first: they are about this file, not its kind.
  const named = pathRuleLines(p, files.length);
  const binds = named.concat(onDemandModules(manifest, resolvedModules).filter(m => !p.taskModules.includes(m)).flatMap((mod) => {
    const owners = attribution?.get(mod);
    // No suffix when the module applies to every file: the list would be noise.
    const forWhom = !many || !owners || owners.length === 0 || owners.length === files.length ? '' : ` for ${owners.join(', ')}`;
    // The module's copy of a rule is left out only when the rule that names a file is printed for every file the module is for.
    const forFiles = owners && owners.length > 0 ? owners : files;
    const shown = new Set(p.pathRules.filter(r => forFiles.every(f => r.for.includes(f))).map(shownKey));
    return moduleLines(mod, p, forWhom, shown);
  }));
  if (binds.length === 0) binds.push('no on-demand module (default modules only)');
  // Other rules bind, and more may: the globs left unchecked are said here too, not only in the JSON.
  if (p.pathRulesUnchecked?.length) binds.push(`unknown whether more rules bind: ${uncheckedWhy(p.pathRulesUnchecked)}`);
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
