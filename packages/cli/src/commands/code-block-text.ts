/** Writing a parsed markdown code block back out, for adf tidy and adf migrate (#448). */

import { exactDuplicateKey } from '@stackbilt/adf';
import type { MarkdownElement, MigrationItem } from '@stackbilt/adf';

/** The texts not in `seen` yet, the same text once; each is added to `seen` (#448). */
export function unseen(texts: string[], seen: Set<string>): string[] {
  return texts.filter(text => {
    const key = exactDuplicateKey(text);
    return !seen.has(key) && seen.add(key).size > 0;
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
 * An item that stays in the vendor file, as it goes under ## Environment. Code
 * keeps its fences (a `## ` line would become a heading without them), and a
 * table and headings stay as they are. Everything else gets a - prefix.
 */
export function stayItemText(el: MarkdownElement): string {
  if (el.type === 'code-block') return fencedCodeBlock(el);
  if (el.type === 'table-block') return el.content;
  return el.content.trimStart().startsWith('#') ? el.content : `- ${el.content}`;
}
