/**
 * The .adf formatter, the duplicate check and the markdown parser never lose
 * the user's text (#448): what tidy and migrate move into .ai/ survives every
 * later rewrite, and only an item already there word for word is dropped.
 */

import { describe, expect, it } from 'vitest';
import { formatAdf } from '../formatter';
import { parseAdf } from '../parser';
import { applyPatches } from '../patcher';
import { buildMigrationPlan, isDuplicateItem, isExactDuplicate } from '../content-classifier';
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
  ])('keeps a fenced block byte for byte: %s', (_name, fence) => {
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
    // The first rewrite only gives an empty line the section's indent; after that nothing changes.
    const once = reformat(text);
    expect(once).toBe(text.replace(/\n\n\n\n/, '\n  \n  \n  \n'));
    expect(reformat(once)).toBe(once);
    expect(reformat(text.replace(/\n/g, '\r\n'))).toBe(once);
  });

  it('still trims whitespace outside a fence, and keeps a fence that is never closed', () => {
    const text = 'ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  First line   \n  ```sh\n  <!-- open -->\n  | a |\n';
    expect(reformat(text)).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  First line\n  ```sh\n  <!-- open -->\n  | a |\n');
  });

  it('still collapses repeated list markers', () => {
    expect(reformat('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - - - Product\n')).toBe('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - Product\n');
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

  it('after adf patch or the MCP patch tool adds a bullet to a text section or a map', () => {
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

  it('leaves an item whose later lines are already indented as it was', () => {
    const item = '```sh\n    make deploy\n\n    ```';
    expect(doc([item])).toContain(`  - ${item}\n`);
  });
});

describe('parseAdf keeps the text after the colon', () => {
  it('as the first item when the body is a list', () => {
    const doc = parseAdf('ADF: 0.1\n\nIMPORTANT: run the suite.\n  - The build uses tsc.\n');
    expect(doc.sections[0].content).toEqual({ type: 'list', items: ['run the suite.', 'The build uses tsc.'] });
  });
});

// ============================================================================
// Duplicates: only the same text, whitespace aside
// ============================================================================

const code = (content: string, language = 'sh', fence?: string): MarkdownElement =>
  ({ type: 'code-block', content, language, block: content, ...(fence ? { fence } : {}) });
const rule = (content: string): MarkdownElement => ({ type: 'rule', content, strength: 'imperative' });

describe('isExactDuplicate', () => {
  it('ignores whitespace and nothing else', () => {
    expect(isExactDuplicate('Never push  to\n    main', ' Never push to main ')).toBe(true);
    expect(isExactDuplicate('```sh\nmake deploy\n```', '```sh\n    make deploy\n    ```')).toBe(true);
    expect(isExactDuplicate('wrangler deploy --env production', 'wrangler deploy --env production --minify')).toBe(false);
    expect(isExactDuplicate('Never push to main.', 'never push to main')).toBe(false);
    expect(isExactDuplicate('', '  ')).toBe(true);
  });

  it('compares code line for line: only line endings, fences and the list indent are ignored', () => {
    const item = (body: string, by = '    ') => `\`\`\`py\n${body.replace(/\n(?=.)/g, `\n${by}`).replace(/^/, by)}\n${by}\`\`\``;
    const py = 'if x:\n    deploy()\ncleanup()';
    expect(isExactDuplicate(item(py), `\`\`\`py\n${py}\n\`\`\``)).toBe(true);
    expect(isExactDuplicate(item(py, '  '), `\`\`\`py\r\n${py.replace(/\n/g, '\r\n')}\r\n\`\`\``)).toBe(true);
    expect(isExactDuplicate(item(py), '````py\nif x:\n    deploy()\ncleanup()\n````')).toBe(true);
    expect(isExactDuplicate(item(py), '```py\nif x:\n    deploy()\n    cleanup()\n```')).toBe(false);
    expect(isExactDuplicate('```make\n\tpnpm build\n```', '```make\n    pnpm build\n```')).toBe(false);
    expect(isExactDuplicate('```sh\necho "a  b"\n```', '```sh\necho "a b"\n```')).toBe(false);
    expect(isExactDuplicate('```sh\nmake deploy \n```', '```sh\nmake deploy\n```')).toBe(false);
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
    expect(decisions([code(`  ${flags}`), code(flags.replace(/ /g, '  ')), code(`${flags} `), code(`${flags}\n`)]))
      .toEqual(['MIGRATE', 'MIGRATE', 'MIGRATE', 'MIGRATE']);
  });

  it('finds an item inside a text section, but not a code line that only looks like one', () => {
    const doc = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  ```md\n  - Second\n  - Third\n  ```\n  - First\n');
    expect(doc.sections[0].content.type).toBe('text');
    const p = buildMigrationPlan([{ heading: 'Notes', elements: [rule('First'), rule('Second'), code('- Second\n- Third', 'md')] }], doc);
    expect(p.items.map(i => i.classification.decision)).toEqual(['STAY', 'MIGRATE', 'STAY']);
  });

  it('matches a code block by the fence it was written with', () => {
    const doc = parseAdf('ADF: 0.1\n\n\u{1F4CB} CONTEXT:\n  - ~~~yaml\n    PORT: 3000\n    ~~~\n  - Other\n');
    const p = buildMigrationPlan([{ heading: 'Notes', elements: [code('PORT: 3000', 'yaml', '~~~'), code('PORT: 3001', 'yaml', '~~~')] }], doc);
    expect(p.items.map(i => i.classification.decision)).toEqual(['STAY', 'MIGRATE']);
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
