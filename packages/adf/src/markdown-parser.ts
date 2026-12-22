/**
 * Markdown Section Parser — extracts structured blocks from markdown files.
 *
 * Splits on H2 headings, classifies sub-elements (rules, code blocks, tables, prose),
 * and detects rule strength (imperative vs advisory).
 */

import { findCodeFences } from './code-fence';
import { stripCharterSentinels } from './sentinels';

// ============================================================================
// Types
// ============================================================================

export type RuleStrength = 'imperative' | 'advisory' | 'neutral';

export type MarkdownElementType = 'rule' | 'code-block' | 'table-row' | 'table-block' | 'prose';

export interface MarkdownElement {
  type: MarkdownElementType;
  content: string;
  /** For rule elements: detected strength */
  strength?: RuleStrength;
  /** For code-block elements: language tag, plus anything else after the opening fence */
  language?: string;
  /**
   * For code-block elements: the opening fence, set unless its line was exactly
   * ``` and an optional one-word language. Reuse it when writing the block back:
   * the code may hold shorter fences.
   */
  fence?: string;
  /** For code-block elements: full block content (multi-line) */
  block?: string;
  /**
   * For prose elements of more than one line: `content` split where markdown
   * splits it, each part on one line, to write as one list item each (#529). A
   * part is a sub-heading, a paragraph with its lines joined by spaces, a `*`,
   * `+` or `1)` item, or a `>` line. Indented code is one part, as it was typed:
   * the only kind that can hold line breaks.
   */
  parts?: string[];
}

export interface MarkdownSection {
  heading: string;
  elements: MarkdownElement[];
}

/** Optional overrides for rule-strength detection patterns. */
export interface StrengthConfig {
  imperativePatterns?: RegExp[];
  advisoryPatterns?: RegExp[];
}

// ============================================================================
// Strength Detection
// ============================================================================

const IMPERATIVE_PATTERNS: RegExp[] = [
  /\bNEVER\b/,
  /\bALWAYS\b/,
  /\bMUST\b/,
  /\bDO NOT\b/i,
  /\bIMPORTANT\b/,
  /\bCRITICAL\b/,
  /\bREQUIRE[DS]?\b/,
];

const ADVISORY_PATTERNS: RegExp[] = [
  /\bprefer\b/i,
  /\bshould\b/i,
  /\bbias\b/i,
  /\brecommend/i,
  /\bavoid\b/i,
  /\bconsider\b/i,
  /\btry to\b/i,
];

function detectStrength(text: string, config?: StrengthConfig): RuleStrength {
  const imp = config?.imperativePatterns ?? IMPERATIVE_PATTERNS;
  const adv = config?.advisoryPatterns ?? ADVISORY_PATTERNS;
  for (const p of imp) {
    if (p.test(text)) return 'imperative';
  }
  for (const p of adv) {
    if (p.test(text)) return 'advisory';
  }
  return 'neutral';
}

/** A list item the rule patterns do not read: its line starts a part of its own (#529). */
const OTHER_LIST_ITEM_RE = /^\s*(?:[*+]|\d+\))\s/;

/** Columns before the text of a line, or of a list item's text when `marker` matches it. A tab counts as 4. */
function indentOf(line: string, marker = /^\s*/): number {
  return (marker.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length;
}

// ============================================================================
// Parser
// ============================================================================

/**
 * Parse a markdown string into structured sections.
 *
 * Splits on `## ` (H2) headings. Content before the first H2 becomes a
 * "preamble" section with heading "". Within each section, sub-elements
 * are classified as rules, code blocks, table rows, or prose. Nothing inside a
 * code fence is a heading, rule or table.
 */
export function parseMarkdownSections(input: string, config?: StrengthConfig): MarkdownSection[] {
  // Strip charter-managed sentinel blocks (e.g., module index tables) before
  // parsing so migrate/tidy never classify charter's own rendered output.
  // CRLF is read as LF: a `\r` left on a line stopped `- item` matching as a
  // rule, so a CRLF list became one prose block (#448). The raw line still
  // decides whether a code block records its fence, as before. A lone \r is a line
  // break, as parseAdf reads it, so a list adf migrate writes reads back as a list (#488).
  const raw = stripCharterSentinels(input).split(/\n|\r(?!\n)/);
  const lines = raw.map(l => l.replace(/\r$/, ''));
  const sections: MarkdownSection[] = [];

  let currentHeading = '';
  let currentElements: MarkdownElement[] = [];
  const fences = new Map(findCodeFences(lines).map(f => [f.start, f]));
  let tableLines: string[] = [];

  // Where the current prose element's parts split (#529).
  /** The next line of text does not continue the line before it. */
  let apart = true;
  /** The last part is indented code. */
  let inCode = false;
  /** Column of the text of the list item above, 0 outside a list: code is indented 4 more. */
  let itemIndent = 0;

  /** Add a line to the last element, which is prose, or start one with it. */
  function addProse(line: string, startsElement: boolean): void {
    const code = apart && indentOf(line) >= itemIndent + 4;
    const last = startsElement ? undefined : currentElements[currentElements.length - 1];
    const text = code ? line : line.trim();
    if (last?.type !== 'prose') {
      currentElements.push({ type: 'prose', content: line, parts: [text] });
    } else {
      const parts = last.parts!;
      last.content += '\n' + line;
      if (code && inCode) parts[parts.length - 1] += '\n' + line;
      else if (apart || code || line.trimStart().startsWith('>') || OTHER_LIST_ITEM_RE.test(line)) parts.push(text);
      else parts[parts.length - 1] += ' ' + text;
    }
    inCode = code;
    // The next line of code is code too; the next line of anything else continues it.
    apart = code;
    if (OTHER_LIST_ITEM_RE.test(line) && !code) itemIndent = indentOf(line, /^\s*\S+\s+/);
    else if (indentOf(line) === 0) itemIndent = 0;
  }

  /** What follows a heading, a code block or a table starts afresh. */
  function startApart(): void {
    apart = true;
    inCode = false;
  }

  /** What follows a rule continues it, unless a blank line comes first. */
  function afterRule(line: string): void {
    apart = false;
    inCode = false;
    itemIndent = indentOf(line, /^\s*\S+\s+/);
  }

  function flushTable(): void {
    if (tableLines.length > 0) {
      const content = tableLines.join('\n');
      currentElements.push({
        type: 'table-block',
        content,
      });
      tableLines = [];
    }
  }

  function flushSection(): void {
    flushTable();
    // Only add section if it has content or is not preamble
    for (const el of currentElements) if (el.parts && !el.content.includes('\n')) delete el.parts;
    if (currentElements.length > 0 || currentHeading !== '') {
      sections.push({ heading: currentHeading, elements: currentElements });
    }
    currentElements = [];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = fences.get(i);
    if (fence) {
      const body = lines.slice(fence.start + 1, fence.bodyEnd);
      if (body.length > 0) {
        const block = body.map(l => l.replace(/\r$/, '')).join('\n');
        currentElements.push({
          type: 'code-block',
          content: block,
          language: fence.info,
          block,
          ...(/^```\w*$/.test(raw[i]) ? {} : { fence: fence.marker }),
        });
      }
      i = fence.end - 1;
      startApart();
      continue;
    }

    // H2 heading detection
    if (line.startsWith('## ')) {
      flushSection();
      currentHeading = line.slice(3).trim();
      startApart();
      itemIndent = 0;
      continue;
    }

    // H3+ sub-headings: strip markdown heading syntax, emit as prose
    // The s flag, here and in the two list patterns below: \s+(.*)$ backtracked quadratically
    // when . could not reach the end of the line, which a U+2028 or U+2029 inside it prevented;
    // such a line is now read like any other, as parseAdf reads it (#488, #499).
    const subHeadingMatch = line.match(/^(#{3,})\s+(.*)$/s);
    if (subHeadingMatch) {
      flushTable();
      itemIndent = 0;
      addProse(subHeadingMatch[2], true);
      startApart();
      continue;
    }

    // Skip H1 headings (title line) — treat as prose if in a section
    if (line.startsWith('# ') && currentHeading === '' && currentElements.length === 0) {
      continue;
    }

    // Rule items: lines starting with `- ` (possibly indented)
    const ruleMatch = line.match(/^\s*-\s+(.*)$/s);
    if (ruleMatch) {
      const ruleText = ruleMatch[1];
      currentElements.push({
        type: 'rule',
        content: ruleText,
        strength: detectStrength(ruleText, config),
      });
      afterRule(line);
      continue;
    }

    // Numbered list items: lines starting with `1. `, `2. `, etc.
    // Treated as individual rule elements to prevent prose accumulation (#87).
    const numberedMatch = line.match(/^\s*\d+\.\s+(.*)$/s);
    if (numberedMatch) {
      flushTable();
      const ruleText = numberedMatch[1];
      currentElements.push({
        type: 'rule',
        content: ruleText,
        strength: detectStrength(ruleText, config),
      });
      afterRule(line);
      continue;
    }

    // Table rows: buffer consecutive `| ... |` lines into a single table-block
    if (/^\s*\|.*\|/.test(line)) {
      tableLines.push(line.trim());
      startApart();
      continue;
    }

    // Non-table line: flush any buffered table lines
    if (tableLines.length > 0) {
      flushTable();
    }

    // Skip blank lines
    if (line.trim() === '') {
      apart = true;
      continue;
    }

    // Everything else is prose
    // Accumulate consecutive prose lines
    addProse(line, false);
  }

  // Flush remaining
  flushSection();

  return sections;
}
