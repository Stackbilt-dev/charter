/** What adf migrate writes to a section under each --merge-strategy. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { DuplicateIndex, exactDuplicateKey, parseAdf, parseManifest } from '@stackbilt/adf';
import type { AdfSection, MigrationItem } from '@stackbilt/adf';
import { CLIError } from '../index';
import { isCaseInsensitiveDir, moduleKey } from './adf-manifest-register';
import { backupFile, dirLabel, tryEnsureBackupGitignore } from './adf-scaffold-merge';
import { normalizeModulePath } from './adf-wiring';
import { itemsForAdf } from './code-block-text';
import type { PendingPointer } from './migrate-pointers';

export type MergeStrategy = 'append' | 'dedupe' | 'replace';

/** What one run has written so far, across every source. */
export interface MergeRun {
  /** dedupe: one copy a run of the same text, from any section or module (#448). */
  seen: DuplicateIndex;
  /**
   * replace: what this run has written to each section, by sectionPlace. A later
   * source adds to such a section. The same text can go to two sections: the old
   * text of both is gone, so one copy would take it out of the other (#538).
   */
  placed: Map<string, DuplicateIndex>;
  /** replace: the modules backed up, by moduleKey. */
  backedUp: Set<string>;
  /** The vendor files to turn into pointers when every source is merged. */
  pointers: PendingPointer[];
  /** Dry run: manifest.adf as the sources so far would leave it; a later one is routed by it. */
  manifestText?: string;
  /** Dry run: the modules as the sources so far would leave them, by fileKey. Read with readModule. */
  planned: Map<string, string>;
  /** No warnings: the check before a real run, which gives them itself. */
  quiet?: boolean;
}

export function newMergeRun(): MergeRun {
  return { seen: new DuplicateIndex(), placed: new Map(), backedUp: new Set(), pointers: [], planned: new Map() };
}

export function copyMergeRun(run: MergeRun): MergeRun {
  return {
    seen: run.seen.copy(),
    placed: new Map([...run.placed].map(([place, index]) => [place, index.copy()])),
    backedUp: new Set(run.backedUp),
    pointers: [...run.pointers],
    manifestText: run.manifestText,
    planned: new Map(run.planned),
  };
}

/** A module's file: two paths to one file are one, in any case where the filesystem ignores it. */
function fileKey(aiDir: string, module: string): string {
  const full = path.resolve(aiDir, normalizeModulePath(module));
  let file = full;
  try {
    // The folder, when the file is not there yet: writing it must not change its key
    file = fs.existsSync(full) ? fs.realpathSync.native(full) : path.join(fs.realpathSync.native(path.dirname(full)), path.basename(full));
  } catch {
    // Not there: the path as it is
  }
  return moduleKey(file, isCaseInsensitiveDir(aiDir));
}

/** A module as this run has left it so far, in a dry run too; undefined when it is not there. */
export function readModule(aiDir: string, module: string, run: MergeRun): string | undefined {
  const file = path.join(aiDir, module);
  return run.planned.get(fileKey(aiDir, module)) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : undefined);
}

/** Write a module; a dry run keeps it in memory, for the sources after this one. */
export function writeModule(aiDir: string, module: string, text: string, run: MergeRun, dryRun: boolean): void {
  if (dryRun) run.planned.set(fileKey(aiDir, module), text);
  else fs.writeFileSync(path.join(aiDir, module), text);
}

/** The sections of a module, for counting: none when it is not there or does not parse. */
export function moduleSections(aiDir: string, module: string, run: MergeRun): AdfSection[] {
  try {
    return parseAdf(readModule(aiDir, module, run) ?? '').sections;
  } catch {
    return [];
  }
}

/**
 * What a section holds, as list items, so that text can go after it. A KEY: value
 * row is an item; text added as a row would be split at its first colon (#541).
 * Metric rows are only checked against their ceilings as rows, so they stay.
 */
export function sectionAsItems(module: string, { key, content }: AdfSection): string[] {
  if (content.type === 'list') return content.items;
  if (content.type === 'map') return content.entries.map(e => `${e.key}: ${e.value}`.trimEnd());
  if (content.type === 'text') return content.value.trim() ? [content.value.trim()] : [];
  throw new CLIError(`Text cannot be added to ${key} in ${module}: it holds metric rows (key: value / ceiling [unit]), and their ceilings would no longer be checked. Move those rows to a METRICS section and run this again. Nothing was changed.`);
}

export interface SectionMerge {
  items: MigrationItem[];
  /** The items as .adf list items. */
  texts: string[];
  /** The section these take the place of, every copy of it; undefined when they are added. */
  replaces?: AdfSection[];
}

/** What the strategy writes to one section. The plan and the merge both ask this, so that they agree. */
export function mergeSection(
  aiDir: string,
  module: string,
  existing: AdfSection[],
  sectionKey: string,
  items: MigrationItem[],
  strategy: MergeStrategy,
  run: MergeRun,
): SectionMerge {
  const result = (fresh: MigrationItem[]): SectionMerge => ({ items: fresh, texts: fresh.flatMap(itemsForAdf) });
  if (strategy === 'append') return result(items);
  if (strategy === 'dedupe') return result(run.seen.takeNew(items));
  const place = `${fileKey(aiDir, module)}#${sectionKey}`;
  const before = run.placed.get(place);
  const index = before ?? new DuplicateIndex();
  run.placed.set(place, index);
  return { ...result(index.takeNew(items)), replaces: before || existing.length === 0 ? undefined : existing };
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The line that closes the fence which lines[at] opens, in the item indented by `indent`; -1 when it opens none or the item ends first. */
function fenceEnd(lines: string[], at: number, indent: number): number {
  const open = /^\s*(?:-\s+)?(?:(`{3,})[^`]*|(~{3,}).*)$/s.exec(lines[at]);
  if (!open) return -1;
  const fence = open[1] ?? open[2];
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    if (indentOf(lines[i]) <= indent) return -1;
    if (line.length >= fence.length && line === fence[0].repeat(line.length)) return i;
  }
  return -1;
}

/**
 * The items of a text section, for counting: each `- ` line begins one, however
 * far it is indented, unless it is in a code block that its item opens and closes.
 * In other code (as 2.x wrote it, left of the item's text, or without a fence) a
 * `- ` line cannot be told from a rule, so the plan may name too many items.
 * The parser trims the text, so how far the first line was indented is not known:
 * its code block is trusted only when a later item is not indented either.
 */
function textItems(value: string): string[] {
  const lines = value.split('\n');
  const items: string[][] = [[]];
  const first = lines.slice(1).some(line => /^-\s/.test(line)) ? 0 : Infinity;
  let indent = -1; // of the item the line is in; -1 for none
  for (let i = 0; i < lines.length; i++) {
    const own = indentOf(lines[i]);
    if (/^\s*-\s/.test(lines[i])) {
      indent = i === 0 ? first : own;
      items.push([lines[i].replace(/^\s*-\s+/, '')]);
    } else {
      if (lines[i].trim() !== '' && own <= indent) indent = -1;
      items.at(-1)!.push(lines[i].slice(Math.min(own, Math.max(indent, 0))));
    }
    const end = indent < 0 ? -1 : fenceEnd(lines, i, indent);
    for (; i < end; i++) items.at(-1)!.push(lines[i + 1].slice(Math.min(indentOf(lines[i + 1]), indent)));
  }
  return items.map(item => item.join('\n').trimEnd()).filter(item => item.trim() !== '');
}

/** An old item to compare with the new text; undefined for code whose indent the parser lost (sectionItemKeys). */
function comparableKey(item: string): string | undefined {
  const indentLost = /^\s*(`{3}|~{3})/.test(item) && /\n(?! {2}|\n|$)/.test(item);
  return indentLost ? undefined : exactDuplicateKey(item);
}

/** For the plan: how many items a replaced section had, and how many of them go. */
export function replacedNote({ replaces, texts }: SectionMerge): string {
  if (!replaces) return '';
  const kept = new Set(texts.map(exactDuplicateKey));
  // A metric row is never the text of a list item, so all of them go
  const old = replaces.flatMap(({ content, inline }) => [
    // Text on the header line, above the items
    ...(inline ? [exactDuplicateKey(inline)] : []),
    ...('entries' in content ? content.entries.map(e => ('ceiling' in e ? undefined : exactDuplicateKey(`${e.key}: ${e.value}`)))
      : content.type === 'list' ? content.items.map(exactDuplicateKey) : textItems(content.value).map(comparableKey)),
  ]);
  const gone = old.filter(key => key === undefined || !kept.has(key)).length;
  return ` (in place of ${old.length}${gone > 0 ? `, ${gone} of them not in the new text` : ''})`;
}

/**
 * replace cannot be undone by running it again, so it starts only when every .adf
 * file in it, and every module the manifest can route to, can be read (#538).
 */
export function assertModulesReadable(aiDir: string): void {
  const unreadable: string[] = [];
  const checked = new Set<string>();
  const check = (file: string): void => {
    if (checked.has(path.resolve(file))) return;
    checked.add(path.resolve(file));
    try {
      parseAdf(fs.readFileSync(file, 'utf-8'));
    } catch (err: unknown) {
      unreadable.push(`${file.split(path.sep).join('/')} (${err instanceof Error ? err.message : String(err)})`);
    }
  };
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) walk(file);
      } else if (entry.name.toLowerCase().endsWith('.adf')) {
        check(file);
      }
    }
  };
  if (fs.existsSync(aiDir)) walk(aiDir);
  const manifest = path.join(aiDir, 'manifest.adf');
  if (unreadable.length === 0 && fs.existsSync(manifest)) {
    for (const module of parseManifest(parseAdf(fs.readFileSync(manifest, 'utf-8'))).onDemand) {
      const file = path.join(aiDir, module.path);
      if (fs.existsSync(file)) check(file);
    }
  }
  if (unreadable.length > 0) {
    throw new CLIError(`--merge-strategy replace needs every module to be readable: ${unreadable.join('; ')}. Nothing was changed.`);
  }
}

/** Whether replace still has to back the module up in this run; true once for each. */
export function needsBackup(aiDir: string, module: string, run: MergeRun): boolean {
  const key = fileKey(aiDir, module);
  if (run.backedUp.has(key)) return false;
  run.backedUp.add(key);
  return true;
}

/** Copy a module to <aiDir>/.backup/ and return the copy's path. Throws when it cannot. */
export function backupModule(aiDir: string, module: string, onWarning: (w: string) => void): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = backupFile(path.join(aiDir, module), path.join(aiDir, '.backup'), module.replace(/[\\/]/g, '-'), stamp);
  tryEnsureBackupGitignore(aiDir, onWarning);
  return `${dirLabel(aiDir)}.backup/${name}`;
}
