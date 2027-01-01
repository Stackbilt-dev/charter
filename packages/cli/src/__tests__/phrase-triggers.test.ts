/** #551, through the commands: triggers of several words load their module, and the log and `doctor` know them. */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf, parseManifest, resolveModules } from '@stackbilt/adf';
import { doctorCommand } from '../commands/doctor';
import { resolveProjectContext } from '../commands/project-context';
import { tokenizeTask } from '../flags';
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
    .filter(t => !resolveModules(manifest, tokenizeTask(`look at the ${t} now`, manifest)).includes(m.path)));
  expect(dead).toEqual([]);
});

describe('the commands', () => {
  it.each([
    [['adf', 'bundle', '--task', 'show the dependency graph for apis']],
    [['adf', 'context', '--keywords', 'dependency graph']],
    [['adf', 'context', '--bundle', '--keywords', 'fix DATA_AUTHORITY lookup']],
  ])('%j loads the module', async (args) => {
    expect((await json(args)).resolvedModules).toContain('graph.adf');
  });

  it('adf evidence --task checks the limits of the module', async () => {
    fs.writeFileSync('.ai/graph.adf', `${MODULE}\nMETRICS:\n  graph_loc: 9 / 5 [lines]\n`);
    expect(await run(['adf', 'evidence', '--ci', '--task', 'the graph'])).toBe(0);
    expect(await run(['adf', 'evidence', '--ci', '--task', 'the dependency graph'])).toBe(1);
  });

  it('getProjectContext resolves the same keywords', async () => {
    const task = 'the dependency graph';
    const mcp = resolveProjectContext(path.resolve('.ai'), task);
    expect(mcp.keywords).toEqual(['the', 'dependency', 'graph', 'dependency graph']);
    expect(mcp.keywords).toEqual((await json(['adf', 'context', '--keywords', task])).keywords);
    expect(mcp.bundle.resolvedModules).toContain('graph.adf');
  });
});

describe('the local log', () => {
  const event = (): Record<string, unknown> => JSON.parse(fs.readFileSync(LOG, 'utf-8').split('\n')[0]) as Record<string, unknown>;

  it('stores the trigger, and counts only the other words as unmatched', async () => {
    await run(['adf', 'bundle', '--task', 'hunter2 for DATA_AUTHORITY and dependency graphs']);
    expect(event()).toMatchObject({ keywords: ['dependency graph', 'data_authority'], unmatchedKeywordsOmitted: 1 });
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
  ];

  it.each(named)('counts no word of %j as unmatched when the task says %j', async (trigger, text) => {
    setTriggers(trigger);
    await run(['adf', 'bundle', '--task', `widget ${text}`]);
    expect(event()).toMatchObject({ keywords: [trigger.toLowerCase()], unmatchedKeywordsOmitted: 1 });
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
