/** Writing a parsed markdown code block back out, for adf tidy and adf migrate (#448). */

import { findCodeFences } from '@stackbilt/adf';
import type { MarkdownElement } from '@stackbilt/adf';

/** The whole block between the fences it came with, so its own text cannot close it early. */
export function fencedCodeBlock(el: MarkdownElement): string {
  const fence = el.fence ?? '```';
  return `${fence}${el.language || ''}\n${el.content}\n${fence}`;
}

const indentAfterFirst = (text: string, by: string): string => text.replace(/\n(?=[^\n])/g, () => `\n${by}`);

/**
 * The block as an item of an .adf list, indented under its bullet. At the start
 * of a line, code such as `PORT: 3000` would be read back as an ADF section.
 */
export function codeBlockItem(el: MarkdownElement): string {
  return indentAfterFirst(fencedCodeBlock(el), '    ');
}

/**
 * An .adf text section as one list item. With a code block in it, the lines
 * after the first keep their indent, for the same reason as codeBlockItem.
 */
export function textSectionItem(text: string): string {
  return findCodeFences(text.split('\n')).length > 0 ? indentAfterFirst(text, '  ') : text;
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
