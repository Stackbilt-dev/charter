/**
 * ADF Formatter — emits canonical ADF text from an AST.
 *
 * Strict emission: auto-injects standard emoji decorations,
 * sorts sections by canonical key order, uses 2-space indent.
 * Normalizes structural artifacts from migrate/tidy (#75).
 * What it writes is a fixed point: parsed and formatted again, it does not
 * change (#499).
 */

import type { AdfDocument, AdfSection, AdfContent } from './types';
import { STANDARD_DECORATIONS, CANONICAL_KEY_ORDER, canonicalDecoration } from './types';
import { parseAdf } from './parser';

export function formatAdf(doc: AdfDocument): string {
  const lines: string[] = [];

  lines.push(`ADF: ${doc.version}`);

  for (const section of sortSections(doc.sections)) {
    lines.push('', settledSection(section));
  }

  return lines.join('\n') + '\n';
}

/**
 * The section as it is still written after it is read back (#499). An item or
 * value that spans lines can read back as another type: a list that holds a
 * code block is a text section, which indents blank lines, and a later `- x`
 * line can be an item of its own. So the section is parsed and written again
 * until it stops changing. That is nearly always one round; a metric given a
 * unit of spaces takes two, since `[ ]` is then written `[]`, which is no
 * metric. The limit only rules out an endless loop. A file that one round leaves as it
 * is stays as it is, so this does not change what `adf fmt --check` accepts.
 *
 * A header the parser cannot read (a key such as `notes`) is written as given:
 * read back, the section would be gone.
 */
function settledSection(section: AdfSection): string {
  let text = formatSection(section);
  for (let round = 0; round < 10; round++) {
    const { sections } = parseAdf(`ADF: 0.1\n\n${text}\n`);
    if (sections.length !== 1 || sections[0].key !== section.key) break;
    const next = formatSection(sections[0]);
    if (next === text) break;
    text = next;
  }
  return text;
}

function formatSection(raw: AdfSection): string {
  const section = normalizeSection(raw);
  const decoration = section.decoration
    ? canonicalDecoration(section.key, section.decoration)
    : section.decoration ?? STANDARD_DECORATIONS[section.key] ?? null;
  const header = formatHeader(section.key, decoration, section.content, section.weight, section.inline);
  return [header, ...formatBody(section.content)].join('\n');
}

function sortSections(sections: AdfSection[]): AdfSection[] {
  const orderMap = new Map<string, number>();
  CANONICAL_KEY_ORDER.forEach((key, idx) => orderMap.set(key, idx));

  const canonical: AdfSection[] = [];
  const nonCanonical: AdfSection[] = [];

  for (const section of sections) {
    if (orderMap.has(section.key)) {
      canonical.push(section);
    } else {
      nonCanonical.push(section);
    }
  }

  canonical.sort((a, b) => (orderMap.get(a.key) ?? 0) - (orderMap.get(b.key) ?? 0));

  return [...canonical, ...nonCanonical];
}

function formatHeader(
  key: string,
  decoration: string | null,
  content: AdfContent,
  weight?: 'load-bearing' | 'advisory',
  inline?: string,
): string {
  const decorPart = decoration ? `${decoration} ` : '';
  const weightPart = weight ? ` [${weight}]` : '';
  const prefix = `${decorPart}${key}${weightPart}:`;

  // Text after the colon of a list, map or metric section stays there (#448),
  // on one line: each run of whitespace that holds a line break becomes one
  // space. Split and trim rather than /\s*\n\s*/g, which is quadratic on a
  // long run of spaces with no line break.
  const after = lf(inline ?? '')
    .split('\n')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' ');
  if (after && content.type !== 'text') return `${prefix} ${after}`;

  // For single-line text, put value on same line as header
  if (content.type === 'text' && !content.value.includes('\n') && content.value.length > 0) {
    return `${prefix} ${content.value}`;
  }

  return prefix;
}

function formatBody(content: AdfContent): string[] {
  switch (content.type) {
    case 'text': {
      if (content.value === '' || !content.value.includes('\n')) {
        return [];
      }
      return content.value.split('\n').map(line => `  ${line}`);
    }
    case 'list': {
      return content.items.map(item => `  - ${indentContinuation(item)}`);
    }
    case 'map': {
      return content.entries.map(entry => `  ${indentContinuation(`${entry.key}: ${entry.value}`)}`);
    }
    case 'metric': {
      return content.entries.map(entry =>
        `  ${indentContinuation(`${entry.key}: ${entry.value} / ${entry.ceiling} [${entry.unit}]`)}`
      );
    }
  }
}

/**
 * A list item, or a map or metric entry, that spans lines, every later line
 * indented two spaces under it. Unindented, a line that looks like a header, such as
 * `IMPORTANT: run the suite`, becomes a section of its own, split off from
 * its item (before 3.0.0 its text could then be lost on the next rewrite,
 * #448). The parser takes the two spaces off again,
 * so the text reads back, though not always its layout: a later line that
 * starts with `- ` can come back as an item of its own, and trailing
 * whitespace is trimmed.
 */
function indentContinuation(item: string): string {
  return lf(item).replace(/\n(?=[^\n])/g, '\n  ');
}

// ============================================================================
// Structural Normalization (#75)
// ============================================================================

/** Line breaks as the parser reads them: a lone \r ends a line too. */
const lf = (text: string): string => text.replace(/\r\n?/g, '\n');

/** Collapse duplicate list markers (- - - X → X) in list items. */
function normalizeListItem(item: string): string {
  return lf(item).replace(/^(?:-\s+)+/, '').trim();
}

/**
 * Normalize a section's content to remove migration artifacts. A text section
 * keeps every line: HTML comments and table rows are the user's text, and
 * inside a code fence they are code. Until #448 they were deleted here, so a
 * comment or table row tidy had moved into a text section was lost the next
 * time anything rewrote the file.
 */
function normalizeSection(section: AdfSection): AdfSection {
  const { content } = section;

  switch (content.type) {
    case 'list': {
      const normalized = content.items
        .map(normalizeListItem)
        .filter(item => item.length > 0);
      return { ...section, content: { type: 'list', items: normalized } };
    }
    case 'text': {
      return { ...section, content: { type: 'text', value: lf(content.value).trim() } };
    }
    case 'map': {
      return { ...section, content: { type: 'map', entries: content.entries.map(e => ({ ...e, value: lf(e.value) })) } };
    }
    default:
      return section;
  }
}
