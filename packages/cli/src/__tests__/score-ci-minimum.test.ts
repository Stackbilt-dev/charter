/**
 * #497: `charter score --ci` failed below a hard-coded 60. The minimum now
 * comes from `--min <n>`, else `score.minimum` in .charter/config.json, else 60.
 * The generated workflow's vendor-file step is tested in ci-vendor-check.test.ts.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';

const originalCwd = process.cwd();
let tmp: string;
let out: string[];
let err: string[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-score-min-'));
  process.chdir(tmp);
  fs.writeFileSync('package.json', JSON.stringify({ name: 'plain', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync('README.md', '# Plain\n');
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { out.push(String(m ?? '')); });
  vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { err.push(String(m ?? '')); });
  vi.spyOn(process.stderr, 'write').mockImplementation((m: string | Uint8Array) => { err.push(String(m)); return true; });
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const config = (score: unknown): void => {
  fs.mkdirSync('.charter', { recursive: true });
  fs.writeFileSync('.charter/config.json', JSON.stringify({ score }, null, 2));
};

async function total(): Promise<number> {
  expect(await run(['score', '--format', 'json'])).toBe(0);
  return JSON.parse(out[0]).score.total as number;
}

describe('score --ci minimum (#497)', () => {
  it('defaults to 60', async () => {
    const score = await total();
    expect(score).toBeLessThan(60);
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', String(score), '--format', 'json'])).toBe(0);
  });

  it('--min sets it, at the score itself and one above', async () => {
    const score = await total();
    expect(score).toBeLessThan(100);
    expect(await run(['score', '--ci', '--min', String(score), '--format', 'json'])).toBe(0);
    expect(await run(['score', '--ci', '--min', String(score + 1), '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
  });

  it('score.minimum in .charter/config.json sets it, and --min overrides it', async () => {
    expect(await total()).toBeLessThan(100);
    config({ minimum: 100 });
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
    config({ minimum: 0 });
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(0);
  });

  it('says in text output why --ci failed', async () => {
    expect(await total()).toBeLessThan(100);
    out = [];
    expect(await run(['score', '--ci', '--min', '100', '--format', 'text'])).toBe(1);
    expect(out.join('\n')).toContain('Below the CI minimum of 100');
  });

  it.each([
    [['--min', 'abc']],
    [['--min', '101']],
    [['--min', '-1']],
    [['--min', '7.5']],
    [['--min']],
    [['--min', '--format']],
  ])('rejects a bad --min with exit 2: %j', async extra => {
    await expect(run(['score', '--ci', ...extra])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('--min') });
  });

  it.each([['high'], [150], [-5], [null]])('rejects a bad score.minimum with exit 2 under --ci: %j', async minimum => {
    config({ minimum });
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('score.minimum') });
  });

  it('rejects --min given twice with exit 2, rather than using the first', async () => {
    await expect(run(['score', '--ci', '--min', '0', '--min', '99'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('more than once') });
  });

  it('rejects --min=<n> with exit 2, rather than ignoring it and using 60', async () => {
    await expect(run(['score', '--ci', '--min=0'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('after a space') });
    await expect(run(['score', '--min=0'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2 });
  });

  it('rejects --min with --badge with exit 2, rather than ignoring it', async () => {
    await expect(run(['score', '--badge', '--ci', '--min', 'abc'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('--badge') });
  });

  it.each([[5], ['high'], [[75]], [null]])('rejects a score setting that is not an object with exit 2 under --ci: %j', async score => {
    config(score);
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('must be an object') });
  });

  it('reads a .charter/config.json that starts with a BOM, as Windows PowerShell 5.1 writes it', async () => {
    fs.mkdirSync('.charter', { recursive: true });
    fs.writeFileSync('.charter/config.json', '\uFEFF' + JSON.stringify({ score: { minimum: 0 } }));
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(0);
  });

  it('rejects --min without --ci with exit 2, rather than ignoring it', async () => {
    await expect(run(['score', '--min', '90'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('only applies with --ci') });
  });

  it('rejects a .charter/config.json that is not valid JSON with exit 2 under --ci, instead of using 60', async () => {
    fs.mkdirSync('.charter', { recursive: true });
    fs.writeFileSync('.charter/config.json', '{ "score": { "minimum": 0 }, }');
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('could not be read as JSON') });
    // --min does not need the file.
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
  });

  it('ignores score.minimum without --ci, so a bad value cannot break a plain report or the badge', async () => {
    config({ minimum: 'high' });
    expect(await run(['score', '--format', 'json'])).toBe(0);
    out = [];
    expect(await run(['score', '--badge'])).toBe(0);
  });
});
