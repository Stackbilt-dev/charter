/**
 * The .adf formatter, the duplicate check and the markdown parser never lose
 * the user's text (#448): what tidy and migrate move into .ai/ survives every
 * later rewrite, and only an item already there word for word is dropped.
 */

import { describe, expect, it } from 'vitest';
import { formatAdf } from '../formatter';
import { parseAdf } from '../parser';
import { applyPatches } from '../patcher';
import { buildMigrationPlan, exactDuplicateKey, isDuplicateItem, isExactDuplicate, sectionItemKeys } from '../content-classifier';
import { parseMarkdownSections } from '../markdown-parser';
import type { MarkdownElement } from '../markdown-parser';

const reformat = (text: string): string => formatAdf(parseAdf(text));

// ============================================================================
// Formatter: a text section keeps every line
// ============================================================================

describe('formatAdf keeps every line of a text section', () => {
  it('keeps HTML comments and table rows outside a fence', () => {
    const text = [
      'ADF: 0.1',
      '',
      '\u{1F4CB} CONTEXT:',
      '  Intro words <!-- inline note -->',
      '  <!-- standalone',
      '  comment over two lines -->',
      '  | col | val |',
      '  |-----|-----|',
      '  | x   | y   |',
      '',
    ].join('\n');
    expect(reformat(text)).toBe(text);
  });

  it.each([
    ['backticks', '```'],
    ['tildes', '~~~'],
    ['a longer fence', '````'],
  ])('keeps every line of a fenced block, trailing whitespace trimmed as before 3.0.0: %s', (_name, fence) => {
    const text = [
      'ADF: 0.1',
      '',
      '\u{1F4CB} CONTEXT:',
      '  - TypeScript monorepo',
      `  - ${fence}sh`,
      '    <!-- keep me -->',
      '    | a | b |',
      '    make deploy   ',
      '    \t indented with a tab',
      '      ',
      '',
      '',
      '',
      '    PORT: 3000',
      `    ${fence}`,
      '',
      '\u{26A0}\u{FE0F} CONSTRAINTS:',
      '  - No secrets in commits',
      '',
    ].join('\n');
    const doc = parseAdf(text);
    expect(doc.sections.find(s => s.key === 'CONTEXT')?.content.type).toBe('text');
    // The first rewrite trims line ends and gives an empty line the section's indent; after that nothing changes.
    const once = reformat(text);
    expect(once).toBe(text.replace('make deploy   ', 'make deploy').replace('\n      \n\n\n\n', '\n  \n  \n  \n  \n'));
    expect(reformat(once)).toBe(once);
    expect(reformat(text.replace(/\n/g, '\r\n'))).toBe(once);
  });

  it('trims whitespace at line ends, and keeps a fence that is never closed', () => {
    const text = 'ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  First line   \n  ```sh\n  <!-- open -->\n  | a |\n';
    expect(reformat(text)).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  First line\n  ```sh\n  <!-- open -->\n  | a |\n');
  });

  it('still collapses repeated list markers', () => {
    expect(reformat('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - - - Product\n')).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - Product\n');
  });

  // One adf fmt --write leaves a file adf fmt --check passes, whatever its fences (#448 reviews).
  it.each([
    ['a fence cut short by a less-indented line', 'ADF: 0.1\n\nNOTES:\n  Example:\n\t```sh\n  make build   \n  done\n\nSTATE:\n  CURRENT: x\n'],
    ['a fence that opens in one section and closes in another', 'ADF: 0.1\n\nNOTES:\n  Build:\n  ```sh\n  make build\n\nCONTEXT:\n  Example output:  \n  ```\n  ok\n  ```\n'],
    ['an open fence that pairs with a later closer once sections are sorted', 'ADF: 0.1\n\nZETA:\n  Run:\n  ```sh\n  make build  \n  ```\n\nCONTEXT:\n  Note\n  ```\n  open fence\n'],
    ['a fence that swallows a later section', 'ADF: 0.1\n\nZETA:\n  ```sh\n  make build  \n  ```\n\nCONTEXT:\n  Use ~~~ like this:\n  ~~~\n'],
    ['a fence indented four spaces', 'ADF: 0.1\n\nCONTEXT:\n    ```sh\n    make build  \n    ```\n'],
    ['a fence indented with a tab', 'ADF: 0.1\n\nCONTEXT:\n\t```sh\n\tmake build  \n\t```\n'],
    ['a tab opener under prose', 'ADF: 0.1\n\nCONTEXT:\n  Build:\n\t```sh\n\tmake build  \n\t```\n'],
    ['a tab opener over a table row', 'ADF: 0.1\n\nNOTES:\n\t```sh\n  | a | b |  \n    ```\n\ttext  \n'],
    ['a file already in canonical order', 'ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  Note\n  ```\n  open fence\n\nZETA:\n  Run:\n  ```sh\n  make build  \n  ```\n'],
    ['a fenced list item', 'ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - ```yaml\n    a: 1  \n    FOO: bar  \n    ```\n'],
  ])('trims %s on the first write, and the second changes nothing', (_name, text) => {
    const once = reformat(text);
    expect(once.split('\n').filter(l => l !== l.trimEnd() && l.trim() !== '')).toEqual([]);
    expect(reformat(once)).toBe(once);
  });
});

// ============================================================================
// Property: one adf fmt --write is a fixed point
// ============================================================================

describe('property: formatAdf(parseAdf(x)) is a fixed point', () => {
  // mulberry32: every bit of the state mixes in, so the picks do not fall into short cycles.
  let seed = 448;
  const rnd = (): number => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const indent = (): string => pick(['', ' ', '  ', '   ', '    ', '\t', '\t  ', '      ']);
  const fence = (): string => pick(['```', '~~~', '````']);
  const LINES: Array<() => string> = [
    () => `  - item ${pick(['', '  ', ' \t'])}`,
    () => `${indent()}continued ${pick(['', '   '])}`,
    () => `${indent()}${fence()}${pick(['', 'sh', ' py'])}`,
    () => `${indent()}- ${fence()}sh`,
    () => `${indent()}code   x  ${pick(['', ' ', '\t'])}`,
    () => `  KEY: value${pick(['', '  '])}`,
    () => '  m_x: 3 / 10 [lines]',
    () => `${indent()}<!-- note -->${pick(['', '  '])}`,
    () => `${indent()}| a | b |  `,
    () => pick(['', '  ', '\t']),
    () => 'plain at column 0  ',
    () => 'IMPORTANT: header-like',
    () => `  ${fence()}`,
  ];
  // Out of canonical order, so a fence that opens in one section and closes in another moves on a rewrite.
  const HEADERS = ['NOTES: inline', 'ZETA:', 'CONTEXT:', '\u{1F4CB} CONTEXT [advisory]:', 'STATE:', 'DEFAULT_LOAD: core.adf', 'CONSTRAINTS:'];

  it('for random sections with tabs, unclosed, cut-short and cross-section fences, and trailing spaces', () => {
    const failures: string[] = [];
    for (let t = 0; t < 3000; t++) {
      const parts = ['ADF: 0.1', ''];
      for (let s = 0; s < 1 + Math.floor(rnd() * 4); s++) {
        parts.push(pick(HEADERS));
        for (let i = 0; i < Math.floor(rnd() * 7); i++) parts.push(pick(LINES)());
        parts.push('');
      }
      const text = parts.join(rnd() < 0.3 ? '\r\n' : '\n');
      const once = reformat(text);
      if (reformat(once) !== once) failures.push(JSON.stringify(text));
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });
});

describe('formatAdf indents the later lines of a list item', () => {
  const doc = (items: string[]) => formatAdf({ version: '0.1', sections: [{ key: 'CONTEXT', decoration: null, content: { type: 'list', items } }] });

  it.each([
    ['WORD:', 'The repo is a pnpm workspace.\nIMPORTANT:'],
    ['KEY: value', 'The repo is a pnpm workspace.\nPORT: 3000'],
    ['ALLCAPS: text', 'Notes\nNEVER PUSH: to main on a Friday'],
    ['an emoji header', 'Notes\n\u{1F4CB} CONTEXT: more'],
    ['code at column 0', '```py\nif x:\n    deploy()\nRUN: now\n```'],
  ])('so a line like %s is not a section, through every later rewrite', (_name, item) => {
    const once = doc(['First', item, 'Last']);
    const parsed = parseAdf(once);
    expect(parsed.sections.map(s => s.key)).toEqual(['CONTEXT']);
    expect(parsed.sections[0].content).toEqual({ type: 'text', value: `- First\n- ${item}\n- Last` });
    expect(reformat(once)).toBe(once);
  });

  it('after adf patch adds a bullet to a text section or a map', () => {
    const text = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  The repo is a pnpm workspace.\n  IMPORTANT: run the full suite.\n\n\u{1F9E0} STATE:\n  CURRENT: Active\n');
    const patched = formatAdf(applyPatches(text, [
      { op: 'ADD_BULLET', section: 'CONTEXT', value: 'The build uses tsc.' },
      { op: 'ADD_BULLET', section: 'STATE', value: 'NEXT: ship\nBLOCKED: on review' },
    ]));
    expect(parseAdf(patched).sections.map(s => s.key)).toEqual(['CONTEXT', 'STATE']);
    for (const line of ['IMPORTANT: run the full suite.', 'The build uses tsc.', 'NEXT: ship', 'BLOCKED: on review']) {
      expect(reformat(patched)).toContain(line);
    }
    expect(reformat(patched)).toBe(patched);
  });

  it('always, so an item reads back exactly as written, indent and all', () => {
    for (const item of ['```sh\n    make deploy\n\n    ```', 'Run this:\n    if x:\n        deploy()\n    cleanup()', 'a\n  b\nc']) {
      const once = doc(['First', item]);
      // Every later line is two spaces in, a blank one too, as a text section writes it (#499)
      expect(once).toContain(`  - ${item.replace(/\n/g, '\n  ')}\n`);
      expect(parseAdf(once).sections[0].content).toEqual({ type: 'text', value: `- First\n- ${item}` });
      expect(reformat(once)).toBe(once);
    }
  });

  it('reads a lone \\r as a line break, as the parser does', () => {
    for (const value of ['note\rIMPORTANT: keep this', 'note\r\nIMPORTANT: keep this']) {
      const patched = formatAdf(applyPatches(parseAdf('ADF: 0.1\n\nCONTEXT:\n  - a\n'), [
        { op: 'ADD_BULLET', section: 'CONTEXT', value },
        { op: 'ADD_BULLET', section: 'CONTEXT', value: 'last' },
      ]));
      expect(patched).not.toContain('\r');
      expect(parseAdf(patched).sections.map(s => [s.key, s.content])).toEqual([['CONTEXT', { type: 'text', value: '- a\n- note\nIMPORTANT: keep this\n- last' }]]);
    }
    expect(formatAdf({ version: '0.1', sections: [{ key: 'CONTEXT', decoration: null, content: { type: 'text', value: 'a\rIMPORTANT: b' } }] }))
      .toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  a\n  IMPORTANT: b\n');
  });

  it('keeps a map value whose later line reads KEY: value, as an entry of its own', () => {
    const once = formatAdf({ version: '0.1', sections: [{ key: 'STATE', decoration: null, content: { type: 'map', entries: [{ key: 'NEXT', value: 'ship\nBLOCKED: on review' }] } }] });
    expect(parseAdf(once).sections[0].content).toEqual({ type: 'map', entries: [{ key: 'NEXT', value: 'ship' }, { key: 'BLOCKED', value: 'on review' }] });
  });
});

describe('parseAdf keeps the text after the colon of a list, map or metric', () => {
  it.each([
    ['a list', 'IMPORTANT: run the suite.\n  - The build uses tsc.\n', { type: 'list', items: ['The build uses tsc.'] }],
    ['a manifest list', '\u{1F4E6} DEFAULT_LOAD: always loaded\n  - core.adf\n', { type: 'list', items: ['core.adf'] }],
    ['a map', '\u{1F9E0} STATE: as of today\n  CURRENT: Active\n', { type: 'map', entries: [{ key: 'CURRENT', value: 'Active' }] }],
    ['a metric', '\u{1F4CA} METRICS: ceilings\n  loc: 10 / 20 [lines]\n', { type: 'metric', entries: [{ key: 'loc', value: 10, ceiling: 20, unit: 'lines' }] }],
  ])('beside %s, not in it', (_name, section, content) => {
    const text = `ADF: 0.1\n\n${section}`;
    const doc = parseAdf(text);
    expect(doc.sections[0].content).toEqual(content);
    expect(doc.sections[0].inline).toBe(section.split('\n')[0].split(': ').slice(1).join(': '));
    expect(formatAdf(doc)).toBe(text);
  });

  it('as text when the body is text, as before', () => {
    expect(parseAdf('ADF: 0.1\n\nNOTES: first\n  second\n').sections[0]).toEqual({ key: 'NOTES', decoration: null, content: { type: 'text', value: 'first\nsecond' } });
  });
});

// ============================================================================
// Duplicates: only the same text, whitespace aside
// ============================================================================

const code = (content: string, language = 'sh', fence?: string): MarkdownElement =>
  ({ type: 'code-block', content, language, block: content, ...(fence ? { fence } : {}) });
const rule = (content: string): MarkdownElement => ({ type: 'rule', content, strength: 'imperative' });

describe('isExactDuplicate', () => {
  it('ignores whitespace in one line of prose, outside code spans, and nothing else', () => {
    expect(isExactDuplicate('Never push  to\tmain ', ' Never push to main')).toBe(true);
    expect(isExactDuplicate('Run  `make  lint`  first', 'Run `make  lint` first')).toBe(true);
    expect(isExactDuplicate("Use `printf '%s  %s'`", "Use `printf '%s %s'`")).toBe(false);
    expect(isExactDuplicate('Use ``a `b`  c``', 'Use ``a `b` c``')).toBe(false);
    expect(isExactDuplicate('wrangler deploy --env production', 'wrangler deploy --env production --minify')).toBe(false);
    expect(isExactDuplicate('Never push to main.', 'never push to main')).toBe(false);
    expect(isExactDuplicate('', '  ')).toBe(true);
    expect(exactDuplicateKey('Never push  to main')).toBe('Never push to main');
  });

  it('keeps the indent of every later line of an item on more than one line', () => {
    const v1 = 'Run this:\n    if x:\n        deploy()\n    cleanup()';
    expect(isExactDuplicate(v1, `  ${v1.replace(/\n/g, '   \r\n')}  \n`)).toBe(true);
    expect(isExactDuplicate(v1, v1.replace('    cleanup', '        cleanup'))).toBe(false);
    expect(isExactDuplicate('Never push\nto main', 'Never push to main')).toBe(false);
    expect(isExactDuplicate('Never push\nto main', 'Never push\n  to main')).toBe(false);
  });

  it('compares code line for line: only line endings, line ends, fences and the list indent are ignored', () => {
    const item = (body: string, by = '  ') => `\`\`\`py\n${body.replace(/\n(?=.)/g, `\n${by}`).replace(/^/, by)}\n${by}\`\`\``;
    const py = 'if x:\n    deploy()\ncleanup()';
    expect(isExactDuplicate(item(py), `\`\`\`py\n${py}\n\`\`\``)).toBe(true);
    expect(isExactDuplicate(item(py), `\`\`\`py\r\n${py.replace(/\n/g, '\r\n')}\r\n\`\`\``)).toBe(true);
    expect(isExactDuplicate(item(py), '````py\nif x:\n    deploy()\ncleanup()\n````')).toBe(true);
    expect(isExactDuplicate(item(py), '```py\nif x:\n    deploy()\n    cleanup()\n```')).toBe(false);
    // Never more than the two spaces of `- `, even when the closing fence is indented further
    expect(isExactDuplicate(item(py, '    '), `\`\`\`py\n${py}\n\`\`\``)).toBe(false);
    expect(isExactDuplicate('```sh\n    make\n    ```', '```sh\nmake\n```')).toBe(false);
    expect(isExactDuplicate('```make\n\tpnpm build\n```', '```make\n    pnpm build\n```')).toBe(false);
    expect(isExactDuplicate('```sh\necho "a  b"\n```', '```sh\necho "a b"\n```')).toBe(false);
    // Line ends never count: parseAdf trims them.
    expect(isExactDuplicate('```sh\nmake deploy \n```', '```sh\nmake deploy\n```')).toBe(true);
    expect(isExactDuplicate('```sh\nmake\n```', '```bash\nmake\n```')).toBe(false);
    expect(isExactDuplicate('```sh\nmake\n```', 'make')).toBe(false);
  });

  it('isDuplicateItem still reports near-duplicates', () => {
    expect(isDuplicateItem('Never deploy the web app on a Friday afternoon to production',
      'Never deploy the web app on a Friday afternoon to staging')).toBe(true);
  });
});

describe('buildMigrationPlan drops only exact duplicates', () => {
  const flags = 'pnpm exec wrangler deploy --env production --name web-app --compatibility-date today';
  const existing = parseAdf([
    'ADF: 0.1',
    '',
    '\u{1F4CB} CONTEXT:',
    '  - TypeScript monorepo',
    '  - ```sh',
    `    ${flags}`,
    '    ```',
    '',
    '\u{26A0}\u{FE0F} CONSTRAINTS:',
    '  - Never deploy the web app on a Friday afternoon to production.',
    '',
  ].join('\n'));
  const plan = (elements: MarkdownElement[]) => buildMigrationPlan([{ heading: 'Deploys', elements }], existing);
  const decisions = (elements: MarkdownElement[]): string[] => plan(elements).items.map(i => i.classification.decision);

  it('moves a code block that differs by one flag, and a rule that differs by one word', () => {
    expect(decisions([code(`${flags} --minify`), rule('Never deploy the web app on a Friday afternoon to staging.')]))
      .toEqual(['MIGRATE', 'MIGRATE']);
  });

  it('still drops the same code block, and the same rule whitespace aside', () => {
    const items = plan([code(flags), rule('Never deploy the web app on a Friday  afternoon to production.')]).items;
    expect(items.map(i => i.classification.decision)).toEqual(['STAY', 'STAY']);
    expect(items.every(i => i.classification.reason === 'Already exists in ADF (deduplicated)')).toBe(true);
  });

  it('moves code that differs only in whitespace', () => {
    expect(decisions([code(`  ${flags}`), code(flags.replace(/ /g, '  ')), code(`${flags}\n`)]))
      .toEqual(['MIGRATE', 'MIGRATE', 'MIGRATE']);
    // Except at line ends, which parseAdf trims.
    expect(decisions([code(`${flags} `)])).toEqual(['STAY']);
  });

  it('finds an item inside a text section, but not a code line that only looks like one', () => {
    const doc = parseAdf('ADF: 0.1\n\n\u{26A0}\u{FE0F} CONSTRAINTS:\n  ```md\n  - Second\n  - Third\n  ```\n  - First\n');
    expect(doc.sections[0].content.type).toBe('text');
    const p = buildMigrationPlan([{ heading: 'Notes', elements: [rule('First'), rule('Second'), code('- Second\n- Third', 'md')] }], doc);
    expect(p.items.map(i => i.classification.decision)).toEqual(['STAY', 'MIGRATE', 'STAY']);
  });

  it('matches a code block by the fence it was written with', () => {
    const doc = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - ~~~yaml\n    PORT: 3000\n    ~~~\n  - Other\n');
    const p = buildMigrationPlan([{ heading: 'Notes', elements: [code('PORT: 3000', 'yaml', '~~~'), code('PORT: 3001', 'yaml', '~~~')] }], doc);
    expect(p.items.map(i => i.classification.decision)).toEqual(['STAY', 'MIGRATE']);
  });

  // 2.x tidy wrote code at column 0: the parser cannot tell how far its lines were indented.
  it('never counts code in the 2.x layout as a duplicate, whichever way the indents differ', () => {
    const old = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - ```py\ndef deploy():\n    run()\n  cleanup()\n```\n');
    for (const body of ['def deploy():\n  run()\ncleanup()', 'def deploy():\n    run()\n  cleanup()']) {
      expect(sectionItemKeys(old.sections[0])).not.toContain(exactDuplicateKey(`\`\`\`py\n${body}\n\`\`\``));
    }
    const p = buildMigrationPlan([{ heading: 'Deploy', elements: [
      code('def deploy():\n  run()\ncleanup()', 'py'),
      code('def deploy():\n    run()\n  cleanup()', 'py'),
    ] }], old);
    expect(p.items.map(i => i.classification.decision)).toEqual(['MIGRATE', 'MIGRATE']);
    // The layout written since 3.0.0 still finds its duplicate.
    const now = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - ```py\n    def deploy():\n        run()\n      cleanup()\n    ```\n  - Other\n');
    const q = buildMigrationPlan([{ heading: 'Deploy', elements: [code('def deploy():\n    run()\n  cleanup()', 'py')] }], now);
    expect(q.items.map(i => i.classification.decision)).toEqual(['STAY']);
  });
});

// ============================================================================
// Markdown parser: CRLF lists are lists
// ============================================================================

describe('parseMarkdownSections with CRLF', () => {
  it('reads each - line as a rule, as with LF', () => {
    const md = '## Deploys\n\n- On WSL, use foo.\n- Never deploy on a Friday afternoon.\n\nSome words.\n';
    const lf = parseMarkdownSections(md);
    expect(parseMarkdownSections(md.replace(/\n/g, '\r\n'))).toEqual(lf);
    expect(lf[0].elements.map(e => e.type)).toEqual(['rule', 'rule', 'prose']);
  });
});

describe('formatAdf writes header inline text on one line', () => {
  const withInline = (inline: string) =>
    formatAdf({
      version: '0.1',
      sections: [{ key: 'CONSTRAINTS', decoration: null, inline, content: { type: 'list', items: ['a'] } }],
    } as Parameters<typeof formatAdf>[0]);

  it('turns each run of whitespace holding a line break into one space', () => {
    expect(withInline(' always \r\n\n  loaded \n')).toContain('CONSTRAINTS: always loaded\n');
    expect(withInline('a  b\u2028\nc')).toContain('CONSTRAINTS: a  b c\n');
    expect(withInline(' \n \t ')).toContain('CONSTRAINTS:\n');
  });

  it('stays linear on a long run of spaces with no line break', () => {
    const start = Date.now();
    expect(withInline(`${' '.repeat(200_000)}x`)).toContain('CONSTRAINTS: x\n');
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

// #488: \s+(.*)$ backtracked quadratically when . could not reach the end of the line
// (U+2028, U+2029 or a carriage return inside it). A line holding U+2028 or U+2029 is a
// heading or a list item like any other, as parseAdf reads them as text (#499); a lone
// carriage return is a line break, as parseAdf reads it.
describe('markdown headings and list items stay linear (#488)', () => {
  const quick = (fn: () => void) => {
    const start = Date.now();
    fn();
    expect(Date.now() - start).toBeLessThan(1000);
  };
  const spaces = ' '.repeat(100_000);
  const elements = (md: string): MarkdownElement[] => parseMarkdownSections(md).flatMap(s => s.elements);

  it.each([['U+2028', '\u2028'], ['U+2029', '\u2029'], ['a carriage return', '\r']])('a long run of spaces, then %s inside the line', (_name, ch) => {
    for (const lead of ['### ', '- ', '1. ']) {
      quick(() => parseMarkdownSections(`## A\n${lead}${spaces}a${ch}b\n`));
    }
  });

  it('a heading or list item holding U+2028 or U+2029 is read as one, with its text intact', () => {
    expect(elements('## A\n### Deploy\u2028notes\n')).toEqual([{ type: 'prose', content: 'Deploy\u2028notes' }]);
    expect(elements('## A\n- use pnpm\u2028always\n')).toMatchObject([{ type: 'rule', content: 'use pnpm\u2028always' }]);
    expect(elements('## A\n1. tag\u2029publish\n')).toMatchObject([{ type: 'rule', content: 'tag\u2029publish' }]);
  });

  // parseAdf reads a lone carriage return as a line break; so does this parser, so a
  // list that adf migrate writes reads back as a list. CRLF is one line break, as before.
  it('a carriage return inside a line breaks it, as parseAdf reads it', () => {
    expect(elements('## A\n- keep inner\rCR text\n')).toMatchObject([
      { type: 'rule', content: 'keep inner' },
      { type: 'prose', content: 'CR text' },
    ]);
    expect(elements('## A\n### Deploy\rnotes\n')).toEqual([{ type: 'prose', content: 'Deploy\nnotes', parts: ['Deploy', 'notes'] }]);
    expect(elements('## A\n- a\r\n- b\r\r\n1. c\r\n')).toMatchObject([
      { type: 'rule', content: 'a' },
      { type: 'rule', content: 'b' },
      { type: 'rule', content: 'c' },
    ]);
    expect(JSON.stringify(elements('## A\n- x\ry\r\n- z\r'))).not.toContain('\\r');
  });
});

describe('fence and code-span reading stays linear', () => {
  const quick = (fn: () => void) => {
    const start = Date.now();
    fn();
    expect(Date.now() - start).toBeLessThan(1000);
  };
  const run = '`'.repeat(200_000);

  it('a long fence run that cannot open a fence', () => {
    quick(() => expect(exactDuplicateKey(`${run}\u2028`)).not.toContain('\u0000code'));
    quick(() => parseMarkdownSections(`# T\n${run}\rx\n`));
    quick(() => parseMarkdownSections(`# T\n${'~'.repeat(200_000)}\rx\n`));
  });

  it('a long backtick run with no closer', () => {
    quick(() => exactDuplicateKey(`a ${'`'.repeat(100_000)}${'x'.repeat(100_000)}`));
    quick(() => exactDuplicateKey(`a ${'`'.repeat(100_000)}${' '.repeat(100_000)}`));
  });

  it('reads code spans as CommonMark does', () => {
    expect(exactDuplicateKey('a   `x  y`   b')).toBe('a `x  y` b');
    expect(exactDuplicateKey('a ``x ` y``  b')).toBe('a ``x ` y`` b');
    // No run of the same length closes it, so it is text.
    expect(exactDuplicateKey('a ``x  y`  b')).toBe('a ``x y` b');
    expect(exactDuplicateKey("`printf '%s  %s'`")).not.toBe(exactDuplicateKey("`printf '%s %s'`"));
  });
});

it('sectionItemKeys has a key for each KEY: value row, and none for a metric (#541)', () => {
  const [map, metric] = parseAdf('ADF: 0.1\n\nCONTEXT:\n  OWNER: ann\n  TEAM: core\n\nMETRICS:\n  a_loc: 1 / 2 [lines]\n').sections;
  expect(sectionItemKeys(map)).toEqual(['OWNER: ann', 'TEAM: core'].map(exactDuplicateKey));
  expect(sectionItemKeys(metric)).toEqual([]);
});
