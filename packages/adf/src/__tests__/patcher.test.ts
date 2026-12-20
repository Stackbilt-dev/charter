import { describe, it, expect } from 'vitest';
import { formatAdf } from '../formatter';
import { parseAdf } from '../parser';
import { applyPatches } from '../patcher';
import type { AdfDocument, PatchOperation } from '../types';

function makeDoc(): AdfDocument {
  return {
    version: '0.1',
    sections: [
      {
        key: 'CONSTRAINTS',
        decoration: null,
        content: { type: 'list', items: ['No deps', 'Stay fast'] },
      },
      {
        key: 'STATE',
        decoration: null,
        content: {
          type: 'map',
          entries: [
            { key: 'CURRENT', value: 'Working' },
            { key: 'NEXT', value: 'Deploy' },
          ],
        },
      },
      {
        key: 'TASK',
        decoration: '\u{1F3AF}',
        content: { type: 'text', value: 'Build feature' },
      },
    ],
  };
}

function makeMetricDoc(): AdfDocument {
  return {
    version: '0.1',
    sections: [
      {
        key: 'METRICS',
        decoration: null,
        content: {
          type: 'metric',
          entries: [
            { key: 'entry_loc', value: 142, ceiling: 200, unit: 'lines' },
            { key: 'total_loc', value: 312, ceiling: 400, unit: 'lines' },
          ],
        },
      },
    ],
  };
}

describe('applyPatches', () => {
  it('ADD_BULLET: appends item to list section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'ADD_BULLET', section: 'CONSTRAINTS', value: 'No side effects' },
    ]);
    const sec = result.sections.find(s => s.key === 'CONSTRAINTS')!;
    expect(sec.content.type === 'list' && sec.content.items).toEqual([
      'No deps',
      'Stay fast',
      'No side effects',
    ]);
  });

  it('ADD_BULLET: appends entry to map section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'ADD_BULLET', section: 'STATE', value: 'BLOCKED: Waiting on review' },
    ]);
    const sec = result.sections.find(s => s.key === 'STATE')!;
    expect(sec.content.type === 'map' && sec.content.entries).toHaveLength(3);
  });

  it('REPLACE_BULLET: replaces item in list section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'REPLACE_BULLET', section: 'CONSTRAINTS', index: 0, value: 'Minimal deps' },
    ]);
    const sec = result.sections.find(s => s.key === 'CONSTRAINTS')!;
    expect(sec.content.type === 'list' && sec.content.items[0]).toBe('Minimal deps');
  });

  it('REPLACE_BULLET: replaces entry in map section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'REPLACE_BULLET', section: 'STATE', index: 1, value: 'NEXT: Ship it' },
    ]);
    const sec = result.sections.find(s => s.key === 'STATE')!;
    if (sec.content.type === 'map') {
      expect(sec.content.entries[1]).toEqual({ key: 'NEXT', value: 'Ship it' });
    }
  });

  it('REMOVE_BULLET: removes item from list section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'REMOVE_BULLET', section: 'CONSTRAINTS', index: 0 },
    ]);
    const sec = result.sections.find(s => s.key === 'CONSTRAINTS')!;
    expect(sec.content.type === 'list' && sec.content.items).toEqual(['Stay fast']);
  });

  it('REMOVE_BULLET: removes entry from map section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'REMOVE_BULLET', section: 'STATE', index: 0 },
    ]);
    const sec = result.sections.find(s => s.key === 'STATE')!;
    expect(sec.content.type === 'map' && sec.content.entries).toHaveLength(1);
  });

  it('ADD_SECTION: adds a new section', () => {
    const result = applyPatches(makeDoc(), [
      {
        op: 'ADD_SECTION',
        key: 'RISKS',
        content: { type: 'list', items: ['Data loss'] },
      },
    ]);
    expect(result.sections.find(s => s.key === 'RISKS')).toBeDefined();
  });

  it('ADD_SECTION: throws on duplicate section', () => {
    expect(() =>
      applyPatches(makeDoc(), [
        {
          op: 'ADD_SECTION',
          key: 'TASK',
          content: { type: 'text', value: 'Dup' },
        },
      ])
    ).toThrow('already exists');
  });

  // --- A header parseAdf cannot read back loses the section on the next rewrite (#519) ---

  const addSection = (key: string, decoration?: string | null): AdfDocument =>
    applyPatches(makeDoc(), [{ op: 'ADD_SECTION', key, decoration, content: { type: 'list', items: ['x'] } }]);

  it.each([
    'notes', 'SET-UP', '2FA', 'SETUP & RUN', '_SETUP', '\u00C9TAT', '', ' SETUP', 'SETUP ', 'SETUP:', 'SETUP: X', 'SETUP [advisory]', 'SETUP\nX', 'a\nSETUP',
  ])('ADD_SECTION: rejects the key %j', (key) => {
    expect(() => addSection(key)).toThrow(`Patch error [ADD_SECTION]: Key ${JSON.stringify(key)} cannot be read back`);
    // The key is at fault, whatever the decoration
    expect(() => addSection(key, '\u2192')).toThrow(`Key ${JSON.stringify(key)} cannot`);
  });

  it('ADD_SECTION: points a weight in the key to the weight field', () => {
    expect(() => addSection('SETUP [advisory]')).toThrow('give a weight in the op\'s "weight" field');
  });

  it.each([
    ['a keycap', '1\uFE0F\u20E3'],
    ['a flag', '\u{1F1E8}\u{1F1E6}'],
    ['a skin tone', '\u{1F44D}\u{1F3FD}'],
    ['joined parts', '\u{1F468}\u200D\u{1F4BB}'],
    ['an arrow', '\u2192'],
    ['a star', '\u2605'],
    ['two emoji', '\u{1F4CB}\u{1F4CB}'],
    ['a word', 'MY'],
    ['an emoji and a word', '\u{1F4CB} MY'],
    ['a space before the emoji', ' \u{1F4CB}'],
    ['a line of text before the emoji', 'text\n\u{1F4CB}'],
    ['a line break', '\n'],
    ['a whole header before it', '\u{1F4CB} SETUP:\n\u{1F4CB}'],
  ])('ADD_SECTION: rejects a decoration with %s', (_name, decoration) => {
    expect(() => addSection('SETUP', decoration)).toThrow(
      `Patch error [ADD_SECTION]: Decoration ${JSON.stringify(decoration)} of section "SETUP" cannot be read back`
    );
  });

  it.each<[string, string | null | undefined]>([
    ['SETUP', undefined], ['SETUP', null], ['SETUP', ''], ['SETUP NOTES', null], ['STEP 2', null], ['X_1', null],
    ['CONTEXT', null], ['CONTEXT', ''],
    ['SETUP', '\u{1F4CB}'], ['SETUP', '\u{1F4CB} '], ['SETUP', '\u2699'], ['SETUP', '\u2699\uFE0F'], ['RISKS', '\u26A0\uFE0F'],
  ])('ADD_SECTION: accepts the key %j with the decoration %j, which reads back', (key, decoration) => {
    const sections = parseAdf(formatAdf(addSection(key, decoration))).sections;
    expect(sections.find(s => s.key === key)?.content).toEqual({ type: 'list', items: ['x'] });
    expect(sections).toHaveLength(makeDoc().sections.length + 1);
  });

  it('REPLACE_SECTION: replaces section content', () => {
    const result = applyPatches(makeDoc(), [
      {
        op: 'REPLACE_SECTION',
        key: 'TASK',
        content: { type: 'text', value: 'New task' },
      },
    ]);
    const sec = result.sections.find(s => s.key === 'TASK')!;
    expect(sec.content).toEqual({ type: 'text', value: 'New task' });
  });

  it('REMOVE_SECTION: removes a section', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'REMOVE_SECTION', key: 'TASK' },
    ]);
    expect(result.sections.find(s => s.key === 'TASK')).toBeUndefined();
  });

  it('throws when section not found', () => {
    expect(() =>
      applyPatches(makeDoc(), [
        { op: 'ADD_BULLET', section: 'NOPE', value: 'x' },
      ])
    ).toThrow('not found');
  });

  it('throws on index out of bounds', () => {
    expect(() =>
      applyPatches(makeDoc(), [
        { op: 'REPLACE_BULLET', section: 'CONSTRAINTS', index: 99, value: 'x' },
      ])
    ).toThrow('out of bounds');
  });

  it('does not mutate the original document', () => {
    const original = makeDoc();
    const origJson = JSON.stringify(original);
    applyPatches(original, [
      { op: 'ADD_BULLET', section: 'CONSTRAINTS', value: 'Mutate check' },
    ]);
    expect(JSON.stringify(original)).toBe(origJson);
  });

  it('applies multiple ops sequentially', () => {
    const ops: PatchOperation[] = [
      { op: 'ADD_BULLET', section: 'CONSTRAINTS', value: 'Third' },
      { op: 'REMOVE_BULLET', section: 'CONSTRAINTS', index: 0 },
    ];
    const result = applyPatches(makeDoc(), ops);
    const sec = result.sections.find(s => s.key === 'CONSTRAINTS')!;
    expect(sec.content.type === 'list' && sec.content.items).toEqual(['Stay fast', 'Third']);
  });

  // --- UPDATE_METRIC ---

  it('UPDATE_METRIC: updates metric value, preserves ceiling and unit', () => {
    const result = applyPatches(makeMetricDoc(), [
      { op: 'UPDATE_METRIC', section: 'METRICS', key: 'entry_loc', value: 156 },
    ]);
    const sec = result.sections.find(s => s.key === 'METRICS')!;
    if (sec.content.type === 'metric') {
      expect(sec.content.entries[0]).toEqual({
        key: 'entry_loc', value: 156, ceiling: 200, unit: 'lines',
      });
      // second entry unchanged
      expect(sec.content.entries[1]).toEqual({
        key: 'total_loc', value: 312, ceiling: 400, unit: 'lines',
      });
    }
  });

  it('UPDATE_METRIC: does not mutate original', () => {
    const original = makeMetricDoc();
    const origJson = JSON.stringify(original);
    applyPatches(original, [
      { op: 'UPDATE_METRIC', section: 'METRICS', key: 'entry_loc', value: 999 },
    ]);
    expect(JSON.stringify(original)).toBe(origJson);
  });

  it('UPDATE_METRIC: throws on non-metric section', () => {
    expect(() =>
      applyPatches(makeDoc(), [
        { op: 'UPDATE_METRIC', section: 'CONSTRAINTS', key: 'x', value: 1 },
      ])
    ).toThrow('must be metric');
  });

  it('UPDATE_METRIC: throws when metric key not found', () => {
    expect(() =>
      applyPatches(makeMetricDoc(), [
        { op: 'UPDATE_METRIC', section: 'METRICS', key: 'nonexistent', value: 1 },
      ])
    ).toThrow('not found');
  });

  it('UPDATE_METRIC: throws when section not found', () => {
    expect(() =>
      applyPatches(makeMetricDoc(), [
        { op: 'UPDATE_METRIC', section: 'NOPE', key: 'entry_loc', value: 1 },
      ])
    ).toThrow('not found');
  });

  // --- Weight in ADD_SECTION ---

  // --- ADD_BULLET on text section (F3 fix) ---

  it('ADD_BULLET: converts text section to list and appends', () => {
    const result = applyPatches(makeDoc(), [
      { op: 'ADD_BULLET', section: 'TASK', value: 'New item' },
    ]);
    const sec = result.sections.find(s => s.key === 'TASK')!;
    expect(sec.content.type).toBe('list');
    if (sec.content.type === 'list') {
      expect(sec.content.items).toEqual(['Build feature', 'New item']);
    }
  });

  it('ADD_BULLET: converts empty text section to list', () => {
    const doc: AdfDocument = {
      version: '0.1',
      sections: [
        { key: 'CONTEXT', decoration: null, content: { type: 'text', value: '' } },
      ],
    };
    const result = applyPatches(doc, [
      { op: 'ADD_BULLET', section: 'CONTEXT', value: 'First item' },
    ]);
    const sec = result.sections.find(s => s.key === 'CONTEXT')!;
    expect(sec.content.type).toBe('list');
    if (sec.content.type === 'list') {
      expect(sec.content.items).toEqual(['First item']);
    }
  });

  // --- Weight in ADD_SECTION ---

  it('ADD_SECTION: preserves weight annotation', () => {
    const result = applyPatches(makeDoc(), [
      {
        op: 'ADD_SECTION',
        key: 'METRICS',
        content: {
          type: 'metric',
          entries: [{ key: 'loc', value: 100, ceiling: 200, unit: 'lines' }],
        },
        weight: 'load-bearing',
      },
    ]);
    const sec = result.sections.find(s => s.key === 'METRICS')!;
    expect(sec.weight).toBe('load-bearing');
  });
});
