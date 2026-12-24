import { describe, it, expect } from 'vitest';
import { mergeDocuments, estimateTokens } from '../merger';
import { formatAdf } from '../formatter';
import { parseAdf } from '../parser';
import type { AdfDocument } from '../types';

describe('mergeDocuments', () => {
  it('merges list sections by concatenating items', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['Rule A'] } }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['Rule B'] } }],
    };
    const merged = mergeDocuments([doc1, doc2]);
    const rules = merged.sections.find(s => s.key === 'RULES');
    expect(rules).toBeDefined();
    expect(rules!.content).toEqual({ type: 'list', items: ['Rule A', 'Rule B'] });
  });

  it('merges map sections by concatenating entries', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'STATE', decoration: null, content: { type: 'map', entries: [{ key: 'A', value: '1' }] } }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'STATE', decoration: null, content: { type: 'map', entries: [{ key: 'B', value: '2' }] } }],
    };
    const merged = mergeDocuments([doc1, doc2]);
    const state = merged.sections.find(s => s.key === 'STATE');
    expect(state!.content).toEqual({ type: 'map', entries: [{ key: 'A', value: '1' }, { key: 'B', value: '2' }] });
  });

  it('merges text sections by joining with newline', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'ROLE', decoration: null, content: { type: 'text', value: 'Part 1' } }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'ROLE', decoration: null, content: { type: 'text', value: 'Part 2' } }],
    };
    const merged = mergeDocuments([doc1, doc2]);
    const role = merged.sections.find(s => s.key === 'ROLE');
    expect(role!.content).toEqual({ type: 'text', value: 'Part 1\nPart 2' });
  });

  it('merges metric sections by concatenating entries', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'METRICS', decoration: null, content: { type: 'metric', entries: [{ key: 'loc', value: 100, ceiling: 200, unit: 'lines' }] } }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'METRICS', decoration: null, content: { type: 'metric', entries: [{ key: 'fns', value: 10, ceiling: 20, unit: 'count' }] } }],
    };
    const merged = mergeDocuments([doc1, doc2]);
    const metrics = merged.sections.find(s => s.key === 'METRICS');
    expect(metrics!.content.type).toBe('metric');
    if (metrics!.content.type === 'metric') {
      expect(metrics!.content.entries).toHaveLength(2);
    }
  });

  it('promotes weight to load-bearing when either source is load-bearing', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['A'] }, weight: 'advisory' }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['B'] }, weight: 'load-bearing' }],
    };
    const merged = mergeDocuments([doc1, doc2]);
    expect(merged.sections[0].weight).toBe('load-bearing');
  });

  it('does not mutate input documents', () => {
    const doc1: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['A'] } }],
    };
    const doc2: AdfDocument = {
      version: '0.1',
      sections: [{ key: 'RULES', decoration: null, content: { type: 'list', items: ['B'] } }],
    };
    mergeDocuments([doc1, doc2]);
    expect(doc1.sections[0].content).toEqual({ type: 'list', items: ['A'] });
  });
});

describe('mergeDocuments: one section name in different forms (#546)', () => {
  const FORMS = {
    list: '\n  - from a list\n',
    text: '\n  - from a text\n  - ```sh\n    make\n    ```\n',
    map: '\n  OWNER: from a map\n',
    metric: '\n  from_metric: 1 / 5 [lines]\n',
  };
  const doc = (body: string, header = 'CONTEXT:') => parseAdf(`ADF: 0.1\n\n${header}${body}`);
  const forms = Object.keys(FORMS) as Array<keyof typeof FORMS>;

  it.each(forms.flatMap(a => forms.filter(b => b !== a).map(b => [a, b] as const)))('%s, then %s: keeps both as they are', (a, b) => {
    const [first, second] = [doc(FORMS[a]), doc(FORMS[b])];
    expect([first, second].map(d => d.sections[0].content.type)).toEqual([a, b]);
    const merged = mergeDocuments([first, second]);
    expect(merged.sections).toEqual([...first.sections, ...second.sections]);
    expect(parseAdf(formatAdf(merged)).sections.map(s => s.content)).toEqual(merged.sections.map(s => s.content));
    expect(estimateTokens(merged)).toBeGreaterThan(estimateTokens(second));
  });

  it('adds a third module to the section of its own form, next to the others', () => {
    const other = parseAdf('ADF: 0.1\n\nNOTES:\n  - x\n');
    const merged = mergeDocuments([doc(FORMS.list), other, doc(FORMS.map), doc('\n  - more\n')]);
    expect(merged.sections.map(s => [s.key, s.content.type])).toEqual([['CONTEXT', 'list'], ['CONTEXT', 'map'], ['NOTES', 'list']]);
    expect(merged.sections[0].content).toEqual({ type: 'list', items: ['from a list', 'more'] });
  });

  it('gives each section its own weight', () => {
    const merged = mergeDocuments([doc(FORMS.list, 'CONTEXT [advisory]:'), doc(FORMS.metric, 'CONTEXT [load-bearing]:')]);
    expect(merged.sections.map(s => s.weight)).toEqual(['advisory', 'load-bearing']);
  });

  it('keeps text on a header line above the items it was written for', () => {
    const merged = mergeDocuments([doc('\n  - a\n'), doc('\n  - b\n', 'CONTEXT: Only for releases'), doc('\n  - c\n'), doc('\n  - d\n', 'CONTEXT: Only for releases')]);
    expect(merged.sections.map(s => [s.inline, s.content])).toEqual([
      [undefined, { type: 'list', items: ['a', 'c'] }],
      ['Only for releases', { type: 'list', items: ['b', 'd'] }],
    ]);
  });

  it.each([[0], [1]])('an empty section leaves nothing of its own but its weight (at %s)', (at) => {
    const docs = [doc(FORMS.list, 'CONTEXT: Why')];
    docs.splice(at, 0, doc('\n', 'CONTEXT [load-bearing]:'));
    const merged = mergeDocuments(docs);
    expect(merged.sections).toHaveLength(1);
    expect(merged.sections[0]).toMatchObject({ inline: 'Why', weight: 'load-bearing', content: { type: 'list', items: ['from a list'] } });
    expect(docs[at].sections[0].content).toEqual({ type: 'text', value: '' });
  });
});

describe('estimateTokens', () => {
  it('returns positive token count for non-empty document', () => {
    const doc: AdfDocument = {
      version: '0.1',
      sections: [
        { key: 'RULES', decoration: null, content: { type: 'list', items: ['Use TypeScript', 'Follow conventions'] } },
      ],
    };
    const tokens = estimateTokens(doc);
    expect(tokens).toBeGreaterThan(0);
  });

  it('counts the text on a header line (#546)', () => {
    const [bare, headed] = ['CONTEXT:', `CONTEXT: ${'x'.repeat(400)}`].map(h => estimateTokens(parseAdf(`ADF: 0.1\n\n${h}\n  - a\n`)));
    expect(headed - bare).toBe(100);
  });

  it('returns 0 for empty document', () => {
    const doc: AdfDocument = { version: '0.1', sections: [] };
    expect(estimateTokens(doc)).toBe(0);
  });
});
