/**
 * What the commands say, and refuse, when a module has text `parseAdf` does not
 * read as its author meant (#552).
 */

import { findUnreadLines } from '@stackbilt/adf';
import type { UnreadLine } from '@stackbilt/adf';
import { CLIError } from '../index';
import { absorbedWarning, droppedWarning, listLines, readIfFile, shown } from './adf-unread-warnings';

export { absorbedWarning, droppedWarning };

/** The version line, where it stands below other text and so reads as a section named ADF. Not one in a code block. */
function misplacedVersion(text: string): string | undefined {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (/^ADF\s*:/i.test(lines[0])) return undefined;
  let code = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) code = !code;
    else if (!code && /^ADF:\s*0\.1\s*$/.test(line)) return line.trim();
  }
  return undefined;
}

/** What to do about text above the first section. */
function fixFor(lines: UnreadLine[], text: string): string {
  // Without the mark, Charter would refuse the file for this version
  if (lines[0].line === 1 && /^\uFEFFADF\s*:/i.test(text)) return 'Change the first line to "ADF: 0.1", the version Charter reads, and move any other text on it under a section header';
  const version = misplacedVersion(text);
  const where = version ? `Move "${version}" to the first line. ` : '';
  if (lines[0].suggestion) return `${where}Correct that header`;
  return `${where}Put ${version ? 'the text above it' : 'it'} under a section header, such as "CONTEXT:"`;
}

/** Rewriting a module from what was parsed deletes the text above its first section, so it is refused. */
export function assertKeepsText(file: string, text: string): void {
  const dropped = findUnreadLines(text).filter(l => l.kind === 'dropped');
  if (dropped.length === 0) return;
  throw new CLIError(`${shown(file)} has text above its first section, which Charter does not read and would delete by rewriting the file: ${listLines(dropped)}. The file was not changed. ${fixFor(dropped, text)}, and run this again.`);
}

/** The `adf unread text` row of `charter doctor`. Dropped text fails `--ci`; an absorbed header does not. */
export function checkUnreadText(files: string[]): { name: string; status: 'PASS' | 'WARN' | 'INFO'; details: string } {
  const dropped: string[] = [];
  const absorbed: string[] = [];
  for (const file of new Set(files)) {
    const text = readIfFile(file);
    if (text === undefined) continue; // Missing: the rows above say so
    dropped.push(...[droppedWarning(file, text)].filter(w => w !== undefined));
    absorbed.push(...[absorbedWarning(file, text)].filter(w => w !== undefined));
  }
  const name = 'adf unread text';
  if (dropped.length + absorbed.length === 0) return { name, status: 'PASS', details: 'Every line of the manifest and its modules belongs to a section.' };
  const fix = dropped.length > 0 ? ' Agents never see that text. Correct its header, or put it under one, such as "CONTEXT:".' : '';
  return { name, status: dropped.length > 0 ? 'WARN' : 'INFO', details: `${[...dropped, ...absorbed].join('. ')}.${fix}` };
}
