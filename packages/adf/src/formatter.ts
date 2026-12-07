/**
 * ADF Formatter — emits canonical ADF text from an AST.
 *
 * Strict emission: auto-injects standard emoji decorations,
 * sorts sections by canonical key order, uses 2-space indent.
 * Normalizes structural artifacts from migrate/tidy (#75).
 */

import type { AdfDocument, AdfSection, AdfContent } from './types';
import { STANDARD_DECORATIONS, CANONICAL_KEY_ORDER, canonicalDecoration } from './types';

export function formatAdf(doc: AdfDocument): string {
  const lines: string[] = [];

  lines.push(`ADF: ${doc.version}`);

  const sorted = sortSections(doc.sections).map(normalizeSection);

  for (let i = 0; i < sorted.length; i++) {
    lines.push('');
    const section = sorted[i];
    const decoration = section.decoration
      ? canonicalDecoration(section.key, section.decoration)
      : section.decoration ?? STANDARD_DECORATIONS[section.key] ?? null;
    const header = formatHeader(section.key, decoration, section.content, section.weight, section.inline);
    lines.push(header);

    const bodyLines = formatBody(section.content);
    for (const bodyLine of bodyLines) {
      lines.push(bodyLine);
    }
  }

  return lines.join('\n') + '\n';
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
  const after = inline
    ?.split('\n')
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
      return content.entries.map(entry => `  ${entry.key}: ${indentContinuation(entry.value)}`);
    }
    case 'metric': {
      return content.entries.map(entry =>
        `  ${entry.key}: ${entry.value} / ${entry.ceiling} [${entry.unit}]`
      );
    }
  }
}

/**
 * A list item or map value that spans lines, every later line indented two
 * spaces under it. Unindented, a line that looks like a header, such as
 * `IMPORTANT: run the suite`, becomes a section of its own, split off from
 * its item (before 3.0.0 its text could then be lost on the next rewrite,
 * #448). The parser takes the two spaces off again,
 * so the text reads back, though not always its layout: a later line that
 * starts with `- ` can come back as an item of its own, and trailing
 * whitespace is trimmed.
 */
function indentContinuation(item: string): string {
  return item.replace(/\n(?=[^\n])/g, '\n  ');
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
