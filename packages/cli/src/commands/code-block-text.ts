/** Writing parsed markdown back out, for adf tidy and adf migrate (#448). */

import { exactDuplicateKey } from '@stackbilt/adf';
import type { MarkdownElement, MigrationItem } from '@stackbilt/adf';

/**
 * The items whose text is not in `seen` yet, the same text once; each is added
 * to `seen` (#448). Prose of several parts is judged whole: one part that is
 * there already, such as a heading "Examples", does not drop out of the rest (#529).
 */
export function unseen(items: MigrationItem[], seen: Set<string>): MigrationItem[] {
  return items.filter(item => {
    const keys = itemsForAdf(item).map(exactDuplicateKey);
    const whole = exactDuplicateKey(formatItemForAdf(item));
    if (seen.has(whole) || keys.every(k => seen.has(k))) return false;
    for (const k of [whole, ...keys]) seen.add(k);
    return true;
  });
}

/** The whole block between the fences it came with, so its own text cannot close it early. */
export function fencedCodeBlock(el: MarkdownElement): string {
  const fence = el.fence ?? '```';
  return `${fence}${el.language || ''}\n${el.content}\n${fence}`;
}

/**
 * The block as an item of an .adf list. formatAdf indents every later line of
 * an item two spaces (#448); these two more put the code under its fence.
 */
export function codeBlockItem(el: MarkdownElement): string {
  return fencedCodeBlock(el).replace(/\n(?=[^\n])/g, '\n  ');
}

/**
 * A moved item as adf tidy and adf migrate write it into a module: a code
 * block whole, between its own fences (#198, #487); anything else as it is.
 * One copy for both commands, so they cannot drift apart again (#487).
 */
export function formatItemForAdf(item: MigrationItem): string {
  const el = item.element;
  return el.type === 'code-block' ? codeBlockItem(el) : el.content;
}

/**
 * The .adf list items of a moved item: prose of several lines is one for each of
 * its parts, so that the section still reads back as a list (#529).
 */
export function itemsForAdf(item: MigrationItem): string[] {
  return item.element.parts ?? [formatItemForAdf(item)];
}

/**
 * An item that stays in the vendor file, as it goes under ## Environment. Code
 * keeps its fences (a `## ` line would become a heading without them), and a
 * table and headings stay as they are. Everything else gets a - prefix.
 */
export function stayItemText(el: MarkdownElement): string {
  if (el.type === 'code-block') return fencedCodeBlock(el);
  if (el.type === 'table-block') return el.content;
  return el.content.trimStart().startsWith('#') ? el.content : `- ${el.content}`;
}
