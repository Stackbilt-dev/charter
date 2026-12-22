/** What adf migrate writes to a section under each --merge-strategy. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { DuplicateIndex, exactDuplicateKey, parseAdf, parseManifest } from '@stackbilt/adf';
import type { AdfSection, MigrationItem } from '@stackbilt/adf';
import { CLIError } from '../index';
import { isCaseInsensitiveDir, moduleKey } from './adf-manifest-register';
import { backupFile, dirLabel, tryEnsureBackupGitignore } from './adf-scaffold-merge';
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
}

export function newMergeRun(): MergeRun {
  return { seen: new DuplicateIndex(), placed: new Map(), backedUp: new Set(), pointers: [] };
}

export function copyMergeRun(run: MergeRun): MergeRun {
  return {
    seen: run.seen.copy(),
    placed: new Map([...run.placed].map(([place, index]) => [place, index.copy()])),
    backedUp: new Set(run.backedUp),
    pointers: [...run.pointers],
  };
}

/** A module's file: two spellings are one where the filesystem takes them as one. */
function fileKey(aiDir: string, module: string): string {
  return moduleKey(module, isCaseInsensitiveDir(aiDir));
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

/** The closing line of code that opens on the `- ` line `at`; undefined when it has none. */
function codeEnd(lines: readonly string[], at: number): number | undefined {
  const fenceOf = (line: string): RegExpExecArray | null => {
    const m = /^(- )?\s*(`{3,}(?!`)|~{3,}(?!~))(.*)$/.exec(line);
    return m && m[2][0] === '`' && m[3].includes('`') ? null : m; // inline code
  };
  const open = fenceOf(lines[at]);
  if (!open?.[1]) return undefined;
  const first = lines.slice(at + 1).find(l => l.trim() !== '') ?? '';
  const indented = first.startsWith('  ');
  for (let i = at + 1; i < lines.length; i++) {
    const fence = fenceOf(lines[i]);
    if (fence && !fence[1] && fence[3].trim() === '' && fence[2][0] === open[2][0] && fence[2].length >= open[2].length) return i;
    // Never closed: another block opens, or the item with its indented code ends
    if (fence || (indented && lines[i].trim() !== '' && !lines[i].startsWith('  '))) return undefined;
  }
  return undefined;
}

/**
 * The items of a text section, for counting: each `- ` line begins one, unless it
 * is in code that opens on a `- ` line. 2.x wrote such code left of the item's
 * text, where findCodeFences does not look for its end. Where it is not clear what
 * is code, a line counts as an item: the plan may name too many, never too few.
 */
function textItems(value: string): string[] {
  const lines = value.split('\n');
  const items: string[][] = [];
  let bodyEnd = -1;
  lines.forEach((line, i) => {
    const begins = i > bodyEnd && line.startsWith('- ');
    if (items.length === 0 || begins) items.push([]);
    items[items.length - 1].push(line);
    if (begins) bodyEnd = codeEnd(lines, i) ?? bodyEnd;
  });
  return items.map(item => item.join('\n').replace(/^- /, '')).filter(item => item.trim() !== '');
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
  // A map or metric row is never the text of a list item, so all of them go
  const old = replaces.flatMap(({ content, inline }, copy) => [
    // The first copy keeps its header line; another one goes with it
    ...(inline && copy > 0 ? [undefined] : []),
    ...('entries' in content ? content.entries.map(() => undefined)
      : content.type === 'list' ? content.items.map(exactDuplicateKey) : textItems(content.value).map(comparableKey)),
  ]);
  const gone = old.filter(key => key === undefined || !kept.has(key)).length;
  return ` (in place of ${old.length}${gone > 0 ? `, ${gone} of them not in the new text` : ''}${replaces[0].inline ? `; the text after "${replaces[0].key}:" stays` : ''})`;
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
