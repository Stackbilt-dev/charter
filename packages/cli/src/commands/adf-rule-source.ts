/**
 * Reading rules out of a module file: its text, each section's items and the
 * line each item is on. Shared by the rules a module binds through its
 * triggers (adf-preflight.ts) and the rules that name a file (adf-path-rules.ts).
 */

import * as fs from 'node:fs';
import type { AdfSection } from '@stackbilt/adf';
import { sectionIndex } from './adf-manifest-register';

export function sectionItems(section: AdfSection): string[] {
  const c = section.content;
  if (c.type === 'list') return c.items;
  if (c.type === 'map') return c.entries.map(e => `${e.key}: ${e.value}`);
  if (c.type === 'text') return c.value ? [c.value] : [];
  // Metric entries are reported through `ceilings`, measured live.
  return [];
}

/**
 * 1-based line of each item in the `occurrence`-th section headed `key`;
 * an item not found falls back to the header line, or to 0 if there is no such
 * section. A section's body runs until the next header, so column-0 list items
 * (`- item`, which the parser accepts) stay inside their section. For several
 * sections of one file, pass its `index` so that the file is scanned once.
 */
export function locate(lines: string[], key: string, items: string[], occurrence = 0, index = sectionIndex(lines)): number[] {
  const header = index.filter(s => s.key === key)[occurrence]?.line;
  if (header === undefined) return items.map(() => 0);
  const end = index.find(s => s.line > header)?.line ?? lines.length;
  let cursor = header + 1;
  return items.map((item) => {
    for (let i = cursor; i < end; i++) {
      if (lines[i].includes(item)) {
        cursor = i + 1;
        return i + 1;
      }
    }
    return header + 1;
  });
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
export function readModuleText(modPath: string): string | { reason: string } {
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
