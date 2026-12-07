/**
 * #474: doctor flags tracked context-refresh output (.ai/context.adf,
 * .ai/context.snapshot.json and .charter/repo-intel/), and scaffolding keeps
 * the two .ai files out of git through .ai/.gitignore. context-refresh
 * overwrites context.adf whatever it holds, so a hand-written module of that
 * name is flagged too, with a note on saving its text.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { doctorCommand } from '../commands/doctor';
import { adfCommand } from '../commands/adf';
import { bootstrapCommand } from '../commands/bootstrap';
import { ensureGeneratedContextGitignore, ensureSelfIgnoringDir } from '../commands/generated-context';
import { GENERATED_PATHS } from '../commands/git-fingerprint';

const originalCwd = process.cwd();
const tempDirs: string[] = [];
const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: false };
const textOptions: CLIOptions = { ...options, format: 'text' };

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
const SAVE_NOTE = 'git show ":./.ai/context.adf" > .ai/<name>.adf';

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

/** git in the cwd, isolated from the user's identity, hooks and signing config. */
function git(args: string[]): string {
  return execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.no-hooks', '-c', 'init.defaultBranch=main',
    ...args,
  ], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function gitAllowFail(args: string[]): void {
  try {
    git(args);
  } catch {
    // A merge that stops on conflicts exits non-zero.
  }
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

async function doctorJson(args: string[] = [], opts: CLIOptions = options) {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => logs.push(parts.map(String).join(' ')));
  const code = await doctorCommand(opts, args);
  vi.restoreAllMocks();
  const output = JSON.parse(logs.join('\n')) as { checks: Array<{ name: string; status: string; details: string }> };
  return { code, check: output.checks.find(check => check.name === 'generated context tracking') };
}

async function contextCheck(args: string[] = []) {
  return (await doctorJson(args)).check;
}

/** Console output of an async command, text and warnings together. */
async function captureText(run: () => Promise<unknown>): Promise<string> {
  const logs: string[] = [];
  const push = (...parts: unknown[]) => { logs.push(parts.map(String).join(' ')); };
  vi.spyOn(console, 'log').mockImplementation(push);
  vi.spyOn(console, 'warn').mockImplementation(push);
  try {
    await run();
  } finally {
    vi.restoreAllMocks();
  }
  return logs.join('\n');
}

describe('charter doctor: generated context tracking (#474)', () => {
  it('passes when none of the files is tracked', async () => {
    makeRepo();
    const check = await contextCheck();
    expect(check).toMatchObject({ status: 'PASS' });
    expect(check?.details).toBe('.ai/context.adf, .ai/context.snapshot.json and .charter/repo-intel/ are not tracked by git.');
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
    expect(check?.details).not.toContain(SAVE_NOTE);
    expect(check?.details).not.toContain('repo-intel');
  });

  it('flags the snapshot alone', async () => {
    makeRepo();
    git(['add', '.ai/context.snapshot.json']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/context.snapshot.json');
  });

  it('is also reported by doctor --adf-only, and tracking the files never changes the --ci exit code', async () => {
    makeRepo();
    const before = await doctorJson(['--adf-only'], { ...options, ciMode: true });
    expect(before.check?.status).toBe('PASS');
    git(['add', '.ai/context.adf', '.ai/context.snapshot.json']);
    const after = await doctorJson(['--adf-only'], { ...options, ciMode: true });
    expect(after.check?.status).toBe('INFO');
    expect(after.code).toBe(before.code);
  });

  it('flags a tracked hand-written context.adf, with a note on saving its text', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/context.adf');
    expect(check?.details).toContain('The tracked .ai/context.adf is not the generated snapshot');
    expect(check?.details).toContain(SAVE_NOTE);
  });

  it('still flags a committed hand-written module after context-refresh replaced it on disk', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    git(['commit', '-q', '-m', 'hand-written context module']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain(SAVE_NOTE);
  });

  it('lists each conflicted path once and still reads a conflicted context.adf from HEAD', async () => {
    makeRepo();
    git(['add', '.ai']);
    git(['commit', '-q', '-m', 'base']);
    git(['checkout', '-q', '-b', 'other']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), `${HAND_AUTHORED_CONTEXT_ADF}  - other\n`);
    fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{"version":2}\n');
    git(['commit', '-q', '-am', 'other']);
    git(['checkout', '-q', 'main']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), `${HAND_AUTHORED_CONTEXT_ADF}  - main\n`);
    fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{"version":3}\n');
    git(['commit', '-q', '-am', 'main']);
    gitAllowFail(['merge', '-q', 'other']);
    expect(git(['ls-files', '-u', '--', '.ai/context.adf', '.ai/context.snapshot.json']).trim().split('\n')).toHaveLength(6);

    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('2 generated context file(s) tracked by git: .ai/context.adf, .ai/context.snapshot.json');
    expect(check?.details).toContain('git rm --cached ".ai/context.adf" ".ai/context.snapshot.json"\n');
    expect(check?.details).toContain(SAVE_NOTE);
  });

  it('flags a tracked repo-intel snapshot with its own ignore entry', async () => {
    makeRepo();
    fs.mkdirSync(path.join('.charter', 'repo-intel'), { recursive: true });
    fs.writeFileSync(path.join('.charter', 'repo-intel', 'snapshot.json'), '{}\n');
    git(['add', '.charter/repo-intel/snapshot.json']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .charter/repo-intel/snapshot.json');
    expect(check?.details).toContain('Make sure they are ignored: add repo-intel/ to .charter/.gitignore\n');
    expect(check?.details).toContain('git rm --cached ".charter/repo-intel/snapshot.json"');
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

  it('ignores context.adf even when a hand-written module of that name is on disk', () => {
    const dir = tempDir('charter-ctx-ignore-');
    fs.writeFileSync(path.join(dir, 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    expect(ensureGeneratedContextGitignore(dir)).toBe('created');
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').split('\n')).toEqual(expect.arrayContaining(['context.adf', 'context.snapshot.json']));
  });

  it('leaves a name the user un-ignored with ! alone (no git repo)', () => {
    const dir = tempDir('charter-ctx-ignore-');
    fs.writeFileSync(path.join(dir, '.gitignore'), '!context.adf\n');
    expect(ensureGeneratedContextGitignore(dir)).toBe('updated');
    const lines = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').split('\n');
    expect(lines).toContain('context.snapshot.json');
    expect(lines).not.toContain('context.adf');
  });

  it('asks git inside a repo: a ! pattern is respected and a glob already covers both names', () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join('.ai', '.gitignore'), '*.json\n!context.snapshot.json\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('updated');
    const lines = fs.readFileSync(path.join('.ai', '.gitignore'), 'utf-8').split('\n');
    expect(lines).toContain('context.adf');
    expect(lines).not.toContain('context.snapshot.json');

    fs.writeFileSync(path.join('.ai', '.gitignore'), 'context.*\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('present');
    expect(fs.readFileSync(path.join('.ai', '.gitignore'), 'utf-8')).toBe('context.*\n');
  });

  it('counts an entry in the repo root .gitignore, and creates no .ai/.gitignore for it', () => {
    const repo = makeRepo();
    fs.writeFileSync('.gitignore', '.ai/context.adf\n.ai/context.snapshot.json\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('present');
    expect(fs.existsSync(path.join('.ai', '.gitignore'))).toBe(false);
  });
});

describe('ensureSelfIgnoringDir: .charter/repo-intel/ (#474)', () => {
  it('makes the directory ignore itself, and never rewrites an existing .gitignore', () => {
    makeRepo();
    const dir = path.join('.charter', 'repo-intel');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'snapshot.json'), '{}\n');
    ensureSelfIgnoringDir(dir);
    expect(git(['check-ignore', '.charter/repo-intel/snapshot.json']).trim()).toBe('.charter/repo-intel/snapshot.json');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'mine\n');
    ensureSelfIgnoringDir(dir);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe('mine\n');
  });

  it('is one of the generated paths the dirty check skips', () => {
    expect(GENERATED_PATHS).toEqual(['.ai/context.adf', '.ai/context.snapshot.json', '.charter/telemetry/', '.charter/repo-intel/']);
  });
});

describe('charter adf init and bootstrap write .ai/.gitignore (#474)', () => {
  function freshRepo(): string {
    const repo = tempDir('charter-adf-init-ctx-');
    process.chdir(repo);
    git(['init', '-q']);
    return repo;
  }

  it('git then ignores the files context-refresh writes', async () => {
    freshRepo();
    await captureText(() => adfCommand(options, ['init']));
    expect(fs.existsSync(path.join('.ai', '.gitignore'))).toBe(true);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{}\n');
    const ignored = git(['check-ignore', '.ai/context.adf', '.ai/context.snapshot.json']);
    expect(ignored.trim().split(/\r?\n/)).toEqual(['.ai/context.adf', '.ai/context.snapshot.json']);
  });

  it('lists a new .ai/.gitignore among the created files', async () => {
    freshRepo();
    const out = await captureText(() => adfCommand(textOptions, ['init']));
    expect(out).toContain('.ai/.gitignore      — Keeps context-refresh output out of git');
    expect(out).not.toContain('Added entries to');
  });

  it('says it added entries to an existing .ai/.gitignore, in text and JSON', async () => {
    freshRepo();
    fs.mkdirSync('.ai');
    fs.writeFileSync(path.join('.ai', '.gitignore'), 'scratch/\n');
    const out = await captureText(() => adfCommand(textOptions, ['init']));
    expect(out).toContain('Added entries to .ai/.gitignore (keeps context-refresh output out of git)');
    expect(out).not.toContain('.ai/.gitignore      —');
    expect(fs.readFileSync(path.join('.ai', '.gitignore'), 'utf-8').startsWith('scratch/\n')).toBe(true);

    fs.rmSync('.ai', { recursive: true, force: true });
    fs.mkdirSync('.ai');
    fs.writeFileSync(path.join('.ai', '.gitignore'), 'scratch/\n');
    const json = JSON.parse(await captureText(() => adfCommand(options, ['init']))) as { files: string[] };
    expect(json.files).toContain('.gitignore');
  });

  it('warns when .ai/.gitignore cannot be written, and still succeeds', async () => {
    freshRepo();
    fs.mkdirSync(path.join('.ai', '.gitignore'), { recursive: true });
    let code: unknown;
    const out = await captureText(async () => { code = await adfCommand(textOptions, ['init']); });
    expect(code).toBe(0);
    expect(out).toContain('Warning: Could not write .ai/.gitignore');
  });

  it('warns that context-refresh will replace a hand-written context.adf', async () => {
    freshRepo();
    fs.mkdirSync('.ai');
    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    const out = await captureText(() => adfCommand(textOptions, ['init']));
    expect(out).toContain('Warning: .ai/context.adf is not the generated snapshot');
  });

  it('reports the file under --force, created or appended to', async () => {
    freshRepo();
    await captureText(() => adfCommand(options, ['init']));
    fs.rmSync(path.join('.ai', '.gitignore'));
    expect(await captureText(() => adfCommand(textOptions, ['init', '--force']))).toContain('Created .ai/.gitignore (keeps context-refresh output out of git)');
    fs.writeFileSync(path.join('.ai', '.gitignore'), 'scratch/\n');
    expect(await captureText(() => adfCommand(textOptions, ['init', '--force']))).toContain('Added entries to .ai/.gitignore (keeps context-refresh output out of git)');
  });

  it('bootstrap writes it, and says Updated for an existing one', async () => {
    freshRepo();
    const args = ['--yes', '--preset', 'worker', '--skip-install', '--skip-doctor'];
    const created = await captureText(() => bootstrapCommand(textOptions, args));
    expect(created).toContain('Created .ai/.gitignore');
    expect(fs.readFileSync(path.join('.ai', '.gitignore'), 'utf-8').split('\n')).toEqual(expect.arrayContaining(['context.adf', 'context.snapshot.json']));

    fs.writeFileSync(path.join('.ai', '.gitignore'), 'scratch/\n');
    const updated = await captureText(() => bootstrapCommand(textOptions, args));
    expect(updated).toContain('Updated .ai/.gitignore');
    expect(updated).not.toContain('Created .ai/.gitignore');
  });
});
