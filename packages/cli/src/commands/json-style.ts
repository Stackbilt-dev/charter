/**
 * Re-serialize a JSON file in the formatting it already has.
 *
 * Charter adds a few keys to files it does not own (package.json). Writing them
 * back with `JSON.stringify(value, null, 2)` rewrites every line of a file that
 * is indented with tabs or four spaces, or checked out with CRLF. This keeps the
 * file's indentation, line endings and final newline, so the diff is the keys
 * Charter added and nothing else.
 */

export interface JsonStyle {
  /** The indent unit as written: a run of spaces or tabs; '' for a one-line file. */
  indent: string;
  eol: '\n' | '\r\n';
  /** What follows the closing brace: '' or the file's own trailing line endings. */
  tail: string;
}

/** The formatting of `raw`. Falls back to two spaces and LF where the text shows neither. */
export function detectJsonStyle(raw: string): JsonStyle {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const body = raw.replace(/[\r\n\t ]+$/, '');
  const tail = raw.slice(body.length).replace(/[\t ]/g, '');
  // The first indented line gives the unit: it is one level deep.
  const firstIndented = /\n([ \t]+)\S/.exec(body);
  const indent = firstIndented ? firstIndented[1] : body.includes('\n') ? '  ' : '';
  return { indent, eol, tail };
}

/** `value` as JSON text, formatted as `raw` is. */
export function stringifyLike(raw: string, value: unknown): string {
  const style = detectJsonStyle(raw);
  const text = JSON.stringify(value, null, style.indent);
  return (style.eol === '\n' ? text : text.replace(/\n/g, '\r\n')) + style.tail;
}
