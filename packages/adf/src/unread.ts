/**
 * Lines `parseAdf` does not read as their author meant (#552): text it leaves
 * out, and headers it takes for text. The parser itself stays tolerant.
 */

import { findCodeFences } from './code-fence';
import { METRIC_ENTRY_RE, SECTION_HEADER_RE, VERSION_RE, normalizeInput } from './parser';
import { CANONICAL_KEY_ORDER, STANDARD_DECORATIONS } from './types';

export interface UnreadLine {
  /** 1-based. */
  line: number;
  /** The line, without the whitespace at its end. */
  text: string;
  /**
   * `dropped`: above the first section, so it is not in the document at all.
   * `absorbed`: looks like a section header, but is text of `section`, and so is what follows it.
   */
  kind: 'dropped' | 'absorbed';
  /** For `absorbed`: the section that holds the line. */
  section?: string;
  /** For a line that looks like a header: one that the parser reads, when there is one. */
  suggestion?: string;
}

// METRICS has no decoration and no place in the canonical order, but Charter does read it
const KNOWN_KEYS = new Set([...CANONICAL_KEY_ORDER, ...Object.keys(STANDARD_DECORATIONS), 'METRICS']);

/** A header is short: up to its colon, or to the end of the line without one. This also bounds the patterns below. */
const MAX_HEAD = 120;

/** The lines of `input` that `parseAdf` drops, and those that look like a header but are read as text. */
export function findUnreadLines(input: string): UnreadLine[] {
  const lines = normalizeInput(input);
  const code = new Set<number>();
  for (const fence of findCodeFences(lines)) {
    for (let i = fence.start; i < fence.end; i++) code.add(i);
  }

  const found: UnreadLine[] = [];
  let section: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    // A byte order mark hides the first line from the parser
    const visible = i === 0 ? text.replace(/^\uFEFF/, '') : text;
    const version = i === 0 ? VERSION_RE.exec(visible)?.[1].trim() : undefined;
    // Behind a mark, only the version that a rewrite adds again is no loss
    if (text.trim() === '' || (version !== undefined && (visible === text || version === '0.1'))) continue;
    // In code too, as the parser reads it
    const header = SECTION_HEADER_RE.exec(text);
    if (header) {
      section = header[2];
      continue;
    }
    const like = code.has(i) || version !== undefined ? undefined
      : SECTION_HEADER_RE.test(visible) ? { suggestion: visible }
      : headerLike(visible);
    const suggestion = like?.suggestion ? { suggestion: like.suggestion } : {};
    if (section === undefined) found.push({ line: i + 1, text, kind: 'dropped', ...suggestion });
    else if (like) found.push({ line: i + 1, text, kind: 'absorbed', section, ...suggestion });
  }
  return found;
}

/** Whether a line that is no header was probably meant as one. An indented line, a list item, a table row, a quote, a comment and a metric were not. */
function headerLike(line: string): { suggestion?: string } | undefined {
  if (/^(?:\s|[-*+]\s|[|>]|<!--)/.test(line) || METRIC_ENTRY_RE.test(line)) return undefined;
  const colon = line.search(/[:\uFF1A]/);
  const head = colon < 0 ? line : line.slice(0, colon);
  if (head.length > MAX_HEAD) return undefined;

  const mark = /^[^\p{L}\p{N}[(]*/u.exec(head)![0];
  // `KEY`: text and ~~KEY~~: inline code and struck text are not headers
  if (/[`~]/.test(mark)) return undefined;
  const notes: string[] = [];
  const name = head.slice(mark.length)
    .replace(/\[[^\][]*\]|\([^()]*\)/g, note => {
      notes.push(note);
      return ' ';
    })
    .replace(/[\s*_]+$/, '');
  if (!/^[\p{L}\p{N}_ \t-]+$/u.test(name)) return undefined;

  const key = name.toUpperCase().trim().replace(/[ \t]+-+[ \t]+/g, ' ').replace(/-/g, '_').replace(/[ \t]+/g, ' ');
  // Emphasis opened before the key can close after the colon, as in `**KEY:** text`, or at the end of the line
  const opened = (mark.match(/[*_]+/g) ?? []).join('');
  const closing = [...opened].reverse().join('');
  const closed = /[*_]*$/.exec(head.trimEnd())![0];
  const open = closing.startsWith(closed) ? closing.slice(closed.length) : '';
  const value = colon < 0 ? '' : line.slice(colon + 1).trim();
  const atEnd = open !== '' && !value.startsWith(open) && value.endsWith(open) && !value.slice(0, -1).includes(open);
  const rest = (open && value.startsWith(open) ? value.slice(open.length) : atEnd ? value.slice(0, -open.length) : value).trim();
  const capitals = name === name.toUpperCase() && /\p{Lu}{2}/u.test(name);
  const marked = mark.trim() !== '';
  const meant = KNOWN_KEYS.has(key.replace(/ /g, '_'))
    ? (colon >= 0 && (capitals || marked || rest === '' || notes.length > 0)) || notes.length > 0 || marked || capitals
    // `**IMPORTANT**: text` and `## API` are ordinary Markdown in a text section
    : capitals && !(mark.startsWith('*') && rest !== '') && !mark.startsWith('#')
      && (colon >= 0 || (marked && notes.length > 0) || notes.some(note => note.startsWith('[')));
  if (!meant) return undefined;
  // A link would break, and `dist/**` at the end can be a path or closing emphasis
  if (head.includes('](') || (atEnd && rest.endsWith('/'))) return {};

  const weight = notes.map(note => /^[[(]\s*(load[\s_-]?bearing|advisory)\s*[\])]$/i.exec(note)?.[1].toLowerCase()).find(Boolean);
  const tag = weight ? (weight === 'advisory' ? ' [advisory]' : ' [load-bearing]') : '';
  // What the brackets hold stays, as text on the header line
  const kept = notes.filter(note => !/^[[(]\s*(?:load[\s_-]?bearing|advisory)\s*[\])]$/i.test(note));
  const suggestion = [`${KNOWN_KEYS.has(key.replace(/ /g, '_')) ? key.replace(/ /g, '_') : key}${tag}:`, ...kept, ...(rest ? [rest] : [])].join(' ');
  return SECTION_HEADER_RE.test(suggestion) ? { suggestion } : {};
}
