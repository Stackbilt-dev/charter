import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { parseAdf, parseManifest } from '@stackbilt/adf';
import { adfSuggestCommand, buildSuggestReport } from '../commands/adf-suggest';
import type { AdfConstraintEvent, AdfResolutionEvent, CliTelemetryEvent } from '../telemetry';

const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-adf-suggest-test-'));
  tempDirs.push(dir);
  return dir;
}

function resolutionEvent(overrides: Partial<AdfResolutionEvent> = {}): AdfResolutionEvent {
  return {
    version: 1,
    eventType: 'adf.resolution',
    timestamp: new Date().toISOString(),
    sessionId: null,
    resolutionId: 'r-1',
    source: 'bundle',
    keywords: [],
    candidateModules: [],
    resolvedModules: [],
    triggerMatches: [],
    ...overrides,
  };
}

function commandEvent(overrides: Partial<CliTelemetryEvent> = {}): CliTelemetryEvent {
  return {
    version: 1,
    eventType: 'command',
    timestamp: new Date().toISOString(),
    commandPath: 'validate',
    flags: [],
    format: 'json',
    ciMode: true,
    durationMs: 10,
    exitCode: 0,
    success: true,
    ...overrides,
  };
}

function constraintEvent(overrides: Partial<AdfConstraintEvent> = {}): AdfConstraintEvent {
  return {
    version: 1,
    eventType: 'adf.constraint',
    timestamp: new Date().toISOString(),
    sessionId: null,
    module: 'governance.adf',
    metric: 'entry_loc',
    status: 'fail',
    ...overrides,
  };
}

const manifest = (onDemand: string) => parseManifest(parseAdf(`ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n\n📂 ON_DEMAND:\n${onDemand}\n`));

describe('buildSuggestReport', () => {
  it('flags a dead module once it appears enough times with zero matches', () => {
    const events = Array.from({ length: 3 }, () =>
      resolutionEvent({
        triggerMatches: [{ module: 'classifier.adf', trigger: 'classify', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.deadModules).toEqual([{ module: 'classifier.adf', occurrences: 3 }]);
  });

  it('does not flag a module below the occurrence threshold', () => {
    const events = [
      resolutionEvent({
        triggerMatches: [{ module: 'classifier.adf', trigger: 'classify', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
      }),
    ];
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.deadModules).toHaveLength(0);
  });

  it('does not flag a module that matched at least once', () => {
    const events = Array.from({ length: 4 }, (_, i) =>
      resolutionEvent({
        triggerMatches: [
          { module: 'governance.adf', trigger: 'audit', matched: i === 0, matchedKeywords: i === 0 ? ['audit'] : [], loadReason: 'trigger' },
        ],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.deadModules).toHaveLength(0);
  });

  it('reports a recurring keyword that never matches any trigger', () => {
    const events = Array.from({ length: 3 }, () =>
      resolutionEvent({
        keywords: ['widget'],
        triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords).toEqual([{ keyword: 'widget', occurrences: 3, correlatedFailures: 0 }]);
  });

  it('filters generic stopwords out of the near-miss keyword report', () => {
    const events = Array.from({ length: 4 }, () =>
      resolutionEvent({ keywords: ['the', 'widget'], triggerMatches: [] }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords.map((f) => f.keyword)).toEqual(['widget']);
  });

  it('excludes a keyword that matched a trigger at least once, even if unmatched elsewhere', () => {
    const events = [
      resolutionEvent({ keywords: ['audit'], triggerMatches: [{ module: 'governance.adf', trigger: 'audit', matched: true, matchedKeywords: ['audit'], loadReason: 'trigger' }] }),
      resolutionEvent({ keywords: ['audit'], triggerMatches: [] }),
      resolutionEvent({ keywords: ['audit'], triggerMatches: [] }),
    ];
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords.find((f) => f.keyword === 'audit')).toBeUndefined();
  });

  it('excludes a word that a trigger which fired elsewhere matches, but not one whose trigger never fired', () => {
    const words = () => resolutionEvent({ keywords: ['invoices'], triggerMatches: [] });
    const later = (fired: boolean) => resolutionEvent({
      keywords: fired ? ['invoice'] : [],
      triggerMatches: [{ module: 'billing.adf', trigger: 'Invoice', matched: fired, matchedKeywords: fired ? ['invoice'] : [], loadReason: 'trigger' }],
    });
    const nearMisses = (fired: boolean) => buildSuggestReport([words(), words(), words(), later(fired)], [], 3, 60, 'events.ndjson').nearMissKeywords.map((f) => f.keyword);
    expect(nearMisses(true)).toEqual([]);
    expect(nearMisses(false)).toEqual(['invoices']);
  });

  it('compares words with the triggers of the manifest it is given, in any case, not with those that fired', () => {
    const fired = resolutionEvent({
      keywords: ['react'],
      triggerMatches: [{ module: 'frontend.adf', trigger: 'React', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' }],
    });
    const missed = resolutionEvent({ keywords: ['react', 'invoices'] });
    const nearMisses = (items?: string) => buildSuggestReport([fired, missed, missed, missed], [], 3, 60, 'events.ndjson', [], items === undefined ? undefined : manifest(items))
      .nearMissKeywords.map((f) => `${f.keyword} ${f.occurrences}x`);
    expect(nearMisses()).toEqual(['invoices 3x']);
    expect(nearMisses('  - other.adf (Triggers on: ledger)\n  - billing.adf (Triggers on: payment, INVOICE)')).toEqual(['react 3x']);
    expect(nearMisses('  - other.adf (Triggers on: ledger)')).toEqual(['react 3x', 'invoices 3x']);
  });

  it('looks for the module in the manifest it is given too, and leaves out one that loads by default', () => {
    const res = resolutionEvent({
      keywords: ['Invoice', 'widget'],
      triggerMatches: [{ module: 'billing.adf', trigger: 'invoice', matched: true, matchedKeywords: ['invoice'], loadReason: 'trigger' }],
    });
    const modules = (items?: string) => buildSuggestReport([res, res, res], [], 3, 60, 'events.ndjson', [], items === undefined ? undefined : manifest(items))
      .coOccurrenceCandidates.map((c) => `${c.keyword} -> ${c.module}`);
    expect(modules()).toEqual(['widget -> billing.adf']);
    expect(modules('  - billing.adf (Triggers on: payment)\n  - audit.adf (Triggers on: ledger, invoice)')).toEqual(['widget -> audit.adf']);
    expect(modules('  - billing.adf (Triggers on: payment)')).toEqual([]);
    expect(modules('  - core.adf (Triggers on: invoice)')).toEqual([]);
  });

  it('joins a resolution to a same-session failing command and counts it as a correlated failure', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      sessionId: 'sess-1',
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ sessionId: 'sess-1', success: false, exitCode: 1, timestamp: new Date(now.getTime() + 1000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords).toEqual([{ keyword: 'widget', occurrences: 3, correlatedFailures: 3 }]);
  });

  it('joins by time window when no sessionId is present on either side', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ success: false, exitCode: 1, timestamp: new Date(now.getTime() + 5 * 60_000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords[0].correlatedFailures).toBe(3);
  });

  it('does not join when both sides have sessionIds but they differ, even within the time window', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      sessionId: 'sess-A',
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ sessionId: 'sess-B', success: false, exitCode: 1, timestamp: new Date(now.getTime() + 1000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords[0].correlatedFailures).toBe(0);
  });

  it('falls through to the time window when only one side has a sessionId', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      sessionId: null,
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ sessionId: 'sess-only-here', success: false, exitCode: 1, timestamp: new Date(now.getTime() + 1000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords[0].correlatedFailures).toBe(3);
  });

  it('respects a widened --window-minutes for the time-window fallback', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ success: false, exitCode: 1, timestamp: new Date(now.getTime() + 120 * 60_000).toISOString() })];
    const reportNarrow = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(reportNarrow.nearMissKeywords[0].correlatedFailures).toBe(0);
    const reportWide = buildSuggestReport(events, cmds, 3, 180, 'events.ndjson');
    expect(reportWide.nearMissKeywords[0].correlatedFailures).toBe(3);
  });

  it('normalizes keyword case so a capitalized keyword matches its lowercase trigger match', () => {
    const events = [
      resolutionEvent({ keywords: ['Audit'], triggerMatches: [{ module: 'governance.adf', trigger: 'audit', matched: true, matchedKeywords: ['audit'], loadReason: 'trigger' }] }),
      resolutionEvent({ keywords: ['Audit'], triggerMatches: [] }),
      resolutionEvent({ keywords: ['audit'], triggerMatches: [] }),
    ];
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords.find((f) => f.keyword === 'audit' || f.keyword === 'Audit')).toBeUndefined();
  });

  it('does not join a command event that falls outside the time window', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ success: false, exitCode: 1, timestamp: new Date(now.getTime() + 120 * 60_000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords[0].correlatedFailures).toBe(0);
  });

  it('does not join a command event that precedes the resolution event', () => {
    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const events = [res, res, res];
    const cmds = [commandEvent({ success: false, exitCode: 1, timestamp: new Date(now.getTime() - 1000).toISOString() })];
    const report = buildSuggestReport(events, cmds, 3, 60, 'events.ndjson');
    expect(report.nearMissKeywords[0].correlatedFailures).toBe(0);
  });

  it('reports loaded-but-violated for a module that resolved yet a downstream command failed', () => {
    const now = new Date();
    const res = resolutionEvent({
      sessionId: 'sess-2',
      timestamp: now.toISOString(),
      resolvedModules: ['governance.adf'],
      triggerMatches: [],
    });
    const cmds = [commandEvent({ sessionId: 'sess-2', success: false, exitCode: 1, timestamp: new Date(now.getTime() + 1000).toISOString() })];
    const report = buildSuggestReport([res], cmds, 1, 60, 'events.ndjson');
    expect(report.loadedButViolated).toEqual([{ module: 'governance.adf', occurrences: 1, correlatedFailures: 1, exactFailures: 0 }]);
  });

  it('does not report loaded-but-violated when nothing downstream failed', () => {
    const res = resolutionEvent({ resolvedModules: ['governance.adf'], triggerMatches: [] });
    const cmds = [commandEvent({ success: true, exitCode: 0 })];
    const report = buildSuggestReport([res], cmds, 1, 60, 'events.ndjson');
    expect(report.loadedButViolated).toHaveLength(0);
  });

  it('reports exact loaded-but-violated attribution from adf.constraint fail events, joined by sessionId', () => {
    const res = resolutionEvent({ sessionId: 'sess-9', resolvedModules: ['governance.adf'], triggerMatches: [] });
    const constraints = [constraintEvent({ sessionId: 'sess-9', module: 'governance.adf', status: 'fail' })];
    const report = buildSuggestReport([res], [], 1, 60, 'events.ndjson', constraints);
    expect(report.loadedButViolated).toEqual([{ module: 'governance.adf', occurrences: 1, correlatedFailures: 0, exactFailures: 1 }]);
  });

  it('does not multiply exactFailures by the number of resolution events that share a session with one real failure', () => {
    const resolutions = [1, 2, 3, 4, 5].map(() =>
      resolutionEvent({ sessionId: 'sess-fanout', resolvedModules: ['governance.adf'], triggerMatches: [] }),
    );
    const constraints = [constraintEvent({ sessionId: 'sess-fanout', module: 'governance.adf', status: 'fail' })];
    const report = buildSuggestReport(resolutions, [], 1, 60, 'events.ndjson', constraints);
    expect(report.loadedButViolated).toEqual([{ module: 'governance.adf', occurrences: 5, correlatedFailures: 0, exactFailures: 1 }]);
  });

  it('counts exactFailures as the number of distinct fail events for a module, not the number of resolutions', () => {
    const res = resolutionEvent({ sessionId: 'sess-multi', resolvedModules: ['governance.adf'], triggerMatches: [] });
    const constraints = [
      constraintEvent({ sessionId: 'sess-multi', module: 'governance.adf', status: 'fail' }),
      constraintEvent({ sessionId: 'sess-multi', module: 'governance.adf', status: 'fail' }),
    ];
    const report = buildSuggestReport([res], [], 1, 60, 'events.ndjson', constraints);
    expect(report.loadedButViolated).toEqual([{ module: 'governance.adf', occurrences: 1, correlatedFailures: 0, exactFailures: 2 }]);
  });

  it('does not attribute an adf.constraint fail event to a module that was not resolved in that session', () => {
    const res = resolutionEvent({ sessionId: 'sess-9', resolvedModules: ['frontend.adf'], triggerMatches: [] });
    const constraints = [constraintEvent({ sessionId: 'sess-9', module: 'governance.adf', status: 'fail' })];
    const report = buildSuggestReport([res], [], 1, 60, 'events.ndjson', constraints);
    expect(report.loadedButViolated).toHaveLength(0);
  });

  it('ignores adf.constraint events with a pass/warn status', () => {
    const res = resolutionEvent({ sessionId: 'sess-9', resolvedModules: ['governance.adf'], triggerMatches: [] });
    const constraints = [constraintEvent({ sessionId: 'sess-9', module: 'governance.adf', status: 'pass' })];
    const report = buildSuggestReport([res], [], 1, 60, 'events.ndjson', constraints);
    expect(report.loadedButViolated).toHaveLength(0);
  });

  it('flags insufficientData when resolution events are below the threshold', () => {
    const report = buildSuggestReport([], [], 3, 60, 'events.ndjson');
    expect(report.insufficientData).toBe(true);
    expect(report.deadModules).toHaveLength(0);
    expect(report.nearMissKeywords).toHaveLength(0);
    expect(report.loadedButViolated).toHaveLength(0);
    expect(report.coOccurrenceCandidates).toHaveLength(0);
  });

  it('proposes a co-occurrence candidate when an unmatched keyword recurs alongside a genuinely triggered module', () => {
    const events = Array.from({ length: 3 }, () =>
      resolutionEvent({
        keywords: ['widget'],
        triggerMatches: [
          { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
        ],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.coOccurrenceCandidates).toEqual([
      { keyword: 'widget', module: 'frontend.adf', coOccurrences: 3, keywordOccurrences: 3, ambiguous: false },
    ]);
  });

  it('does not propose a co-occurrence candidate for a module that only default-loaded (not genuinely triggered)', () => {
    const events = Array.from({ length: 3 }, () =>
      resolutionEvent({
        keywords: ['widget'],
        resolvedModules: ['core.adf'],
        triggerMatches: [
          { module: 'core.adf', trigger: 'n/a', matched: true, matchedKeywords: [], loadReason: 'default' },
        ],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.coOccurrenceCandidates).toHaveLength(0);
  });

  it('marks a co-occurrence candidate ambiguous when two modules tie for the top count', () => {
    const events = Array.from({ length: 3 }, () =>
      resolutionEvent({
        keywords: ['widget'],
        triggerMatches: [
          { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
          { module: 'backend.adf', trigger: 'api', matched: true, matchedKeywords: ['api'], loadReason: 'trigger' },
        ],
      }),
    );
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.coOccurrenceCandidates).toHaveLength(2);
    expect(report.coOccurrenceCandidates.every((c) => c.ambiguous)).toBe(true);
  });

  it('does not propose a co-occurrence candidate below the occurrence threshold', () => {
    const events = [
      resolutionEvent({
        keywords: ['widget'],
        triggerMatches: [
          { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
        ],
      }),
    ];
    const report = buildSuggestReport(events, [], 3, 60, 'events.ndjson');
    expect(report.coOccurrenceCandidates).toHaveLength(0);
  });
});

describe('adfSuggestCommand', () => {
  const baseOptions: CLIOptions = {
    configPath: '.charter',
    format: 'json',
    ciMode: false,
    yes: false,
  };

  it('reports insufficientData for a missing telemetry file without crashing', () => {
    const tmp = tmpDir();
    process.chdir(tmp);

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, []);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { insufficientData: boolean; resolutionEvents: number };
    expect(report.insufficientData).toBe(true);
    expect(report.resolutionEvents).toBe(0);
  });

  it('reads real events.ndjson and applies --min-occurrences override', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });

    const res = resolutionEvent({
      triggerMatches: [{ module: 'analysis.adf', trigger: 'blast', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), [res, res].map((e) => JSON.stringify(e)).join('\n') + '\n');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, ['--min-occurrences', '2']);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { deadModules: Array<{ module: string }> };
    expect(report.deadModules).toEqual([{ module: 'analysis.adf', occurrences: 2 }]);
  });

  it('applies --window-minutes to widen the CLI-level join fallback', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });

    const now = new Date();
    const res = resolutionEvent({
      keywords: ['widget'],
      timestamp: now.toISOString(),
      triggerMatches: [{ module: 'frontend.adf', trigger: 'react', matched: false, matchedKeywords: [], loadReason: 'trigger' }],
    });
    const cmd = commandEvent({ success: false, exitCode: 1, timestamp: new Date(now.getTime() + 120 * 60_000).toISOString() });
    const lines = [res, res, res, cmd].map((e) => JSON.stringify(e)).join('\n') + '\n';
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), lines);

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, ['--window-minutes', '180']);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { nearMissKeywords: Array<{ keyword: string; correlatedFailures: number }> };
    expect(report.nearMissKeywords.find((f) => f.keyword === 'widget')?.correlatedFailures).toBe(3);
  });

  it('treats legacy events without an eventType discriminator as command events', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });

    // Pre-eventType telemetry event, exactly as recordTelemetryEvent wrote
    // it before this feature existed — no eventType field at all.
    const legacyEvent = {
      version: 1,
      timestamp: new Date().toISOString(),
      commandPath: 'validate',
      flags: [],
      format: 'json',
      ciMode: true,
      durationMs: 50,
      exitCode: 1,
      success: false,
    };
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), `${JSON.stringify(legacyEvent)}\n`);

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, []);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { resolutionEvents: number; commandEvents: number };
    expect(report.commandEvents).toBe(1);
    expect(report.resolutionEvents).toBe(0);
  });

  it('ignores malformed lines in events.ndjson instead of crashing', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), 'not json\n{"incomplete":\n');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, []);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { resolutionEvents: number; commandEvents: number };
    expect(report.resolutionEvents).toBe(0);
    expect(report.commandEvents).toBe(0);
  });

  it('reads adf.constraint fail events from events.ndjson and surfaces exact loaded-but-violated attribution', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });

    const res = resolutionEvent({ sessionId: 'sess-e2e', resolvedModules: ['governance.adf'], triggerMatches: [] });
    const constraint = constraintEvent({ sessionId: 'sess-e2e', module: 'governance.adf', metric: 'entry_loc', status: 'fail' });
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), [res, constraint].map((e) => JSON.stringify(e)).join('\n') + '\n');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, []);
    expect(exitCode).toBe(0);
    const report = JSON.parse(logs[0]) as { loadedButViolated: Array<{ module: string; exactFailures: number; correlatedFailures: number }> };
    expect(report.loadedButViolated).toEqual([{ module: 'governance.adf', occurrences: 1, correlatedFailures: 0, exactFailures: 1 }]);
  });

  it('prints a human-readable report in text format', () => {
    const tmp = tmpDir();
    process.chdir(tmp);

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand({ ...baseOptions, format: 'text' }, []);
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('charter adf suggest');
    expect(logs.join('\n')).toContain('Dead modules');
  });

  const MANIFEST_ADF = `ADF: 0.1

📦 DEFAULT_LOAD:
  - core.adf

📂 ON_DEMAND:
  - frontend.adf (Triggers on: React, CSS, UI)
  - backend.adf (Triggers on: API, Node, DB) [budget: 800]
`;

  function writeTelemetry(tmp: string, events: unknown[]): void {
    const telemetryDir = path.join(tmp, '.charter', 'telemetry');
    fs.mkdirSync(telemetryDir, { recursive: true });
    fs.writeFileSync(path.join(telemetryDir, 'events.ndjson'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }

  it('--emit-ops writes a REPLACE_BULLET op for a non-ambiguous co-occurrence candidate', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), MANIFEST_ADF);

    const res = resolutionEvent({
      keywords: ['react', 'widget'],
      triggerMatches: [
        { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const opsFile = path.join(tmp, 'ops.json');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const exitCode = adfSuggestCommand(baseOptions, ['--emit-ops', opsFile]);
    expect(exitCode).toBe(0);

    const ops = JSON.parse(fs.readFileSync(opsFile, 'utf-8')) as Array<{ op: string; section: string; index: number; value: string }>;
    expect(ops).toEqual([
      { op: 'REPLACE_BULLET', section: 'ON_DEMAND', index: 0, value: 'frontend.adf (Triggers on: React, CSS, UI, widget)' },
    ]);
  });

  it('merges two different keywords proposed for the same module into a single op, not two ops at the same index', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), MANIFEST_ADF);

    // "gizmo" and "widget" both recur alongside frontend.adf's "react" trigger —
    // applying two separate REPLACE_BULLET ops at the same index in sequence
    // would make the second clobber the first (this regressed once already).
    const res = resolutionEvent({
      keywords: ['react', 'gizmo', 'widget'],
      triggerMatches: [
        { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const opsFile = path.join(tmp, 'ops.json');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const exitCode = adfSuggestCommand(baseOptions, ['--emit-ops', opsFile]);
    expect(exitCode).toBe(0);

    const ops = JSON.parse(fs.readFileSync(opsFile, 'utf-8')) as Array<{ op: string; section: string; index: number; value: string }>;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toEqual({ op: 'REPLACE_BULLET', section: 'ON_DEMAND', index: 0, value: 'frontend.adf (Triggers on: React, CSS, UI, gizmo, widget)' });
  });

  it('preserves an existing [budget: n] suffix when emitting an op for that module', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), MANIFEST_ADF);

    const res = resolutionEvent({
      keywords: ['api', 'widget'],
      triggerMatches: [
        { module: 'backend.adf', trigger: 'api', matched: true, matchedKeywords: ['api'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const opsFile = path.join(tmp, 'ops.json');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    adfSuggestCommand(baseOptions, ['--emit-ops', opsFile]);

    const ops = JSON.parse(fs.readFileSync(opsFile, 'utf-8')) as Array<{ value: string }>;
    expect(ops[0].value).toBe('backend.adf (Triggers on: API, Node, DB, widget) [budget: 800]');
  });

  it('writes an empty ops array and reports the skip reason for an ambiguous candidate', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), MANIFEST_ADF);

    const res = resolutionEvent({
      keywords: ['react', 'api', 'widget'],
      triggerMatches: [
        { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
        { module: 'backend.adf', trigger: 'api', matched: true, matchedKeywords: ['api'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const opsFile = path.join(tmp, 'ops.json');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand(baseOptions, ['--emit-ops', opsFile]);
    expect(exitCode).toBe(0);

    const ops = JSON.parse(fs.readFileSync(opsFile, 'utf-8')) as unknown[];
    expect(ops).toEqual([]);

    const report = JSON.parse(logs[0]) as { skippedCandidates: Array<{ reason: string }> };
    expect(report.skippedCandidates.length).toBe(2);
    expect(report.skippedCandidates.every((s) => s.reason.includes('ambiguous'))).toBe(true);
  });

  it.each([
    ['is missing', undefined, /^manifest\.adf not found at /],
    ['cannot be parsed', 'ADF: 9.9\n', /could not be parsed: .*Unsupported ADF version/],
  ])('falls back to the triggers that fired and proposes no op when the manifest %s', (_name, manifest, reason) => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    if (manifest !== undefined) fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), manifest);

    const triggerMatches = [{ module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' as const }];
    writeTelemetry(tmp, Array.from({ length: 3 }, () => resolutionEvent({ keywords: ['react', 'reacts', 'widget'], triggerMatches })));

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(adfSuggestCommand(baseOptions, ['--emit-ops', 'ops.json'])).toBe(0);
    expect(warn.mock.calls.map(([msg]) => (msg as string).replace(/^Warning: /, ''))).toEqual([expect.stringMatching(reason)]);

    const report = JSON.parse(logs[0]) as { nearMissKeywords: Array<{ keyword: string }>; skippedCandidates: Array<{ keyword: string; reason: string }> };
    expect(report.nearMissKeywords.map((f) => f.keyword)).toEqual(['widget']);
    expect(report.skippedCandidates).toEqual([{ keyword: 'widget', module: 'frontend.adf', reason: expect.stringMatching(reason) as string }]);
    expect(JSON.parse(fs.readFileSync('ops.json', 'utf-8'))).toEqual([]);
  });

  describe('what words are compared with', () => {
    const triggerMatches = [{ module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' as const }];
    const NO_TRIGGERS = /has no on-demand triggers, but the log was recorded with some/;
    const suggest = (keywords: string[], content: string | undefined, matches: AdfResolutionEvent['triggerMatches'] = triggerMatches) => {
      const tmp = tmpDir();
      process.chdir(tmp);
      fs.mkdirSync('.ai');
      if (content !== undefined) fs.writeFileSync(path.join('.ai', 'manifest.adf'), content);
      writeTelemetry(tmp, [resolutionEvent({ keywords, triggerMatches: matches })]);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (const spy of [log, error]) spy.mockClear();
      expect(adfSuggestCommand({ ...baseOptions, format: 'text' }, [])).toBe(0);
      return { text: log.mock.calls.map(([msg]) => msg as string).join('\n'), warnings: error.mock.calls.map(([msg]) => msg as string) };
    };

    it('names it in the heading', () => {
      expect(suggest(['react', 'widget'], MANIFEST_ADF)).toMatchObject({ text: expect.stringContaining('(no trigger in the manifest matches this keyword)') as string, warnings: [] });
      expect(suggest(['react', 'widget'], undefined).text).toContain('(no trigger that matched in the log matches this keyword)');
    });

    it.each([
      ['an empty manifest', ''],
      ['a manifest without ON_DEMAND', 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n'],
      ['an ON_DEMAND section with conflict markers', MANIFEST_ADF.replace('  - frontend', '<<<<<<< HEAD\n  - frontend')],
    ])('warns about %s when the log was recorded with triggers', (_name, content) => {
      expect(suggest(['react', 'widget'], content).warnings).toEqual([expect.stringMatching(NO_TRIGGERS)]);
      expect(suggest(['widget'], content, []).warnings).toEqual([]);
    });

    it.each([['missing', undefined], ['empty', '']])('does not warn about a manifest that is %s when the log holds no unmatched words', (_name, content) => {
      expect(suggest(['react'], content).warnings).toEqual([]);
      expect(suggest(['React', 'the'], content).warnings).toEqual([]);
    });
  });

  it('does not write an ops file when --emit-ops is not passed, only shows the preview', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), MANIFEST_ADF);

    const res = resolutionEvent({
      keywords: ['react', 'widget'],
      triggerMatches: [
        { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = adfSuggestCommand({ ...baseOptions, format: 'text' }, []);
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('co-occurs');
    expect(fs.existsSync(path.join(tmp, 'ops.json'))).toBe(false);
  });

  it('respects a custom --ai-dir when locating manifest.adf for --emit-ops', () => {
    const tmp = tmpDir();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, 'custom-ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'custom-ai', 'manifest.adf'), MANIFEST_ADF);

    const res = resolutionEvent({
      keywords: ['react', 'widget'],
      triggerMatches: [
        { module: 'frontend.adf', trigger: 'react', matched: true, matchedKeywords: ['react'], loadReason: 'trigger' },
      ],
    });
    writeTelemetry(tmp, [res, res, res]);

    const opsFile = path.join(tmp, 'ops.json');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    adfSuggestCommand(baseOptions, ['--ai-dir', 'custom-ai', '--emit-ops', opsFile]);

    const ops = JSON.parse(fs.readFileSync(opsFile, 'utf-8')) as unknown[];
    expect(ops).toHaveLength(1);
  });
});
