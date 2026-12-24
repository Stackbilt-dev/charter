import { describe, it, expect } from 'vitest';
import { isKeywordMatch, buildTriggerReport, parseManifest } from '../manifest';
import { parseAdf } from '../parser';
import type { Manifest } from '../types';

describe('isKeywordMatch', () => {
  it('matches exact keywords', () => {
    expect(isKeywordMatch('react', 'react')).toBe(true);
  });

  it('rejects different keywords', () => {
    expect(isKeywordMatch('react', 'vue')).toBe(false);
  });

  it('matches prefix stem when trigger is prefix of keyword', () => {
    // "react" (5 chars) is prefix of "reacting" (8 chars), ratio 5/8 = 0.625 < 0.66 → no match
    expect(isKeywordMatch('react', 'reacting')).toBe(false);
    // "node" (4 chars) is prefix of "nodes" (5 chars), ratio 4/5 = 0.80 >= 0.66 → match
    expect(isKeywordMatch('node', 'nodes')).toBe(true);
  });

  it('matches prefix stem when keyword is prefix of trigger', () => {
    // "data" (4 chars) is prefix of "database" (8 chars), ratio 4/8 = 0.50 < 0.66 → no match
    expect(isKeywordMatch('database', 'data')).toBe(false);
    // "api" (3 chars) — too short (<4), no prefix match
    expect(isKeywordMatch('apis', 'api')).toBe(false);
  });

  it('requires minimum 4 chars for prefix matching', () => {
    // "css" (3 chars) prefix of "cssx" — too short
    expect(isKeywordMatch('css', 'cssx')).toBe(false);
  });

  it('rejects when length ratio is below 66%', () => {
    // "test" (4 chars) prefix of "testing123" (10 chars), ratio 4/10 = 0.40 < 0.66
    expect(isKeywordMatch('test', 'testing123')).toBe(false);
  });
});

describe('parseManifest compatibility', () => {
  it('accepts the legacy Triggers: syntax emitted by early Charter versions', () => {
    const manifest = parseManifest(parseAdf(`ADF: 0.1

📦 DEFAULT_LOAD:
  - core.adf

📂 ON_DEMAND:
  - frontend.adf (Triggers: React, CSS, UI)
`));

    expect(manifest.onDemand).toEqual([
      {
        path: 'frontend.adf',
        triggers: ['React', 'CSS', 'UI'],
        loadPolicy: 'ON_DEMAND',
      },
    ]);
  });
});

describe('buildTriggerReport', () => {
  const manifest: Manifest = {
    version: '0.1',
    defaultLoad: ['core.adf'],
    onDemand: [
      { path: 'frontend.adf', triggers: ['React', 'CSS'], loadPolicy: 'ON_DEMAND' },
      { path: 'backend.adf', triggers: ['API', 'Node'], loadPolicy: 'ON_DEMAND' },
    ],
    rules: [],
    sync: [],
    cadence: [],
    metrics: [],
    vendors: [],
  };

  it('reports matched triggers with keywords', () => {
    const report = buildTriggerReport(manifest, ['core.adf', 'frontend.adf'], ['React']);
    const reactEntry = report.find(r => r.trigger === 'React');
    const cssEntry = report.find(r => r.trigger === 'CSS');
    expect(reactEntry).toBeDefined();
    expect(reactEntry!.matched).toBe(true);
    expect(reactEntry!.matchedKeywords).toEqual(['react']);
    expect(reactEntry!.loadReason).toBe('trigger');
    expect(cssEntry!.matched).toBe(false);
    expect(cssEntry!.matchedKeywords).toEqual([]);
  });

  it('reports unmatched triggers with empty keywords', () => {
    const report = buildTriggerReport(manifest, ['core.adf'], ['React']);
    const apiEntry = report.find(r => r.trigger === 'API');
    expect(apiEntry).toBeDefined();
    expect(apiEntry!.matched).toBe(false);
    expect(apiEntry!.matchedKeywords).toEqual([]);
  });

  it('includes all triggers from all on-demand modules', () => {
    const report = buildTriggerReport(manifest, ['core.adf'], []);
    expect(report).toHaveLength(4); // React, CSS, API, Node
  });
});

describe('parseManifest METRICS network paths', () => {
  const parse = (...lines: string[]) => parseManifest(parseAdf(['ADF: 0.1', '', 'METRICS:', ...lines, ''].join('\n')));

  it('keeps them out of metrics, which callers read from disk, and lists them apart', () => {
    const manifest = parse('  A: src/a.ts', '  B: //host/share/b.ts', '  C: \\\\host\\share\\c.ts', '  D: /abs/d.ts');
    expect(manifest.metrics).toEqual([{ key: 'A', path: 'src/a.ts' }, { key: 'D', path: '/abs/d.ts' }]);
    expect(manifest.networkMetrics).toEqual([
      { key: 'B', path: '//host/share/b.ts' },
      { key: 'C', path: '\\\\host\\share\\c.ts' },
    ]);
  });

  it('adds no key when there are none', () => {
    expect(parse('  A: src/a.ts')).not.toHaveProperty('networkMetrics');
  });
});

describe('module paths stay inside the folder of the manifest', () => {
  const manifest = (section: string, path: string) => parseManifest(parseAdf(`ADF: 0.1\n\n${section}:\n  - ${path}${section === 'SYNC' ? ' -> a.ts' : ''}\n`));

  it.each(['DEFAULT_LOAD', 'ON_DEMAND', 'SYNC'])('%s: refuses a path that leaves it', (section) => {
    for (const path of ['../x.adf', '../../x', 'a/../../x.adf', '..\\x.adf', 'a\\..\\..\\x', './../x', '..', '.. /x', '.../x', 'a/. ./x', 'C:/x.adf', 'c:x.adf']) {
      expect(() => manifest(section, path), path).toThrow(/outside its own folder/);
    }
  });

  it.each(['DEFAULT_LOAD', 'ON_DEMAND', 'SYNC'])('%s: takes a path that stays in it', (section) => {
    for (const path of ['x.adf', './x.adf', 'a/x.adf', 'a/../x.adf', '.x/y.adf', '..x.adf', 'a..b.adf', 'my rules/x.adf', '/x.adf']) {
      expect(() => manifest(section, path), path).not.toThrow();
    }
  });
});
