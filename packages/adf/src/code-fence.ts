/**
 * Markdown code fences: the one place that decides which lines are code.
 *
 * Follows CommonMark: a fence is three or more backticks or tildes, and only a
 * bare run of the same character, at least as long, closes it. A fence that is
 * never closed runs to the end. A fence that opens on a list-item line
 * (`- ```sh`), or indented four or more columns as it would be inside one, also
 * ends where the list item does.
 */

export interface CodeFence {
  /** Index of the opening line. */
  start: number;
  /** Where the code ends (exclusive): the closing line, if there is one. */
  bodyEnd: number;
  /** Where the fence ends (exclusive), closing line included. */
  end: number;
  /** Never closed: the fence runs to the end of the scanned lines. */
  open: boolean;
  /** The run of backticks or tildes that opened it. */
  marker: string;
  /** Text after the opening marker, trimmed: the language and anything after it. */
  info: string;
}

// The fence run may not give characters back (`(?!`)`): a shorter run can never
// match where the whole run failed, and backtracking through it is quadratic
// (a long run before a `\u2028` or a lone `\r`, which `.` does not match).
const OPEN_RE = /^(\s*)((?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}(?!`)|~{3,}(?!~))(.*)$/;
const CLOSE_RE = /^(\s*)(`{3,}|~{3,})\s*$/;

/** Width of leading text in columns, with tab stops of four. */
function columns(text: string): number {
  let n = 0;
  for (const ch of text) n = ch === '\t' ? n + 4 - (n % 4) : n + 1;
  return n;
}

/** The fences in `lines`, between `from` and `to`, in order. */
export function findCodeFences(lines: readonly string[], from = 0, to = lines.length): CodeFence[] {
  const fences: CodeFence[] = [];
  for (let i = from; i < to; i++) {
    const m = OPEN_RE.exec(lines[i].replace(/\r$/, ''));
    // A backtick fence's info string may not contain a backtick.
    if (!m || (m[3][0] === '`' && m[4].includes('`'))) continue;
    const [, indent, listMarker, marker, info] = m;
    const base = columns(indent + listMarker);
    // The column its list item's text starts at, or 0 for a fence outside a list.
    const container = listMarker ? base : base >= 4 ? 2 : 0;
    const closeAt = container > 0 ? base + 3 : 3;
    const fence: CodeFence = { start: i, bodyEnd: to, end: to, open: true, marker, info: info.trim() };
    for (let j = i + 1; j < to; j++) {
      const line = lines[j];
      const lead = columns(/^\s*/.exec(line)?.[0] ?? '');
      if (line.trim() !== '' && lead < container) {
        Object.assign(fence, { bodyEnd: j, end: j, open: false });
        break;
      }
      const c = CLOSE_RE.exec(line);
      if (c && lead <= closeAt && c[2][0] === marker[0] && c[2].length >= marker.length) {
        Object.assign(fence, { bodyEnd: j, end: j + 1, open: false });
        break;
      }
    }
    fences.push(fence);
    i = fence.end - 1;
  }
  return fences;
}

/**
 * mask[i]: line i is inside a code fence, fence lines included, reading from
 * line `from`. With `closedOnly`, a fence that is never closed does not
 * count, so a missing closing line cannot hide Charter's own markers further
 * down.
 */
export function codeFenceMask(lines: readonly string[], closedOnly = false, from = 0): boolean[] {
  const mask = new Array<boolean>(lines.length).fill(false);
  for (const fence of findCodeFences(lines, from)) {
    if (!(closedOnly && fence.open)) mask.fill(true, fence.start, fence.end);
  }
  return mask;
}
