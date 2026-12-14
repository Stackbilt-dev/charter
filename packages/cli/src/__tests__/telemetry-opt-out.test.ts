/**
 * #498: every Charter command appended to <config>/telemetry/events.ndjson,
 * with no way to turn it off. Telemetry stays on by default (#451 reads it);
 * --no-telemetry, CHARTER_TELEMETRY=0 and DO_NOT_TRACK turn it off.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import {
  recordAdfConstraintEvents,
  recordAdfResolutionEvent,
  recordTelemetryEvent,
  setTelemetryFlagOptOut,
  telemetryDisabled,
  telemetryOptOutWarning,
} from '../telemetry';

const originalCwd = process.cwd();
let tmp: string;
const LOG = path.join('.charter', 'telemetry', 'events.ndjson');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-telemetry-opt-out-'));
  process.chdir(tmp);
  // An opt-out in the developer's own environment must not decide these tests.
  vi.stubEnv('CHARTER_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  setTelemetryFlagOptOut(false);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const events = (): Array<Record<string, unknown>> =>
  fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];

describe('telemetry opt-out (#498)', () => {
  it('records by default', async () => {
    expect(await run(['--version'])).toBe(0);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ eventType: 'command', commandPath: 'quickstart', flags: ['--version'] });
  });

  it('--no-telemetry writes nothing, not even the directory, and the next run records again', async () => {
    expect(await run(['--version', '--no-telemetry'])).toBe(0);
    expect(fs.existsSync('.charter')).toBe(false);
    expect(await run(['--version'])).toBe(0);
    expect(events()).toHaveLength(1);
  });

  it('--no-telemetry is taken out before the command parses its arguments', async () => {
    fs.writeFileSync('package.json', JSON.stringify({ name: 'plain', version: '1.0.0' }));
    const logs: string[] = [];
    vi.mocked(console.log).mockImplementation((m?: unknown) => { logs.push(String(m ?? '')); });
    expect(await run(['score', '--no-telemetry', '--format', 'json'])).toBe(0);
    expect(() => JSON.parse(logs[0])).not.toThrow();
    expect(fs.existsSync('.charter')).toBe(false);
  });

  it.each([['0'], ['false'], ['OFF'], [' no ']])('CHARTER_TELEMETRY=%j turns it off', async value => {
    vi.stubEnv('CHARTER_TELEMETRY', value);
    expect(await run(['--version'])).toBe(0);
    expect(fs.existsSync('.charter')).toBe(false);
  });

  it.each([['1'], ['true'], ['yes']])('DO_NOT_TRACK=%j turns it off', async value => {
    vi.stubEnv('DO_NOT_TRACK', value);
    expect(await run(['--version'])).toBe(0);
    expect(fs.existsSync('.charter')).toBe(false);
  });

  it.each([
    [{ CHARTER_TELEMETRY: '1' }],
    [{ CHARTER_TELEMETRY: '' }],
    [{ CHARTER_TELEMETRY: 'on' }],
    [{ DO_NOT_TRACK: '0' }],
    [{ DO_NOT_TRACK: '' }],
    [{ DO_NOT_TRACK: 'false' }],
  ])('leaves it on for %j', async env => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    expect(telemetryDisabled()).toBe(false);
    expect(await run(['--version'])).toBe(0);
    expect(events()).toHaveLength(1);
  });

  it('covers the ADF resolution and constraint events too', () => {
    setTelemetryFlagOptOut(true);
    recordTelemetryEvent('.charter', { args: ['x'], format: 'text', ciMode: false, durationMs: 1, exitCode: 0 });
    recordAdfResolutionEvent('.charter', { task: 't', resolvedModules: ['core.adf'], triggerMatches: [] } as never);
    recordAdfConstraintEvents('.charter', { results: [{ module: 'core.adf', metric: 'm', status: 'fail' }] } as never);
    expect(fs.existsSync('.charter')).toBe(false);

    setTelemetryFlagOptOut(false);
    recordAdfConstraintEvents('.charter', { results: [{ module: 'core.adf', metric: 'm', status: 'fail' }] } as never);
    expect(events().length).toBeGreaterThan(0);
  });

  it.each([
    ['--no-telemetry=true', ''],
    ['--notelemetry', ''],
    ['', 'disabled'],
  ])('a near miss (%j, CHARTER_TELEMETRY=%j) records, and says so on stderr only', async (flag, value) => {
    vi.stubEnv('CHARTER_TELEMETRY', value);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run(['--version', ...(flag ? [flag] : [])])).toBe(0);
    expect(events()).toHaveLength(1);
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0]).toContain(flag || value);
    expect(err.mock.calls[0][0]).toContain('still recorded');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toContain('still recorded');
  });

  it('does not warn when telemetry is off anyway, or for values that mean on', () => {
    expect(telemetryOptOutWarning(['--no-telemetry=true'], { DO_NOT_TRACK: '1' })).toBeUndefined();
    expect(telemetryOptOutWarning(['score', '--format', 'json'], {})).toBeUndefined();
    for (const on of ['', '1', 'true', 'ON', ' yes ']) {
      expect(telemetryOptOutWarning([], { CHARTER_TELEMETRY: on })).toBeUndefined();
    }
  });

  it('a failing command with --no-telemetry still records nothing', async () => {
    await expect(run(['no-such-command', '--no-telemetry'])).rejects.toThrow();
    expect(fs.existsSync('.charter')).toBe(false);
  });
});
