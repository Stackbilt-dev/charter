/** #551: triggers such as `dependency graph`, `auto-route` and `DATA_AUTHORITY` matched no task, and nothing said so. */
import { describe, expect, it } from 'vitest';
import { parseAdf } from '../parser';
import { buildTriggerReport, parseManifest, resolveModules } from '../manifest';
import { matchTriggerPhrases, triggerWords } from '../trigger-phrases';

const manifest = (...triggers: string[]) =>
  parseManifest(parseAdf(`ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - m.adf (Triggers on: ${triggers.join(', ')})\n`));
const match = (trigger: string, task: string) => matchTriggerPhrases(manifest(trigger), task).length > 0;

describe('matchTriggerPhrases', () => {
  it.each([
    ['dependency graph', 'show the dependency graph for apis'],
    ['dependency graph', 'Dependency\n  graphs of every package'],
    ['dependency graph', 'fix dependency-graph.ts'],
    ['dependency graph', 'the **dependency** graph'],
    ['DATA_AUTHORITY', 'fix DATA_AUTHORITY lookup'],
    ['DATA_AUTHORITY', 'who is the data authority?'],
    ['auto-route', 'auto_route the rule'],
    ['auto-route', 'why does it auto route'],
    ['raw D1', 'no raw d1 calls'],
    ['data registry', 'data flow into the data registry'],
    ['node.js', 'upgrade Node.js.'],
    ['ci/cd', 'the CI/CD job'],
    ['c++', 'port it to C++'],
    ['données', 'vérifier les Données'],
    ['ci/cd', 'the ci+cd job'],
    ['données', 'les données'.normalize('NFD')],
    ['St. Louis', 'the St. Louis office'],
    ['authentication (OAuth)', 'fix authentication (OAuth)'],
    ['authentication (OAuth)', 'fix authentication oauth'],
    ['error: timeout', 'an error: timeout'],
    ['U.S. tax', 'the U.S. tax form'],
  ])('%j is named by %j', (trigger, task) => {
    expect(match(trigger, task)).toBe(true);
  });

  it.each([
    ['dependency graph', 'graph the dependency'],
    ['dependency graph', 'a dependency of the graph'],
    ['dependency graph', 'dependency'],
    ['dependency graph', 'update the dependency. Graph the result'],
    ['dependency graph', 'dependency, graph'],
    ['dependency graph', 'dependency (graph)'],
    ['dependency graph', 'Dependency\n\nGraph'],
    ['dependency graph', '- dependency\n- graph'],
    ['adf add', 'adf address'],
    ['c++', 'c and c#'],
    ['c+', 'c++17'],
    ['---', 'anything --- at all'],
    ['St. Louis office', 'the St. Louis. Office hours'],
  ])('%j is not named by %j', (trigger, task) => {
    expect(match(trigger, task)).toBe(false);
  });

  it('gives each trigger lowercased, with every place that names it', () => {
    const task = 'Dependency Graph: the "dependency-graphs" surface';
    const [match, ...rest] = matchTriggerPhrases(manifest('Dependency Graph', 'surface'), task);
    expect(rest).toEqual([]); // a plain word is left to the caller
    expect(match.trigger).toBe('dependency graph');
    expect(match.ranges.map(([start, end]) => task.slice(start, end))).toEqual(['Dependency Graph', 'dependency-graphs']);
  });

  it('gives places in the task as it was written', () => {
    const task = `${'é'.normalize('NFD').repeat(3)} İ les ${'données'.normalize('NFD')} ici`;
    const [[start, end]] = matchTriggerPhrases(manifest('données'), task)[0].ranges;
    expect(task.slice(start, end).normalize('NFC')).toBe('données');
  });

  it('reads a long hostile task in time in proportion to its length', () => {
    const task = ['c' + '+'.repeat(100_000), '\n \t'.repeat(50_000), '.'.repeat(100_000), 'dependency '.repeat(50_000)].join('x ');
    const start = performance.now();
    expect(match('dependency graph', task)).toBe(false);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('phrases in the resolver', () => {
  const modules = (entries: string[]) => parseManifest(parseAdf(`ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n${entries.map((t, i) => `  - ${i}.adf (Triggers on: ${t})\n`).join('')}`));

  // [triggers of 0.adf and 1.adf, task, the modules it loads]
  it.each([
    [['react native', 'react native web'], 'upgrade react native', ['0.adf']],
    [['react native web', 'react native'], 'upgrade react native', ['1.adf']],
    [['react native', 'react native web'], 'upgrade react native web', ['0.adf', '1.adf']], // it names both
    [['billing-api', 'billing-api-v2'], 'fix billing-api', ['0.adf']],
    [['deploy', 'deploy-ci'], 'run pre/deploy-ci now', ['1.adf']],
    [['front-end', 'front_end'], 'the front end', ['0.adf', '1.adf']],
  ])('%j: %j loads %j', (entries, task, expected) => {
    const m = modules(entries);
    const words = task.split(' ').map(w => w.replace(/[^a-z0-9]/g, '')); // as the CLI does
    const phrases = matchTriggerPhrases(m, task).map(p => p.trigger);
    const resolved = resolveModules(m, words, phrases);
    expect(resolved).toEqual(['core.adf', ...expected]);
    expect(buildTriggerReport(m, resolved, words, phrases).filter(t => t.matched).map(t => t.module)).toEqual(expected);
  });

  it('keeps the prefix stem for keywords (ADF spec §3)', () => {
    expect(resolveModules(modules(['validation']), ['validat'])).toEqual(['core.adf', '0.adf']);
    expect(resolveModules(modules(['validation']), [], ['validat'])).toEqual(['core.adf']);
  });

  it('reports the phrase as the matched keyword, after the words', () => {
    expect(buildTriggerReport(modules(['component ui']), [], ['component'], ['Component UI'])[0]).toMatchObject({ matched: true, matchedKeywords: ['component', 'component ui'] });
  });
});

it('triggerWords finds no word in a trigger that no task can match', () => {
  expect(triggerWords('---')).toEqual([]);
  expect(triggerWords('Auto-Route')).toEqual(['auto', 'route']);
});
