/**
 * #507: the local telemetry log stored every task word and whole `--flag=value` arguments, so a password
 * or a token typed into a task or a flag ended up in `.charter/telemetry/events.ndjson`. It now stores flag
 * names only, and only the task words that matched a trigger unless `.charter/config.json` sets
 * `telemetry.keepUnmatchedKeywords`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import { extractFlagNames, recordAdfResolutionEvent, recordedKeywords } from '../telemetry';
import { adfSuggestCommand } from '../commands/adf-suggest';

const originalCwd = process.cwd();
let tmp: string;
const LOG = path.join('.charter', 'telemetry', 'events.ndjson');

const MANIFEST = `ADF: 0.1

📦 DEFAULT_LOAD:
  - core.adf

📂 ON_DEMAND:
  - security.adf (Triggers on: password, rotate)
`;

const MODULE = `ADF: 0.1

📋 CONTEXT:
  - A rule
`;

function events(): Array<Record<string, unknown>> {
  return fs.readFileSync(LOG, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

function keepUnmatched(on: boolean): void {
  fs.writeFileSync(path.join('.charter', 'config.json'), JSON.stringify({ telemetry: { keepUnmatchedKeywords: on } }));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-telemetry-contents-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.mkdirSync('.charter');
  fs.writeFileSync(path.join('.ai', 'manifest.adf'), MANIFEST);
  fs.writeFileSync(path.join('.ai', 'core.adf'), MODULE);
  fs.writeFileSync(path.join('.ai', 'security.adf'), MODULE);
  vi.stubEnv('CHARTER_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('flags (#507)', () => {
  it('stores a flag by its name, never its value', () => {
    expect(extractFlagNames(['score', '--token=SECRET123', '--format', 'json', '-x', '--a=b=c', '--token=other'])).toEqual(['--token', '--format', '-x', '--a']);
  });

  it('keeps a value given with = out of the log of a real run', async () => {
    await run(['score', '--token=SECRET123']);
    const log = fs.readFileSync(LOG, 'utf-8');
    expect(log).not.toContain('SECRET123');
    expect(events().find((e) => e.eventType === 'command')?.flags).toContain('--token');
  });
});

describe('task words (#507)', () => {
  it('stores only the words that matched a trigger, and how many were left out', async () => {
    await run(['adf', 'bundle', '--task', 'Rotate password hunter2 for AcmeCorp']);
    const log = fs.readFileSync(LOG, 'utf-8');
    expect(log).not.toContain('hunter2');
    expect(log).not.toContain('AcmeCorp');
    const resolution = events().find((e) => e.eventType === 'adf.resolution');
    expect(resolution?.keywords).toEqual(['Rotate', 'password']);
    expect(resolution?.unmatchedKeywordsOmitted).toBe(3);
  });

  it('does the same for adf context --keywords and --files', async () => {
    await run(['adf', 'context', '--keywords', 'password hunter2', '--files', 'src/AcmeCorp.ts']);
    const log = fs.readFileSync(LOG, 'utf-8');
    expect(log).not.toContain('hunter2');
    expect(log.toLowerCase()).not.toContain('acmecorp');
    expect(events().find((e) => e.eventType === 'adf.resolution')?.keywords).toEqual(['password']);
  });

  it('stores every word when the project keeps unmatched words', async () => {
    keepUnmatched(true);
    await run(['adf', 'bundle', '--task', 'Rotate password hunter2']);
    const resolution = events().find((e) => e.eventType === 'adf.resolution');
    expect(resolution?.keywords).toEqual(['Rotate', 'password', 'hunter2']);
    expect(resolution).not.toHaveProperty('unmatchedKeywordsOmitted');
  });

  it('keeps only matched words unless the setting is exactly true, and stays silent on a bad config', () => {
    const matches = [{ module: 'security.adf', trigger: 'password', matched: true, matchedKeywords: ['password'], loadReason: 'trigger' as const }];
    keepUnmatched(false);
    expect(recordedKeywords('.charter', ['password', 'hunter2'], matches)).toEqual({ keywords: ['password'], unmatchedKeywordsOmitted: 1 });
    fs.writeFileSync(path.join('.charter', 'config.json'), JSON.stringify({ telemetry: { keepUnmatchedKeywords: 'yes' } }));
    expect(recordedKeywords('.charter', ['password', 'hunter2'], matches).keywords).toEqual(['password']);
    fs.writeFileSync(path.join('.charter', 'config.json'), '{ not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(recordedKeywords('.charter', ['password', 'hunter2'], matches).keywords).toEqual(['password']);
    expect(recordedKeywords('.charter', ['password'], matches)).toEqual({ keywords: ['password'] });
    expect(warn).not.toHaveBeenCalled();
  });

  it('applies to the MCP tool too, which records through the same function', () => {
    recordAdfResolutionEvent('.charter', {
      source: 'mcp.getProjectContext',
      keywords: ['password', 'hunter2'],
      candidateModules: ['security.adf'],
      resolvedModules: ['core.adf', 'security.adf'],
      triggerMatches: [{ module: 'security.adf', trigger: 'password', matched: true, matchedKeywords: ['password'], loadReason: 'trigger' }],
      sessionId: 's',
    });
    expect(fs.readFileSync(LOG, 'utf-8')).not.toContain('hunter2');
  });
});

function suggest(format: 'json' | 'text'): string {
  const logs: string[] = [];
  vi.mocked(console.log).mockImplementation((msg: string) => { logs.push(msg); });
  expect(adfSuggestCommand({ configPath: '.charter', format, ciMode: false, yes: false }, ['--min-occurrences', '3'])).toBe(0);
  return logs.join('\n');
}

describe('adf suggest (#507)', () => {
  it('says how many words were not recorded and how to record them', async () => {
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'rotate widget']);
    const report = JSON.parse(suggest('json')) as { unmatchedKeywordsOmitted: number; nearMissKeywords: unknown[] };
    expect(report.unmatchedKeywordsOmitted).toBe(3);
    expect(report.nearMissKeywords).toEqual([]);
    const text = suggest('text');
    expect(text).toContain('3 words that matched no trigger were not recorded');
    expect(text).toContain('"keepUnmatchedKeywords": true');
  });

  it('finds the missing trigger once the project keeps unmatched words', async () => {
    keepUnmatched(true);
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'rotate widget']);
    const report = JSON.parse(suggest('json')) as { unmatchedKeywordsOmitted: number; nearMissKeywords: Array<{ keyword: string }> };
    expect(report.unmatchedKeywordsOmitted).toBe(0);
    expect(report.nearMissKeywords.map((f) => f.keyword)).toEqual(['widget']);
  });
});
