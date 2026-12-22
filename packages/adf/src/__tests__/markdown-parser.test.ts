import { describe, it, expect } from 'vitest';
import { parseMarkdownSections } from '../markdown-parser';

describe('parseMarkdownSections', () => {
  describe('table-block preservation (#51a)', () => {
    it('merges consecutive table rows into a single table-block element', () => {
      const md = `## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | /api/users | List users |
| POST | /api/users | Create user |

Some prose after the table.
`;
      const sections = parseMarkdownSections(md);
      const endpointSection = sections.find(s => s.heading === 'Endpoints');
      expect(endpointSection).toBeDefined();

      const tableBlocks = endpointSection!.elements.filter(e => e.type === 'table-block');
      expect(tableBlocks).toHaveLength(1);
      expect(tableBlocks[0].content).toContain('| Method | Path | Purpose |');
      expect(tableBlocks[0].content).toContain('|--------|------|---------|');
      expect(tableBlocks[0].content).toContain('| GET | /api/users | List users |');
      expect(tableBlocks[0].content).toContain('| POST | /api/users | Create user |');

      // Should NOT have individual table-row elements
      const tableRows = endpointSection!.elements.filter(e => e.type === 'table-row');
      expect(tableRows).toHaveLength(0);

      // Prose after table should still be present
      const proseElements = endpointSection!.elements.filter(e => e.type === 'prose');
      expect(proseElements.length).toBeGreaterThan(0);
      expect(proseElements[0].content).toContain('Some prose after the table.');
    });

    it('handles tables without separator rows', () => {
      const md = `## Data

| A | B |
| 1 | 2 |
`;
      const sections = parseMarkdownSections(md);
      const dataSection = sections.find(s => s.heading === 'Data');
      const tableBlocks = dataSection!.elements.filter(e => e.type === 'table-block');
      expect(tableBlocks).toHaveLength(1);
    });
  });

  describe('H3+ heading stripping (#51b)', () => {
    it('strips ### prefix and emits as prose', () => {
      const md = `## Design

### Extension Over Addition

Prefer extending an existing concept's domain over introducing a new concept.
`;
      const sections = parseMarkdownSections(md);
      const designSection = sections.find(s => s.heading === 'Design');
      expect(designSection).toBeDefined();

      // Should have prose elements, NOT contain "###"
      const allContent = designSection!.elements.map(e => e.content).join(' ');
      expect(allContent).toContain('Extension Over Addition');
      expect(allContent).not.toContain('###');
    });

    it('handles H4 headings as well', () => {
      const md = `## Stack

#### Database Layer

Uses SQLite for local persistence.
`;
      const sections = parseMarkdownSections(md);
      const stackSection = sections.find(s => s.heading === 'Stack');
      const allContent = stackSection!.elements.map(e => e.content).join(' ');
      expect(allContent).toContain('Database Layer');
      expect(allContent).not.toContain('####');
    });
  });

  describe('mixed content boundaries', () => {
    it('correctly transitions between table and non-table content', () => {
      const md = `## Reference

Some intro text.

| Key | Value |
|-----|-------|
| a   | 1     |

- Rule one
- Rule two
`;
      const sections = parseMarkdownSections(md);
      const refSection = sections.find(s => s.heading === 'Reference');
      expect(refSection).toBeDefined();

      const types = refSection!.elements.map(e => e.type);
      expect(types).toContain('prose');
      expect(types).toContain('table-block');
      expect(types).toContain('rule');
    });
  });

  describe('role of a prose element (#529)', () => {
  const roles = (body: string) => parseMarkdownSections(`## A\n${body}\n`)[0].elements.map(e => e.role);
  it.each([
    ['a heading over a deeper one', '### a\n\n#### b\ntext', ['parent', undefined]],
    ['headings of one level, or going up', '#### a\n#### b\n### c', [undefined, undefined, undefined]],
    ['a heading with text, then a deeper one', '### a\ntext\n#### b', [undefined, undefined]],
    ['a heading and a deeper one with an item between', '### a\n- x\n#### b', [undefined, undefined, undefined]],
    ['the wrapped lines of an item', '- x\n  y\n  z\n- w', [undefined, 'wrapped', undefined]],
    ['a paragraph after an item', '- x\n\ny', [undefined, undefined]],
    ['wrapped lines and a paragraph', '- x\n  y\n\nz', [undefined, undefined]],
  ])('%s', (_what, body, expected) => {
    expect(roles(body)).toEqual(expected);
  });
});

describe('parts of a prose element (#529)', () => {
    const parts = (md: string): Array<string[] | undefined> =>
      parseMarkdownSections(`## S\n\n${md}`)[0].elements.filter(e => e.type === 'prose').map(e => e.parts);

    it.each([
      ['a wrapped paragraph on one line', 'one\n  two \nthree', [['one two three']]],
      ['paragraphs apart', 'one\ntwo\n\nthree', [['one two', 'three']]],
      ['a heading apart from its text', '### Deploy\nrun it\nnow', [['Deploy', 'run it now']]],
      ['*, + and 1) items apart, with their wrapped lines', 'intro\n* a\n  more\n+ b\n1) c', [['intro', '* a more', '+ b', '1) c']]],
      ['quote lines apart', '> a\n> b\n\nafter', [['> a', '> b', 'after']]],
      ['indented code whole, with its nesting and blank lines', 'intro\nhere\n\n    a\n      b\n\n    c\n\nafter', [['intro here', 'a\n  b\n\nc', 'after']]],
      ['an indented line that only wraps a paragraph is no code', 'one\n    two', [['one two']]],
      ['text under a list item is no code', '- item\n\n    one\n    two', [['one two']]],
      ['code under a list item is code', '- item\n\n      a\n        b', [['a\n  b']]],
      ['a tab indents code', 'x\n\n\ta\n\t\tb', [['x', 'a\n\tb']]],
      ['code that dedents', 'x:\n\n    services:\n      web: x\n    volumes:\n      db: y', [['x:', 'services:\n  web: x\nvolumes:\n  db: y']]],
      ['code under a heading that starts like a list item', '### 1) Install\n\n    npm install\n    npm test', [['1) Install', 'npm install\nnpm test']]],
      ['a table without outer pipes, a row each', 'codes\nCode | Meaning\n--- | ---\n1 | bad\n2 | crash\n\nafter\nit', [['codes', 'Code | Meaning', '--- | ---', '1 | bad', '2 | crash', 'after it']]],
      ['a pipe in a paragraph is no table', 'a | b\nc | d', [['a | b c | d']]],
      ['hard line breaks', 'one  \ntwo\\\nthree\nfour', [['one', 'two\\', 'three four']]],
      ['# headings, rules and underlines', 'intro\n# Part Two\nmore\n***\nTitle\n-----\nbody\n===\nend', [['intro', '# Part Two', 'more', '***', 'Title', '-----', 'body', '===', 'end']]],
      ['a list line inside code leaves the lines after it code', 'Config:\n\n    jobs:\n      - run: x\n        name: y\n    other:\n      key: v', [['Config:', 'jobs:'], ['    name: y\nother:\n  key: v']]],
      ['code that opens with a list line', 'Config:\n\n    - run: x\n      name: y\n      with: z', [undefined, ['name: y\nwith: z']]],
      ['a list under a list item is no code', '- a\n\n    - b\n      wrapped\n      twice', [['wrapped twice']]],
      ['code after a list and a fence', '- item\n\n```\nx\n```\n\n    a:\n      b: 1\n    c: 2', [['a:\n  b: 1\nc: 2']]],
      ['code after a list and a table', '- item\n\n| x | y |\n\n    a:\n      b: 1\n    c: 2', [['a:\n  b: 1\nc: 2']]],
      ['none for one line', 'one', [undefined]],
    ])('%s', (_name, md, expected) => {
      expect(parts(md)).toEqual(expected);
    });

    it('leaves content as it was', () => {
      const [prose] = parseMarkdownSections('## S\n\n### H\none\n  two\n\nthree\n')[0].elements;
      expect(prose.content).toBe('H\none\n  two\nthree');
    });
  });
});
