/** #551, through the commands: triggers of several words load their module, and the log and `doctor` know them. */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf, parseManifest, resolveModules } from '@stackbilt/adf';
import { doctorCommand } from '../commands/doctor';
import { resolveProjectContext } from '../commands/project-context';
import { taskPhrases, tokenizeTask } from '../flags';
import { run } from '../index';

const REPO_MANIFEST = path.resolve(__dirname, '../../../../.ai/manifest.adf');
const MODULE = 'ADF: 0.1\n\nCONTEXT:\n  - A rule\n';
const LOG = path.join('.charter', 'telemetry', 'events.ndjson');
const cwd = process.cwd();
let tmp: string;
let out: string[];

const setTriggers = (triggers: string): void => fs.writeFileSync('.ai/manifest.adf',
  `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n  - state.adf\n\nON_DEMAND:\n  - graph.adf (Triggers on: ${triggers})\n`);

async function json(args: string[]): Promise<Record<string, unknown>> {
  out = [];
  expect(await run([...args, '--format', 'json'])).toBe(0);
  return JSON.parse(out.join('\n')) as Record<string, unknown>;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-phrase-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  for (const name of ['core', 'state', 'graph']) fs.writeFileSync(`.ai/${name}.adf`, MODULE);
  setTriggers('dependency graph, DATA_AUTHORITY');
  vi.stubEnv('CHARTER_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
  out = [];
  vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("every trigger in Charter's own manifest loads its module from a task that names it", () => {
  const manifest = parseManifest(parseAdf(fs.readFileSync(REPO_MANIFEST, 'utf-8')));
  const dead = manifest.onDemand.flatMap(m => m.triggers
    .filter(t => {
      const task = `look at the ${t} now`;
      return !resolveModules(manifest, tokenizeTask(task), taskPhrases(task, manifest).map(p => p.trigger)).includes(m.path);
    }));
  expect(dead).toEqual([]);
});

describe('the commands', () => {
  it.each([
    [['adf', 'bundle', '--task', 'show the dependency graph for apis']],
    [['adf', 'context', '--keywords', 'dependency graph']],
    [['adf', 'context', '--bundle', '--keywords', 'fix DATA_AUTHORITY lookup']],
  ])('%j loads the module', async (args) => {
    const answer = await json(args);
    expect(answer.resolvedModules).toContain('graph.adf');
    expect(answer.phrases).toHaveLength(1);
    expect(answer.keywords).not.toContain((answer.phrases as string[])[0]);
  });

  it('adf evidence --task checks the limits of the module', async () => {
    fs.writeFileSync('.ai/graph.adf', `${MODULE}\nMETRICS:\n  graph_loc: 9 / 5 [lines]\n`);
    expect(await run(['adf', 'evidence', '--ci', '--task', 'the graph'])).toBe(0);
    expect(await run(['adf', 'evidence', '--ci', '--task', 'the dependency graph'])).toBe(1);
  });

  it('a task that names no phrase has no phrases in its answer', async () => {
    expect(await json(['adf', 'bundle', '--task', 'the graph'])).not.toHaveProperty('phrases');
    expect(await json(['adf', 'context', '--keywords', 'the graph'])).not.toHaveProperty('phrases');
  });

  it('a module with a longer trigger that the task does not name stays out, in every command', async () => {
    fs.writeFileSync('.ai/web.adf', `${MODULE}\nMETRICS:\n  web_loc: 9 / 5 [lines]\n`);
    fs.appendFileSync('.ai/manifest.adf', '  - web.adf (Triggers on: dependency graph web)\n');
    const task = 'the dependency graph';
    for (const args of [['adf', 'bundle', '--task', task], ['adf', 'context', '--keywords', task], ['adf', 'context', '--bundle', '--keywords', task]]) {
      const answer = await json(args);
      expect(answer.resolvedModules).toEqual(['core.adf', 'state.adf', 'graph.adf']);
      expect((answer.triggerMatches as Array<{ trigger: string; matched: boolean }>).filter(t => t.matched).map(t => t.trigger)).toEqual(['dependency graph']);
    }
    expect(resolveProjectContext(path.resolve('.ai'), task).bundle.resolvedModules).not.toContain('web.adf');
    expect(await run(['adf', 'evidence', '--ci', '--task', task])).toBe(0);
    expect(await run(['adf', 'evidence', '--ci', '--task', `${task} web`])).toBe(1);
  });

  it('getProjectContext resolves the same keywords', async () => {
    const task = 'the dependency graph';
    const mcp = resolveProjectContext(path.resolve('.ai'), task);
    const cli = await json(['adf', 'context', '--keywords', task]);
    expect(mcp.keywords).toEqual(['the', 'dependency', 'graph']);
    expect(mcp.keywords).toEqual(cli.keywords);
    expect(mcp.phrases.map(p => p.trigger)).toEqual(cli.phrases);
    expect(mcp.bundle.resolvedModules).toContain('graph.adf');
  });
});

describe('taskPhrases', () => {
  const words = (triggers: string, task: string): string[][] => {
    setTriggers(triggers);
    return taskPhrases(task, parseManifest(parseAdf(fs.readFileSync('.ai/manifest.adf', 'utf-8')))).map(p => p.words);
  };

  it('gives the words of every place that names the trigger, and no others', () => {
    expect(words('dependency graph', 'a dependency graph, b (pre-dependency-graph) c dependency graphs d')).toEqual([['dependency', 'graph', 'predependencygraph', 'graphs']]);
    expect(words('run to run', 'x run to run to run y')).toEqual([['run', 'to']]); // places that overlap
    expect(words('dependency graph, graph api', 'the dependency graph api')).toEqual([['dependency', 'graph'], ['graph', 'api']]);
  });

  it('reads a long task in time in proportion to its length', () => {
    const start = performance.now();
    expect(words('dependency graph', 'dependency graph '.repeat(60_000))).toEqual([['dependency', 'graph']]);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('the local log', () => {
  const event = (): Record<string, unknown> => JSON.parse(fs.readFileSync(LOG, 'utf-8').split('\n')[0]) as Record<string, unknown>;

  it('stores the trigger, and counts only the other words as unmatched', async () => {
    await run(['adf', 'bundle', '--task', 'hunter2 for DATA_AUTHORITY and dependency graphs']);
    expect(event()).toMatchObject({ keywords: [], phrases: [{ trigger: 'dependency graph' }, { trigger: 'data_authority' }], unmatchedKeywordsOmitted: 1 });
  });

  it('stores no word that only stands next to a phrase, unless asked to', async () => {
    const task = 'use DATA_AUTHORITY=hunter2 and dependency-graph/s3cret';
    await run(['adf', 'bundle', '--task', task]);
    expect(fs.readFileSync(LOG, 'utf-8')).not.toMatch(/hunter2|s3cret/);
    fs.rmSync(LOG);
    fs.writeFileSync('.charter/config.json', JSON.stringify({ telemetry: { keepUnmatchedKeywords: true } }));
    await run(['adf', 'bundle', '--task', task]);
    expect(event()).toMatchObject({ phrases: [{ trigger: 'dependency graph', words: ['dependencygraphs3cret'] }, { trigger: 'data_authority', words: ['DATAAUTHORITYhunter2'] }] });
  });

  // Each trigger as a task writes it, next to one word that no trigger matches
  const named = [
    ['dependency graph', 'dependency graph'],
    ['DATA_AUTHORITY', 'DATA_AUTHORITY'],
    ['node.js', 'Node.js'],
    ['c++', 'C++'],
    ['c#', 'C#'],
    ['.net', '.NET'],
    ['données', 'Données'],
    ['données', 'Données'.normalize('NFD')],
    ['dependency graph', 'dependency-graph.ts'],
    ['dependency graph', 'pre-dependency-graph'],
    ['c++', 'C++/CLI'],
    ['.net', 'ASP.NET'],
    ['St. Louis', 'St. Louis'],
  ];

  it.each(named)('counts no word of %j as unmatched when the task says %j', async (trigger, text) => {
    setTriggers(trigger);
    await run(['adf', 'bundle', '--task', `widget ${text}`]);
    expect(event()).toMatchObject({ keywords: [], phrases: [{ trigger: trigger.toLowerCase() }], unmatchedKeywordsOmitted: 1 });
  });

  it.each(named)('adf suggest proposes no word of %j when the task says %j', async (trigger, text) => {
    setTriggers(trigger);
    fs.mkdirSync('.charter');
    fs.writeFileSync('.charter/config.json', JSON.stringify({ telemetry: { keepUnmatchedKeywords: true } }));
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', `widget ${text}`]);
    const report = await json(['adf', 'suggest', '--min-occurrences', '3', '--emit-ops', 'ops.json']) as { nearMissKeywords: Array<{ keyword: string }> };
    expect(report.nearMissKeywords.map(k => k.keyword)).toEqual(['widget']);
    expect(JSON.parse(fs.readFileSync('ops.json', 'utf-8'))).toMatchObject([{ value: `graph.adf (Triggers on: ${trigger}, widget)` }]);
  });

  it('adf suggest proposes a word only for the module that the phrase names', async () => {
    fs.appendFileSync('.ai/manifest.adf', '  - state.adf (Triggers on: dependency graph web)\n');
    fs.mkdirSync('.charter');
    fs.writeFileSync('.charter/config.json', JSON.stringify({ telemetry: { keepUnmatchedKeywords: true } }));
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'widget dependency graph']);
    const report = await json(['adf', 'suggest', '--min-occurrences', '3']) as { coOccurrenceCandidates: unknown[] };
    expect(report.coOccurrenceCandidates).toMatchObject([{ keyword: 'widget', module: 'graph.adf', ambiguous: false }]);
  });
});

describe('doctor', () => {
  const row = async () => {
    out = [];
    await doctorCommand({ configPath: '.charter', format: 'json', ciMode: false, yes: true }, ['--adf-only']);
    return (JSON.parse(out.join('\n')) as { checks: Array<{ name: string; status: string; details: string }> }).checks.find(c => c.name === 'adf triggers');
  };
  beforeEach(() => void execFileSync('git', ['init', '-q', '.']));

  it('names a trigger that no task can match', async () => {
    setTriggers('dependency graph, ---');
    expect(await row()).toMatchObject({ status: 'INFO', details: expect.stringContaining('"---" (graph.adf)') });
  });

  it('says nothing when every trigger can match', async () => {
    expect(await row()).toBeUndefined();
  });
});
