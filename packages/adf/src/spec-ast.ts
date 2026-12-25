/**
 * The canonical AST of the ADF spec (`conformance/schema.json` in
 * https://github.com/adf-spec/adf), for its conformance fixtures and for tools
 * that exchange parsed documents (#550). Charter's own `AdfDocument` differs:
 * it does not say whether there was a version line, joins the header's text
 * with a text body, and leaves out U+FE0F after a decoration.
 */

import { SECTION_HEADER_RE, VERSION_RE, normalizeInput, parseAdf } from './parser';
import type { AdfMetricEntry, AdfSection } from './types';

export interface SpecDocument {
  /** The declared version, or null without a version line that is read as one. */
  version: string | null;
  sections: SpecSection[];
}

interface SpecSectionHeader {
  key: string;
  /** The decoration as written, with U+FE0F where the document has it. */
  emoji: string | null;
  weight: 'load-bearing' | 'advisory' | null;
  /** The text on the header line. */
  inline: string | null;
}

export type SpecSection = SpecSectionHeader & (
  | { type: 'text'; body: string }
  | { type: 'list'; body: string[] }
  /** Of a key that is there twice, the last value, as in any JSON object. */
  | { type: 'map'; body: Record<string, string> }
  | { type: 'metric'; body: AdfMetricEntry[] }
);

/** Parse an ADF document to the spec's AST. Reads it as `parseAdf` does, and throws what that throws. */
export function parseSpecAst(input: string): SpecDocument {
  const { version, sections } = parseAdf(input);
  const lines = normalizeInput(input);
  // parseAdf does not read a version line behind a byte order mark: it drops the line and takes 0.1. So the
  // document declares a version only when that is 0.1, as for findUnreadLines, which does not report such a line.
  const first = lines[0].replace(/^\uFEFF/, '');
  const marked = first !== lines[0];
  const declared = marked ? VERSION_RE.exec(first)?.[1].trim() === '0.1' : VERSION_RE.test(first);
  // parseAdf starts a section at each of these lines, and nowhere else
  const headers = lines.slice(declared ? 1 : 0).filter(line => SECTION_HEADER_RE.test(line));
  return {
    version: declared ? version : null,
    sections: sections.map((section, i) => toSpecSection(section, headers[i])),
  };
}

function toSpecSection(section: AdfSection, headerLine: string): SpecSection {
  const [, emoji, key, , text] = SECTION_HEADER_RE.exec(headerLine)!;
  const inline = text.trim();
  const header: SpecSectionHeader = {
    key,
    emoji: emoji ? /^\S+/.exec(headerLine)![0] : null,
    weight: section.weight ?? null,
    inline: inline || null,
  };
  const { content } = section;
  switch (content.type) {
    // The value is the header's text, a line break and the body
    case 'text': return { ...header, type: 'text', body: inline ? content.value.slice(inline.length + 1) : content.value };
    case 'list': return { ...header, type: 'list', body: content.items };
    case 'map': return { ...header, type: 'map', body: Object.fromEntries(content.entries.map(e => [e.key, e.value])) };
    case 'metric': return { ...header, type: 'metric', body: content.entries };
  }
}
