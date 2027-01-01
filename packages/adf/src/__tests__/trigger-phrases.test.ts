/** #551: a trigger with a space, hyphen or underscore never matched a task, and nothing said so. */
import { describe, expect, it } from 'vitest';
import { parseAdf } from '../parser';
import { parseManifest, resolveModules } from '../manifest';
import { isPhrasePart, matchTriggerPhrases, triggerWords } from '../trigger-phrases';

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
  ])('%j is not named by %j', (trigger, task) => {
    expect(match(trigger, task)).toBe(false);
  });

  it('gives the trigger back lowercased, so that the resolver matches it by equality', () => {
    const m = manifest('Dependency Graph', 'surface');
    const keywords = matchTriggerPhrases(m, 'the DEPENDENCY GRAPH surface');
    expect(keywords).toEqual(['dependency graph']); // a plain word is left to the caller
    expect(resolveModules(m, keywords)).toEqual(['core.adf', 'm.adf']);
  });

  it('reads a long hostile task in time in proportion to its length', () => {
    const task = ['c' + '+'.repeat(100_000), '\n \t'.repeat(50_000), '.'.repeat(100_000), 'dependency '.repeat(50_000)].join('x ');
    const start = performance.now();
    expect(match('dependency graph', task)).toBe(false);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('triggerWords and isPhrasePart', () => {
  it('finds no word in a trigger that no task can match', () => {
    expect(triggerWords('---')).toEqual([]);
    expect(triggerWords('Auto-Route')).toEqual(['auto', 'route']);
  });

  it('knows the words of a phrase, also joined, and no others', () => {
    expect(['data', 'authority', 'dataauthority', 'lookup'].map(w => isPhrasePart(w, ['data_authority']))).toEqual([true, true, true, false]);
    expect(isPhrasePart('password', ['password'])).toBe(false);
  });

  // [trigger, what the tokenizer makes of its text in a task]
  it.each([
    ['c++', 'c'],
    ['C#', 'C'],
    ['.net', 'NET'],
    ['données', 'donnes'],
    ['données', 'donnees'],
    ['node.js', 'nodejs'],
    ['café menu', 'caf'],
    ['raw data registry', 'rawdata'],
    ['raw data registry', 'dataregistry'],
    ['dependency graph', 'dependencygraphs'],
    ['dependency graph', 'dependencygraphts'],
  ])('%j gives %j', (trigger, word) => {
    expect(isPhrasePart(word, [trigger.toLowerCase()])).toBe(true);
  });

  it.each([
    ['c++', 'cat'],
    ['c++', 'port'],
    ['e.g', 'regular'],
    ['日本', ''],
    ['日本', 'japan'],
    ['dependency graph', 'graphite'],
  ])('%j does not give %j', (trigger, word) => {
    expect(isPhrasePart(word, [trigger])).toBe(false);
  });
});
