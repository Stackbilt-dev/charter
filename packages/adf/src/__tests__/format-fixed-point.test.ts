/**
 * What formatAdf writes does not change when it is read back and written again
 * (#499), for a document built in memory as well as a parsed one, so a module
 * that adf patch, adf tidy or adf migrate wrote passes `adf fmt --check`.
 */

import { describe, expect, it } from 'vitest';
import { formatAdf } from '../formatter';
import { parseAdf } from '../parser';
import type { AdfContent, AdfDocument, AdfSection } from '../types';

const reformat = (text: string): string => formatAdf(parseAdf(text));
const context = (content: AdfContent, more: Partial<AdfSection> = {}): AdfDocument =>
  ({ version: '0.1', sections: [{ key: 'CONTEXT', decoration: null, content, ...more }] });
const list = (...items: string[]): AdfDocument => context({ type: 'list', items });

describe('formatAdf is a fixed point', () => {
  it.each<[string, AdfDocument, string]>([
    ['a code block with a blank line', list('First rule', '```sh\n  a\n\n  b\n  ```'), '  - First rule\n  - ```sh\n    a\n  \n    b\n    ```\n'],
    ['trailing whitespace', list('trail  \nmore\t'), '  - trail\n  more\n'],
    ['a nested bullet, which the parser reads as an item', list('a\n  - b'), '  - a\n  - b\n'],
    ['a list marker in an indented item', list('  - a'), '  - a\n'],
    ['a map value with leading whitespace', context({ type: 'map', entries: [{ key: 'A', value: '  x' }] }), '  A: x\n'],
  ])('for %s', (_name, doc, body) => {
    const once = formatAdf(doc);
    expect(once).toBe(`ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n${body}`);
    expect(reformat(once)).toBe(once);
  });

  it('for a lone \\r in the text after a header, which stays on one line', () => {
    const once = formatAdf(context({ type: 'list', items: ['x'] }, { inline: 'a\rb' }));
    expect(once).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT: a b\n  - x\n');
    expect(reformat(once)).toBe(once);
  });

  it('for a line break in a map key or a metric unit, whose later lines stay in the section', () => {
    for (const content of [
      { type: 'map', entries: [{ key: 'A\r\nB', value: 'x' }] },
      { type: 'map', entries: [{ key: 'A\rB', value: 'x' }] },
      { type: 'metric', entries: [{ key: 'loc', value: 1, ceiling: 2, unit: 'l\nM: 1' }] },
      { type: 'metric', entries: [{ key: 'loc', value: 1, ceiling: 2, unit: 'l\rM: 1' }] },
    ] satisfies AdfContent[]) {
      const once = formatAdf(context(content));
      expect(parseAdf(once).sections.map(s => s.key)).toEqual(['CONTEXT']);
      expect(reformat(once)).toBe(once);
    }
  });

  it.each(['loc: 1 / 2 [ ]', 'loc: 1000000000000000000000 / 2 [x]', 'loc: 0.0000001 / 2 [x]'])('for a parsed metric that is not written as one: %s', (metric) => {
    const once = reformat(`ADF: 0.1\n\nSIZES: as of today\n  ${metric}\n  total: 3 / 4 [x]\n`);
    expect(once).toContain('total: 3 / 4 [x]');
    expect(reformat(once)).toBe(once);
  });

  it('for a metric with a unit of spaces, which takes two rounds', () => {
    const once = formatAdf(context({ type: 'metric', entries: [{ key: 'loc', value: 1, ceiling: 2, unit: ' ' }] }));
    expect(reformat(once)).toBe(once);
  });

  it('for a section named ADF, which is not the version line', () => {
    const once = formatAdf({ version: '0.1', sections: [{ key: 'ADF', decoration: null, content: { type: 'text', value: '9.9' } }] });
    expect(once).toBe('ADF: 0.1\n\nADF: 9.9\n');
    expect(reformat(once)).toBe(once);
  });

  // Read back, part of each of these would be gone.
  it.each<[string, string, string | null, string]>([
    ['a key the parser cannot read', 'notes', null, 'notes:'],
    ['a key that reads back as another key', 'X\nY', null, 'X\nY:'],
    ['a header that reads back as several, the first with the same key', 'CONTEXT', 'CONTEXT:\nRULES: b\n\u{26A0}', 'CONTEXT:\nRULES: b\n\u{26A0} CONTEXT:'],
  ])('writes a section with %s as given', (_name, key, decoration, header) => {
    const doc: AdfDocument = { version: '0.1', sections: [{ key, decoration, content: { type: 'list', items: ['keep me'] } }] };
    expect(formatAdf(doc)).toBe(`ADF: 0.1\n\n${header}\n  - keep me\n`);
  });

  it('gives a section with an empty decoration the standard one, as it reads back', () => {
    const once = formatAdf(context({ type: 'list', items: ['x'] }, { decoration: '' }));
    expect(once).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - x\n');
    expect(reformat(once)).toBe(once);
  });

  it('does not change the document it is given', () => {
    const doc = list('a  \n  - b\n\nc');
    const before = JSON.stringify(doc);
    formatAdf(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe.each([['U+2028', '\u2028'], ['U+2029', '\u2029']])('%s inside a line', (_name, sep) => {
  it.each([
    ['a header with text', `\u{1F4CB} CONTEXT: x${sep}y\n`],
    ['a list item', `\u{1F4CB} CONTEXT:\n  - x${sep}y\n  - z\n`],
    ['a map value', `\u{1F9E0} STATE:\n  CURRENT: x${sep}y\n  NEXT: z\n`],
  ])('is kept in %s, and so is the section', (_what, section) => {
    const text = `ADF: 0.1\n\n\u{1F3AF} TASK: first\n\n${section}`;
    const doc = parseAdf(text);
    expect(doc.sections).toHaveLength(2);
    expect(JSON.stringify(doc.sections[1].content)).toContain(`x${sep}y`);
    expect(doc.sections[1].content.type).toBe(section.includes('- x') ? 'list' : section.includes('NEXT') ? 'map' : 'text');
    expect(reformat(text)).toBe(text);
  });
});

describe('property: formatAdf(parseAdf(formatAdf(doc))) is formatAdf(doc)', () => {
  let seed = 499;
  const rnd = (): number => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number): number => Math.floor(rnd() * n);
  const pick = <T>(a: readonly T[]): T => a[upTo(a.length)];
  const many = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
  const LINES = [
    'a', 'First rule', '- b', '  - c', '    - d', '-', '- ', '- - x', '--', 'KEY: v', '  KEY: v', 'KEY:', 'key: 1 / 2 [x]', '```sh', '```', '~~~',
    '  x', '    deep', '\ttab', '   three', '', '', '   ', 'trail  ', 'trail\t', '# h', 'CONTEXT: z', '\u{26A0}\u{FE0F} RULES:', '\u{1F4D0} RULES [advisory]: q',
    '| a | b |', '<!-- c -->', '\u00a0nb', 'x\u2028y', 'x\u2029', 'a\rb', 'a\r\nb', 'ADF: 0.1', '[load-bearing]:',
  ];
  const text = (n: number): string => many(1 + upTo(n), () => pick(LINES)).join('\n');
  const content = (): AdfContent => pick<() => AdfContent>([
    () => ({ type: 'text', value: text(5) }),
    () => ({ type: 'list', items: many(upTo(4), () => text(4)) }),
    () => ({ type: 'list', items: many(upTo(4), () => text(4)) }),
    () => ({ type: 'map', entries: many(upTo(4), () => ({ key: pick(['A', 'KEY', 'B_2']), value: text(3) })) }),
    () => ({ type: 'metric', entries: many(upTo(3), () => ({ key: pick(['m', 'loc_x']), value: pick([1, -2, 1.5]), ceiling: pick([3, 2.25]), unit: 'lines' })) }),
  ])();
  const section = (): AdfSection => ({
    key: pick(['CONTEXT', 'CONSTRAINTS', 'STATE', 'CUSTOM KEY', 'Z9', 'ADF']),
    decoration: pick([null, '\u{26A0}', '\u{26A0}\u{FE0F}', '\u{2699}\u{FE0F}', '\u{1F512}']),
    content: content(),
    ...(rnd() < 0.25 ? { weight: pick(['load-bearing', 'advisory'] as const) } : {}),
    ...(rnd() < 0.25 ? { inline: text(2) } : {}),
  });
  /** Every word, in no order, list markers aside: none may be lost. */
  const words = (value: string): string[] => (value.match(/[^\s:-][^\s]*/g) ?? []).sort();
  const textOf = ({ content: c, inline }: AdfSection): string => c.type === 'text' ? c.value
    : [inline ?? '', ...(c.type === 'list' ? c.items : c.type === 'map' ? c.entries.flatMap(e => [e.key, e.value]) : [])].join('\n');

  it('for random documents, and every section and word is kept', () => {
    const failures: string[] = [];
    let multiline = 0;
    for (let t = 0; t < 6000; t++) {
      const doc: AdfDocument = { version: '0.1', sections: many(1 + upTo(3), section) };
      const once = formatAdf(doc);
      const back = parseAdf(once);
      if (doc.sections.some(s => s.content.type === 'list' && s.content.items.some(i => i.trim().includes('\n')))) multiline++;
      const written = new Set(words(once.replace(/:(?=\s)/g, ' ')));
      const lost = doc.sections.flatMap(s => words(textOf(s).replace(/:(?=\s|$)/g, ' '))).filter(w => !written.has(w) && !written.has(w.replace(/:$/, '')));
      if (formatAdf(back) !== once || back.sections.length !== doc.sections.length || lost.length > 0) failures.push(JSON.stringify({ doc, lost }));
    }
    expect(failures.slice(0, 3)).toEqual([]);
    expect(multiline).toBeGreaterThan(1000);
  });
});

describe('parseAdf and formatAdf take linear time', () => {
  it('on many blank lines, in one run or one per item', () => {
    const start = Date.now();
    const run = formatAdf(context({ type: 'text', value: `a${'\n'.repeat(60_000)}b` }));
    const each = formatAdf(list(...Array.from({ length: 20_000 }, (_, i) => `rule ${i}\n\nmore`)));
    expect(parseAdf(run).sections).toHaveLength(1);
    expect(parseAdf(each).sections).toHaveLength(1);
    expect(Date.now() - start).toBeLessThan(5000); // was over 30 s
  });

  it('on a long run of U+FE0F in a decoration', () => {
    const start = Date.now();
    formatAdf(context({ type: 'list', items: ['x'] }, { decoration: `${'\u{FE0F}'.repeat(200_000)}x` }));
    expect(Date.now() - start).toBeLessThan(2000); // a regular expression took about 20 s
  });
});
