/**
 * What the commands say, and refuse, when a module has text `parseAdf` does not
 * read as its author meant (#552).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { findUnreadLines } from '@stackbilt/adf';
import type { UnreadLine } from '@stackbilt/adf';
import { CLIError } from '../index';

const SHOWN = 3;
const shown = (file: string): string => file.split(path.sep).join('/');

/** `line 3: "constraints:" (write it as "CONSTRAINTS:")`, for the first few lines. */
function listLines(lines: UnreadLine[]): string {
  const parts = lines.slice(0, SHOWN).map(({ line, text, suggestion }) => {
    const bom = text.startsWith('\uFEFF') ? '; the file starts with an invisible byte order mark, which hides it' : '';
    const visible = text.replace(/^\uFEFF/, '');
    const quoted = visible.length > 80 ? `${visible.slice(0, 79)}…` : visible;
    return `line ${line}: "${quoted}"${suggestion && suggestion !== visible ? ` (write it as "${suggestion}")` : bom && ` (${bom.slice(2)})`}`;
  });
  return parts.join('; ') + (lines.length > SHOWN ? `; and ${lines.length - SHOWN} more` : '');
}

/** Rewriting a module from what was parsed deletes the text above its first section, so it is refused. */
export function assertKeepsText(file: string, text: string): void {
  const dropped = findUnreadLines(text).filter(l => l.kind === 'dropped');
  if (dropped.length === 0) return;
  throw new CLIError(`${shown(file)} has text above its first section, which Charter does not read and would delete by rewriting the file: ${listLines(dropped)}. Nothing was changed. Put it under a section header, such as "CONTEXT:", and run this again.`);
}

/** A warning about headers that are read as text of the section above; undefined when there are none. */
export function absorbedWarning(file: string, text: string): string | undefined {
  const absorbed = findUnreadLines(text).filter(l => l.kind === 'absorbed');
  if (absorbed.length === 0) return undefined;
  return `${shown(file)} has ${absorbed.length === 1 ? 'a line that looks' : 'lines that look'} like a section header but ${absorbed.length === 1 ? 'is' : 'are'} read as text of the section above: ${listLines(absorbed)}`;
}

/** A warning about text above the first section; undefined when there is none. */
export function droppedWarning(file: string, text: string): string | undefined {
  const dropped = findUnreadLines(text).filter(l => l.kind === 'dropped');
  if (dropped.length === 0) return undefined;
  return `${shown(file)} has text above its first section, which Charter does not read: ${listLines(dropped)}`;
}

/** The `adf unread text` row of `charter doctor`. Dropped text fails `--ci`; an absorbed header does not. */
export function checkUnreadText(files: string[]): { name: string; status: 'PASS' | 'WARN' | 'INFO'; details: string } {
  const dropped: string[] = [];
  const absorbed: string[] = [];
  for (const file of new Set(files)) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch {
      continue; // Missing: the rows above say so
    }
    dropped.push(...[droppedWarning(file, text)].filter(w => w !== undefined));
    absorbed.push(...[absorbedWarning(file, text)].filter(w => w !== undefined));
  }
  const name = 'adf unread text';
  if (dropped.length + absorbed.length === 0) return { name, status: 'PASS', details: 'Every line of the ADF files belongs to a section.' };
  const fix = dropped.length > 0 ? ' Agents never see that text. Put it under a section header, such as "CONTEXT:".' : '';
  return { name, status: dropped.length > 0 ? 'WARN' : 'INFO', details: `${[...dropped, ...absorbed].join('. ')}.${fix}` };
}
