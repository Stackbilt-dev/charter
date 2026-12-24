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

const short = (text: string): string => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

/** `line 3: "constraints:" (write it as "CONSTRAINTS:")`, for the first few lines. */
function listLines(lines: UnreadLine[]): string {
  const parts = lines.slice(0, SHOWN).map(({ line, text, suggestion }) => {
    const visible = text.replace(/^\uFEFF/, '');
    const advice = [
      ...(suggestion && suggestion !== visible ? [`write it as "${short(suggestion)}"`] : []),
      // Only a header is hidden by the mark; other text is unread without it too
      ...(suggestion && visible !== text ? ['save the file without its byte order mark, an invisible character that hides this header'] : []),
    ];
    return `line ${line}: "${short(visible)}"${advice.length > 0 ? ` (${advice.join('; ')})` : ''}`;
  });
  return parts.join('; ') + (lines.length > SHOWN ? `; and ${lines.length - SHOWN} more` : '');
}

/** What to do about text above the first section. */
const fixFor = (lines: UnreadLine[], text: string): string => {
  // Below other text, the version line reads as a section named ADF
  const version = /\n(ADF:[ \t]*0\.1)[ \t]*\r?(?:\n|$)/.exec(text)?.[1];
  return (version ? `Move "${version}" to the first line. ` : '')
    + (lines[0].suggestion ? 'Correct that header' : `Put ${version ? 'the text above it' : 'it'} under a section header, such as "CONTEXT:"`);
};

/** Rewriting a module from what was parsed deletes the text above its first section, so it is refused. */
export function assertKeepsText(file: string, text: string): void {
  const dropped = findUnreadLines(text).filter(l => l.kind === 'dropped');
  if (dropped.length === 0) return;
  throw new CLIError(`${shown(file)} has text above its first section, which Charter does not read and would delete by rewriting the file: ${listLines(dropped)}. The file was not changed. ${fixFor(dropped, text)}, and run this again.`);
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
  if (dropped.length + absorbed.length === 0) return { name, status: 'PASS', details: 'Every line of the manifest and its modules belongs to a section.' };
  const fix = dropped.length > 0 ? ' Agents never see that text. Correct its header, or put it under one, such as "CONTEXT:".' : '';
  return { name, status: dropped.length > 0 ? 'WARN' : 'INFO', details: `${[...dropped, ...absorbed].join('. ')}.${fix}` };
}
