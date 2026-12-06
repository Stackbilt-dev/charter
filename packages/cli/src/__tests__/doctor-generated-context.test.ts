/**
 * #474: doctor flags tracked context-refresh output (.ai/context.adf and
 * .ai/context.snapshot.json), and scaffolding keeps both out of git through
 * .ai/.gitignore. A hand-authored module named context.adf is never flagged
 * or ignored.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { doctorCommand } from '../commands/doctor';
import { adfCommand } from '../commands/adf';
import { ensureGeneratedContextGitignore } from '../commands/generated-context';

const originalCwd = process.cwd();
const tempDirs: string[] = [];
const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: false };

const GENERATED_CONTEXT_ADF = [
  'ADF: 0.1',
  '',
  'ROLE: Live session snapshot for warm-start context',
  '',
  'STATE:',
  '  GENERATED_AT: 2026-12-01T00:00:00.000Z',
  '  EXPIRES_AT: 2026-12-01T00:30:00.000Z',
  '  SOURCES_REQUESTED: git',
  '  SOURCES_USED: git',
  '  REPO_ROOT: /repo',
  '',
  'OPEN_WORK:',
  '  - Branch main',
  '',
  'RECENT_ACTIVITY:',
  '  - abc123 init',
  '',
  'PENDING_DECISIONS:',
  '  - none',
  '',
].join('\n');

const HAND_AUTHORED_CONTEXT_ADF = 'ADF: 0.1\n\nCONSTRAINTS [load-bearing]:\n  - Context handlers are pure\n';

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(args: string[]): void {
  execFileSync('git', args, { stdio: 'ignore' });
}

/** A git repo with a manifest and both generated files on disk. */
function makeRepo(contextAdf = GENERATED_CONTEXT_ADF): string {
  const repo = tempDir('charter-doctor-context-');
  process.chdir(repo);
  git(['init', '-q']);
  fs.mkdirSync('.ai');
  fs.writeFileSync(path.join('.ai', 'manifest.adf'), 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
  fs.writeFileSync(path.join('.ai', 'core.adf'), 'ADF: 0.1\n\nCONSTRAINTS:\n  - x\n');
  fs.writeFileSync(path.join('.ai', 'context.adf'), contextAdf);
  fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{"version":1}\n');
  return repo;
}

async function contextCheck(args: string[] = []) {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => logs.push(parts.map(String).join(' ')));
  await doctorCommand(options, args);
  vi.restoreAllMocks();
  const output = JSON.parse(logs.join('\n')) as { checks: Array<{ name: string; status: string; details: string }> };
  return output.checks.find(check => check.name === 'generated context tracking');
}

describe('charter doctor: generated context tracking (#474)', () => {
  it('passes when neither file is tracked', async () => {
    makeRepo();
    const check = await contextCheck();
    expect(check).toMatchObject({ status: 'PASS' });
    expect(check?.details).toContain('.ai/context.adf and .ai/context.snapshot.json are not tracked by git.');
  });

  it('flags both tracked files as INFO with the ignore-then-untrack remedy', async () => {
    makeRepo();
    git(['add', '.ai/context.adf', '.ai/context.snapshot.json']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('2 generated context file(s) tracked by git: .ai/context.adf, .ai/context.snapshot.json');
    expect(check?.details).toContain('add context.adf and context.snapshot.json to .ai/.gitignore');
    expect(check?.details).toContain('git rm --cached ".ai/context.adf" ".ai/context.snapshot.json"');
    expect(check?.details.indexOf('.gitignore')).toBeLessThan(check!.details.indexOf('git rm --cached'));
  });

  it('flags the snapshot alone', async () => {
    makeRepo();
    git(['add', '.ai/context.snapshot.json']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/context.snapshot.json');
  });

  it('is also reported by doctor --adf-only, and never fails --ci', async () => {
    makeRepo();
    git(['add', '.ai/context.adf', '.ai/context.snapshot.json']);
    expect((await contextCheck(['--adf-only']))?.status).toBe('INFO');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => logs.push(parts.map(String).join(' ')));
    const code = await doctorCommand({ ...options, ciMode: true }, ['--adf-only']);
    vi.restoreAllMocks();
    const out = JSON.parse(logs.join('\n')) as { checks: Array<{ name: string; status: string }> };
    expect(out.checks.find(c => c.name === 'generated context tracking')?.status).toBe('INFO');
    // Only this repo's other checks decide the exit code.
    expect(code).toBe(out.checks.some(c => c.status === 'WARN') ? 1 : 0);
  });

  it('never flags a tracked hand-authored module named context.adf', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    const check = await contextCheck();
    expect(check?.status).toBe('PASS');
  });

  it('judges context.adf by its staged content, not the working tree', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    expect((await contextCheck())?.status).toBe('PASS');
  });
});

describe('ensureGeneratedContextGitignore (#474)', () => {
  it('creates .ai/.gitignore with both entries, then is a no-op', () => {
    const dir = tempDir('charter-ctx-ignore-');
    expect(ensureGeneratedContextGitignore(dir)).toBe('created');
    const text = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
    expect(text.split('\n')).toEqual(expect.arrayContaining(['context.adf', 'context.snapshot.json']));
    expect(ensureGeneratedContextGitignore(dir)).toBe('present');
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe(text);
  });

  it('appends only missing entries and keeps existing lines byte-for-byte', () => {
    const dir = tempDir('charter-ctx-ignore-');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.adf\r\n/context.snapshot.json');
    expect(ensureGeneratedContextGitignore(dir)).toBe('updated');
    const text = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
    expect(text.startsWith('secret.adf\r\n/context.snapshot.json\n')).toBe(true);
    expect(text.split('\n').filter(l => l.trim() === 'context.adf')).toHaveLength(1);
    expect(text).not.toMatch(/^context\.snapshot\.json$/m);
  });

  it('never ignores a hand-authored context.adf', () => {
    const dir = tempDir('charter-ctx-ignore-');
    fs.writeFileSync(path.join(dir, 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    expect(ensureGeneratedContextGitignore(dir)).toBe('created');
    const lines = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').split('\n');
    expect(lines).toContain('context.snapshot.json');
    expect(lines).not.toContain('context.adf');
  });

  it('still ignores a generated context.adf already on disk', () => {
    const dir = tempDir('charter-ctx-ignore-');
    fs.writeFileSync(path.join(dir, 'context.adf'), GENERATED_CONTEXT_ADF);
    ensureGeneratedContextGitignore(dir);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').split('\n')).toContain('context.adf');
  });
});

describe('charter adf init writes .ai/.gitignore (#474)', () => {
  it('git then ignores the files context-refresh writes', async () => {
    const repo = tempDir('charter-adf-init-ctx-');
    process.chdir(repo);
    git(['init', '-q']);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await adfCommand(options, ['init']);
    vi.restoreAllMocks();
    expect(fs.existsSync(path.join('.ai', '.gitignore'))).toBe(true);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{}\n');
    const ignored = execFileSync('git', ['check-ignore', '.ai/context.adf', '.ai/context.snapshot.json'], { encoding: 'utf-8' });
    expect(ignored.trim().split(/\r?\n/)).toEqual(['.ai/context.adf', '.ai/context.snapshot.json']);
  });
});
