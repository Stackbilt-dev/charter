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
// Each command on a line of its own with nothing after it, so it pastes as it is.
const SAVE_NOTE = 'Run:\n      git checkout-index --temp -- ".ai/context.adf"\n';
const SAVE_CONFLICT_NOTE = 'Run:\n      git checkout-index --stage=all --temp -- ".ai/context.adf"\n';
const SAVE_HEAD_NOTE = 'HEAD still has the text. Run these two commands:\n      git restore --staged -- ".ai/context.adf"\n      git checkout-index --temp -- ".ai/context.adf"\n';
/** A manifest that registers context.adf, as bootstrap did through 2.x. */
const REGISTERING_MANIFEST = 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - context.adf (Triggers on: context)\n';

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

/**
 * Run a printed `git checkout-index --temp` command; return each new file's
 * text (LF), read from the repository root, or null for a stage shown as '.'.
 */
function checkoutTempAll(args: string[]): Array<string | null> {
  const root = git(['rev-parse', '--show-toplevel']).trim();
  return git(['checkout-index', ...args]).split('\t')[0].split(' ')
    .map(name => (name === '.' ? null : fs.readFileSync(`${root}/${name}`, 'utf-8').replace(/\r\n/g, '\n')));
}

function checkoutTemp(args: string[]): string {
  return checkoutTempAll(args)[0]!;
}

function onDisk(): string {
  return fs.readFileSync(path.join('.ai', 'context.adf'), 'utf-8').replace(/\r\n/g, '\n');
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
    expect(check?.details).not.toContain('checkout-index');
    expect(check?.details).not.toContain('manifest.adf');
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
    expect(check?.details).toContain('a new file in the repository root and prints its name');
    expect(check?.details).toContain('Move <its name> to .ai/<name>.adf, and register <name>.adf in .ai/manifest.adf.');
  });

  it('gives nothing to save for an intent-to-add entry, whose text is only on disk', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '-N', '.ai/context.adf']);
    const check = await contextCheck();
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/context.adf');
    expect(check?.details).not.toContain('checkout-index');
  });

  it('from a package directory, says where the saved copy is relative to the working directory', async () => {
    makeRepo();
    fs.mkdirSync(path.join('pkg', '.ai'), { recursive: true });
    process.chdir('pkg');
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    const check = await contextCheck();
    expect(check?.details).toContain(SAVE_NOTE);
    expect(check?.details).toContain('a new file in the repository root (../ from here)');
    expect(check?.details).toContain('Move ../<its name> to .ai/<name>.adf');
    const [name] = git(['checkout-index', '--temp', '--', '.ai/context.adf']).split('\t');
    expect(fs.readFileSync(`../${name}`, 'utf-8').replace(/\r\n/g, '\n')).toBe(HAND_AUTHORED_CONTEXT_ADF);
  });

  it('its save command copies the staged text without touching edits on disk', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    fs.appendFileSync(path.join('.ai', 'context.adf'), '  - an edit not yet staged\n');
    expect((await contextCheck())?.details).toContain(SAVE_NOTE);
    expect(checkoutTemp(['--temp', '--', '.ai/context.adf'])).toBe(HAND_AUTHORED_CONTEXT_ADF);
    expect(onDisk()).toBe(`${HAND_AUTHORED_CONTEXT_ADF}  - an edit not yet staged\n`);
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

  it('reads HEAD when the generated snapshot is already staged over a committed hand-written module', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    git(['commit', '-q', '-m', 'hand-written context module']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    const check = await contextCheck();
    expect(check?.details).toContain('The tracked .ai/context.adf is not the generated snapshot in HEAD');
    expect(check?.details).toContain(SAVE_HEAD_NOTE);
    git(['restore', '--staged', '--', '.ai/context.adf']);
    expect(checkoutTemp(['--temp', '--', '.ai/context.adf'])).toBe(HAND_AUTHORED_CONTEXT_ADF);
    expect(onDisk()).toBe(GENERATED_CONTEXT_ADF);
  });

  it('lists each conflicted path once and saves every side of a conflicted context.adf', async () => {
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
    // Mid-merge the index has no single copy, so the command saves every side, and leaves the
    // conflict markers on disk.
    expect(check?.details).toContain(SAVE_CONFLICT_NOTE);
    const markers = onDisk();
    expect(markers).toContain('<<<<<<<');
    expect(checkoutTempAll(['--stage=all', '--temp', '--', '.ai/context.adf'])).toEqual([
      GENERATED_CONTEXT_ADF,
      `${HAND_AUTHORED_CONTEXT_ADF}  - main\n`,
      `${HAND_AUTHORED_CONTEXT_ADF}  - other\n`,
    ]);
    expect(onDisk()).toBe(markers);
  });

  it('mid-rebase, saves your own commit\'s text, even when the branch rebased onto holds the snapshot', async () => {
    makeRepo(HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai']);
    git(['commit', '-q', '-m', 'base']);
    git(['checkout', '-q', '-b', 'feature']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), `${HAND_AUTHORED_CONTEXT_ADF}  - mine\n`);
    git(['commit', '-q', '-am', 'mine']);
    git(['checkout', '-q', 'main']);
    fs.writeFileSync(path.join('.ai', 'context.adf'), GENERATED_CONTEXT_ADF);
    git(['commit', '-q', '-am', 'snapshot committed upstream']);
    git(['checkout', '-q', 'feature']);
    gitAllowFail(['rebase', 'main']);
    expect(git(['ls-files', '-u', '--', '.ai/context.adf']).trim().split('\n')).toHaveLength(3);

    const check = await contextCheck();
    expect(check?.details).toContain('The tracked .ai/context.adf is not the generated snapshot on one side of the conflict');
    expect(check?.details).toContain(SAVE_CONFLICT_NOTE);
    expect(check?.details).toContain('Mid-rebase, HEAD\'s is the branch being rebased onto');
    const [, ours, theirs] = checkoutTempAll(['--stage=all', '--temp', '--', '.ai/context.adf']);
    expect(ours).toBe(GENERATED_CONTEXT_ADF);
    expect(theirs).toBe(`${HAND_AUTHORED_CONTEXT_ADF}  - mine\n`);
  });

  it('flags a manifest that registers context.adf even when nothing is tracked', async () => {
    makeRepo();
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), REGISTERING_MANIFEST);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('are not tracked by git, but .ai/manifest.adf registers context.adf.');
    expect(check?.details).toContain('Remove the context.adf entry from .ai/manifest.adf');
  });

  it('with a tracked context.adf, says to drop the manifest entry, or to register the moved text in its place', async () => {
    makeRepo();
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), REGISTERING_MANIFEST);
    git(['add', '.ai/context.adf']);
    let check = await contextCheck();
    expect(check?.details).toContain('.ai/manifest.adf registers context.adf: remove that entry');

    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    git(['add', '.ai/context.adf']);
    check = await contextCheck();
    expect(check?.details).toContain('register <name>.adf in .ai/manifest.adf in place of context.adf.');
    expect(check?.details).not.toContain('remove that entry');
  });

  it('matches a differently-cased tracked path only when git ignores case', async () => {
    makeRepo();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: HAND_AUTHORED_CONTEXT_ADF, encoding: 'utf-8' }).trim();
    git(['update-index', '--add', '--cacheinfo', `100644,${blob},.ai/Context.adf`]);
    git(['config', 'core.ignorecase', 'false']);
    expect((await contextCheck())?.status).toBe('PASS');
    git(['config', 'core.ignorecase', 'true']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/Context.adf');
    expect(check?.details).toContain('The tracked .ai/Context.adf is not the generated snapshot');
  });

  it('fails closed instead of matching nothing under GIT_LITERAL_PATHSPECS', async () => {
    makeRepo();
    git(['add', '.ai/context.adf']);
    git(['config', 'core.ignorecase', 'true']);
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    try {
      expect(await contextCheck()).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('below the repository root, checks a package with its own ADF directory and skips anywhere else', async () => {
    makeRepo();
    git(['add', '.ai/context.adf']);
    expect((await contextCheck())?.status).toBe('INFO');
    fs.mkdirSync('sub');
    process.chdir('sub');
    expect(await contextCheck()).toBeUndefined();

    fs.mkdirSync(path.join('pkg', '.ai'), { recursive: true });
    process.chdir('pkg');
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
    fs.writeFileSync(path.join('.ai', 'context.snapshot.json'), '{}\n');
    expect((await contextCheck())?.status).toBe('PASS');
    git(['add', '.ai/context.snapshot.json']);
    const check = await contextCheck();
    expect(check?.status).toBe('INFO');
    expect(check?.details).toContain('1 generated context file(s) tracked by git: .ai/context.snapshot.json');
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

  it('does not count rules that live on one machine: .git/info/exclude and core.excludesFile', () => {
    const repo = makeRepo();
    fs.mkdirSync(path.join('.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join('.git', 'info', 'exclude'), 'context.*\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('created');
    expect(fs.readFileSync(path.join('.ai', '.gitignore'), 'utf-8').split('\n')).toEqual(expect.arrayContaining(['context.adf', 'context.snapshot.json']));

    fs.rmSync(path.join('.ai', '.gitignore'));
    fs.writeFileSync(path.join('.git', 'info', 'exclude'), '');
    const globalIgnore = path.join(tempDir('charter-global-ignore-'), '.gitignore');
    fs.writeFileSync(globalIgnore, 'context.*\n');
    git(['config', 'core.excludesFile', globalIgnore]);
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('created');

    // A relative excludes file named .gitignore, outside .ai/'s ancestors, is not committed either.
    fs.rmSync(path.join('.ai', '.gitignore'));
    fs.mkdirSync('ign');
    fs.writeFileSync(path.join('ign', '.gitignore'), 'context.*\n');
    git(['config', 'core.excludesFile', 'ign/.gitignore']);
    expect(git(['check-ignore', '-v', '.ai/context.adf']).split('\t')[0]).toMatch(/^ign\/\.gitignore:/);
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('created');
  });

  it('takes a ! pattern as an opt-in only when it names the file, not a broad glob', () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join('.ai', '.gitignore'), 'context.adf\n!*.json\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('updated');
    expect(git(['check-ignore', '.ai/context.snapshot.json']).trim()).toBe('.ai/context.snapshot.json');

    fs.writeFileSync(path.join('.ai', '.gitignore'), 'context.adf\n!/context.snapshot.json\n');
    expect(ensureGeneratedContextGitignore(path.join(repo, '.ai'))).toBe('present');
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

  it('plain adf init prints only the context warnings, not one per skipped file', async () => {
    freshRepo();
    fs.mkdirSync('.ai');
    fs.writeFileSync(path.join('.ai', 'core.adf'), 'custom content');
    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    const out = await captureText(() => adfCommand(textOptions, ['init']));
    expect(out).toContain('Warning: .ai/context.adf is not the generated snapshot');
    expect(out).toContain('    .ai/core.adf');
    expect(out).not.toContain('has custom content');
  });

  it('warns when the manifest registers context.adf', async () => {
    freshRepo();
    await captureText(() => adfCommand(options, ['init']));
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), REGISTERING_MANIFEST);
    let out = await captureText(() => adfCommand(textOptions, ['init', '--force']));
    expect(out).toContain('Warning: .ai/manifest.adf registers context.adf');
    expect(out).toContain('remove that entry');

    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    out = await captureText(() => adfCommand(textOptions, ['init', '--force']));
    expect(out).toContain('register that in .ai/manifest.adf in place of context.adf.');
    expect(out).not.toContain('remove that entry');
  });

  it('bootstrap never registers context.adf in the manifest, whatever it holds', async () => {
    freshRepo();
    fs.mkdirSync('.ai');
    fs.writeFileSync(path.join('.ai', 'context.adf'), HAND_AUTHORED_CONTEXT_ADF);
    fs.writeFileSync(path.join('.ai', 'extra.adf'), 'ADF: 0.1\n\nCONSTRAINTS:\n  - extra\n');
    const out = await captureText(() => bootstrapCommand({ ...textOptions, yes: true }, ['--preset', 'worker', '--skip-install', '--skip-doctor']));
    expect(out).toContain('Found 1 unregistered .adf module(s): extra.adf\n');
    const manifest = fs.readFileSync(path.join('.ai', 'manifest.adf'), 'utf-8');
    expect(manifest).toContain('extra.adf');
    expect(manifest).not.toContain('context.adf');
    expect(out).toContain('.ai/context.adf is not the generated snapshot');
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
