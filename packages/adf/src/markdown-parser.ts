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
  /**
   * For rule elements that were a numbered list item: its number as written (3 for
   * `3.`). `content` does not hold the number. The steps of one list count upward.
   */
  ordinal?: number;
  /**
   * For rule elements whose line is indented: the columns before its marker (a tab
   * counts as four). A bullet indented deeper than a numbered step sits under it.
   */
  indent?: number;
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
   * splits it, to write as one list item each (#529). A part is one line: a
   * heading, a paragraph with its lines joined by spaces (but split at a hard
   * line break), a `*`, `+` or `1)` item, a `>` line, a row of a table without
   * outer pipes, or a line of `---`, `===` or `***`. Only indented code is one part
   * of several lines: its blank lines and nesting are kept, its shared indent is not.
   */
  parts?: string[];
  /**
   * For prose elements: 'parent' when it is a heading with a deeper one directly
   * under it (`###`, then `####`); 'wrapped' when it is only the later lines of the
   * list item before it.
   */
  role?: 'parent' | 'wrapped';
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

/** A line markdown never joins to its neighbours: a `#` heading, a rule, a heading's underline. */
const STANDALONE_RE = /^ {0,3}(?:#{1,6}\s|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|-+[ \t]*$)/;

/** The `--- | ---` line under the header of a table, with or without outer pipes. */
function isTableDelimiter(line: string | undefined): boolean {
  const cells = (line ?? '').trim().replace(/^\||\|$/g, '').split('|');
  return cells.length > 1 && cells.every(c => /^:?-+:?$/.test(c.trim()));
}

/** Lines without the indent they share, blank ones aside. */
function dedent(lines: string[]): string {
  const indents = lines.filter(l => l.trim() !== '').map(l => /^\s*/.exec(l)![0]);
  let shared = indents[0] ?? '';
  for (const indent of indents) while (!indent.startsWith(shared)) shared = shared.slice(0, -1);
  return lines.map(l => l.slice(shared.length).trimEnd()).join('\n');
}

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
  /** The lines of each part of the last prose element; `code` ones keep their layout. */
  let parts: Array<{ lines: string[]; code: boolean }> = [];
  /** The role of the last prose element, if it ends with the one part it has. */
  let role: MarkdownElement['role'];
  /** How deep the heading is that the last prose element opens with, 0 without one. */
  let headingLevel = 0;
  /** The next line of text does not continue the line before it. */
  let apart = true;
  /** Blank lines since the last line of text. */
  let blanks = 0;
  /** The last line of text was indented code; blank lines and list lines in the code leave this set. */
  let inCode = false;
  /** In a table without outer pipes. */
  let inTable = false;
  /** Column of the text of the list item above, 0 outside a list: code is indented 4 more. */
  let itemIndent = 0;

  /** A line that starts a block of its own ends the list items whose text it is left of. */
  function endItems(line: string): void {
    const indent = indentOf(line);
    itemIndent = indent < 2 ? 0 : Math.min(itemIndent, indent);
  }

  function isCode(line: string): boolean {
    return (apart || inCode) && indentOf(line) >= itemIndent + 4;
  }

  function closeProse(): void {
    const last = currentElements[currentElements.length - 1];
    if (last?.type === 'prose') {
      if (role && parts.length === 1) last.role = role;
      if (last.content.includes('\n')) {
        last.parts = parts.map(p => (p.code ? dedent(p.lines) : p.lines.map(l => l.trim()).join(' ')));
      }
    }
    parts = [];
    role = undefined;
    headingLevel = 0;
  }

  function push(element: MarkdownElement): void {
    closeProse();
    currentElements.push(element);
  }

  /** Add a line of text to the last element when it is prose, or start one with it. */
  function addText(line: string, next: string | undefined): void {
    if (apart) {
      inTable = false;
      endItems(line);
    }
    if (!inTable && line.includes('|') && isTableDelimiter(next)) inTable = true;
    const last = currentElements[currentElements.length - 1];
    const lastPart = last?.type === 'prose' ? parts[parts.length - 1] : undefined;
    const code = !inTable && isCode(line);
    const alone = !code && (inTable || STANDALONE_RE.test(line));
    const item = !code && !alone && OTHER_LIST_ITEM_RE.test(line);

    if (last?.type === 'prose') last.content += '\n' + line;
    else {
      push({ type: 'prose', content: line });
      if (!apart && !code && last?.type === 'rule') role = 'wrapped';
    }

    if (code && lastPart?.code) {
      for (; blanks > 0; blanks--) lastPart.lines.push('');
      lastPart.lines.push(line);
    } else if (!lastPart || lastPart.code || apart || code || alone || item || line.trimStart().startsWith('>')) parts.push({ lines: [line], code });
    else lastPart.lines.push(line);

    if (item) itemIndent = indentOf(line, /^\s*\S+\s+/);
    else if (indentOf(line) === 0) itemIndent = 0;
    inCode = code;
    blanks = 0;
    // The line after a heading, a rule or a hard line break starts a part; so does each row of a table.
    apart = !code && !inTable && (alone || / {2}$|\\$/.test(line));
  }

  /** What follows a heading, a code block or a table starts afresh. */
  function startApart(): void {
    apart = true;
    inCode = false;
    blanks = 0;
    inTable = false;
  }

  /**
   * What follows a rule continues it, unless a blank line comes first. A list line
   * in indented code is read as a rule too, but the lines after it are still code.
   */
  function afterRule(line: string): void {
    const code = isCode(line);
    startApart();
    inCode = code;
    if (code) return;
    apart = false;
    itemIndent = indentOf(line, /^\s*\S+\s+/);
  }

  function flushTable(): void {
    if (tableLines.length > 0) {
      const content = tableLines.join('\n');
      push({
        type: 'table-block',
        content,
      });
      tableLines = [];
    }
  }

  function flushSection(): void {
    flushTable();
    // Only add section if it has content or is not preamble
    closeProse();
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
        push({
          type: 'code-block',
          content: block,
          language: fence.info,
          block,
          ...(/^```\w*$/.test(raw[i]) ? {} : { fence: fence.marker }),
        });
      }
      i = fence.end - 1;
      endItems(line);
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
      const level = subHeadingMatch[1].length;
      if (headingLevel > 0 && level > headingLevel) role = 'parent';
      push({ type: 'prose', content: subHeadingMatch[2] });
      parts.push({ lines: [subHeadingMatch[2]], code: false });
      headingLevel = level;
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
      push({
        type: 'rule',
        content: ruleText,
        strength: detectStrength(ruleText, config),
        ...(indentOf(line) > 0 ? { indent: indentOf(line) } : {}),
      });
      afterRule(line);
      continue;
    }

    // Numbered list items: lines starting with `1. `, `2. `, etc.
    // Treated as individual rule elements to prevent prose accumulation (#87).
    const numberedMatch = line.match(/^\s*(\d+)\.\s+(.*)$/s);
    if (numberedMatch) {
      flushTable();
      const ruleText = numberedMatch[2];
      push({
        type: 'rule',
        content: ruleText,
        strength: detectStrength(ruleText, config),
        ordinal: Number(numberedMatch[1]),
        ...(indentOf(line) > 0 ? { indent: indentOf(line) } : {}),
      });
      afterRule(line);
      continue;
    }

    // Table rows: buffer consecutive `| ... |` lines into a single table-block
    if (/^\s*\|.*\|/.test(line)) {
      tableLines.push(line.trim());
      endItems(line);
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
      blanks++;
      continue;
    }

    // Everything else is prose
    // Accumulate consecutive prose lines
    addText(line, lines[i + 1]);
  }

  // Flush remaining
  flushSection();

  return sections;
}
