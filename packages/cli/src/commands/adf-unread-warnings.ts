/**
 * Warnings about text in `.ai/` that `parseAdf` does not read as its author
 * meant (#552). It must not import the CLI index, as project-context.ts uses
 * it and stays out of that import cycle (see adf-path-tokens.ts).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { findUnreadLines } from '@stackbilt/adf';
import type { UnreadLine } from '@stackbilt/adf';
import { displayFrom } from './adf-ceilings';
import { resolvePathTokenRoot } from './adf-path-tokens';

const SHOWN = 3;
export const shown = (file: string): string => file.split(path.sep).join('/');

const short = (text: string): string => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

/** `line 3: "constraints:" (write it as "CONSTRAINTS:")`, for the first few lines. */
export function listLines(lines: UnreadLine[]): string {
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

/** The text of a regular file; undefined for one that is missing or can't be read, which other output reports. */
export function readIfFile(file: string): string | undefined {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf-8') : undefined;
  } catch {
    return undefined;
  }
}

/** For the commands that check limits: `leftOut`, and `asText` too. */
export const LIMITS_NOT_CHECKED = 'A limit there is not checked';

/**
 * One warning per kind and file, for the manifest and the given modules: what
 * an agent does not get from them, or gets without its section. `leftOut` says
 * what that means for text above the first section, `asText` for a header read
 * as text.
 */
export function unreadWarnings(
  aiDir: string,
  modules: string[],
  leftOut = 'Charter leaves it out of the context it gives, so read it in the file',
  asText?: string,
): string[] {
  const out: string[] = [];
  for (const module of new Set(['manifest.adf', ...modules])) {
    // join, not resolve: a module path from the manifest must not leave the disk
    const file = path.join(path.resolve(aiDir), module);
    const text = readIfFile(file);
    if (text === undefined || findUnreadLines(text).length === 0) continue;
    const name = displayFrom(resolvePathTokenRoot(aiDir), file);
    const dropped = droppedWarning(name, text);
    if (dropped) out.push(`${dropped}. ${leftOut}.`);
    const absorbed = absorbedWarning(name, text);
    if (absorbed) out.push(asText ? `${absorbed}. ${asText}.` : `${absorbed}.`);
  }
  return out;
}

/** The warnings as lines for text output. */
export function warnLines(warnings: string[]): string[] {
  return warnings.map(w => `  [warn] ${w}`);
}
