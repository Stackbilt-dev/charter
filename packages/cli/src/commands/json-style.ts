/**
 * Re-serialize a JSON file in the formatting it already has.
 *
 * Charter adds a few keys to files it does not own (package.json). Writing them
 * back with `JSON.stringify(value, null, 2)` rewrites every line of a file that
 * is indented with tabs or four spaces, or checked out with CRLF. This keeps the
 * file's indent unit, its line endings (the majority, when mixed), its final
 * newline or lack of one, and a UTF-8 BOM.
 *
 * It is still a re-serialization, so what JSON.stringify decides is not kept:
 * an array or object written on one line is spread over several, spacing inside
 * a line and lines indented differently from the rest are normalized, and
 * escapes and numbers take their canonical form (`"\u00e9"` becomes `"é"`,
 * `1.0` becomes `1`). Of duplicate keys the last one stays.
 */

export interface JsonStyle {
  /** The indent unit as written: a run of spaces or tabs; '' for a one-line file. */
  indent: string;
  eol: '\n' | '\r\n';
  /** What follows the closing brace: '' or the file's own trailing line endings. */
  tail: string;
  /** True when the file starts with a UTF-8 byte order mark. */
  bom: boolean;
}

const BOM = '\uFEFF';

/** The JSON text of a file, without the byte order mark JSON.parse rejects. */
export function stripBom(raw: string): string {
  return raw.startsWith(BOM) ? raw.slice(1) : raw;
}

/** The formatting of `raw`. Falls back to two spaces and LF where the text shows neither. */
export function detectJsonStyle(raw: string): JsonStyle {
  const bom = raw.startsWith(BOM);
  // The majority decides: one stray CRLF in an LF file does not convert the file.
  const crlf = raw.split('\r\n').length - 1;
  const lf = raw.split('\n').length - 1 - crlf;
  const eol = crlf > lf ? '\r\n' : '\n';
  // Not `/\s+$/`: that is quadratic on a long run of spaces inside the file.
  const body = raw.trimEnd();
  const tail = raw.slice(body.length).replace(/[\t ]/g, '').replace(/\r?\n/g, eol);
  // The first indented line gives the unit: it is one level deep.
  const firstIndented = /\n([ \t]+)\S/.exec(body);
  const indent = firstIndented ? firstIndented[1] : body.includes('\n') ? '  ' : '';
  return { indent, eol, tail, bom };
}

/** `value` as JSON text, formatted as `raw` is. */
export function stringifyLike(raw: string, value: unknown): string {
  const style = detectJsonStyle(raw);
  const text = JSON.stringify(value, null, style.indent);
  return (style.bom ? BOM : '') + (style.eol === '\n' ? text : text.replace(/\n/g, '\r\n')) + style.tail;
}
