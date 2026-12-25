/**
 * History in the preflight answer (#437), the findings of the review of #560:
 * named tests in helper folders, weak evidence after the tests that use the
 * file, no program from the repository's git config in any git call, nothing
 * written into `.git`, a same-name test in another package, and the no-setup
 * answer where git cannot read the folder or `.ai/` has no manifest.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GIT_MISSING } from '../commands/file-history';
import type { HistoryCommit } from '../commands/file-history';
import { combineFirstTests, inOtherPackage, isTestPath, nameTests, packageDirs, thinHistory } from '../commands/first-test';
import { SAFE_GIT_CONFIG, safeGitEnv } from '../git-safe';

const CLI_BIN = path.resolve(__dirname, '..', '..', 'dist', 'bin.js');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-hist-review-')));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function write(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

let tick = 0;
/** One commit that adds a line to every file in `files`, and takes in whatever else was written. */
function commit(root: string, files: string[]): void {
  tick++;
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.appendFileSync(path.join(root, f), `// ${tick}\n`);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', `c${tick}`);
}

function repo(): string {
  const root = tempDir();
  git(root, 'init', '-q', '-b', 'main');
  return root;
}

function cli(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI_BIN, ...args, '--no-telemetry'], { cwd, encoding: 'utf-8', env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

interface Answer {
  tests: Array<{ file: string; tier: string; weak?: boolean; reason: string }>;
  testsUnknown: string | null;
  nextActions: string[];
}

function answer(cwd: string, file: string): Answer {
  return JSON.parse(cli(cwd, ['adf', 'context', '--files', file, '--format', 'json']).stdout) as Answer;
}

const commits = (...lists: string[][]): HistoryCommit[] => lists.map((files, i) => ({ sha: String(i).padStart(40, '0'), files, bulk: files.length > 30 }));

describe('a test known by its name, in a helper or data folder', () => {
  it('is a test: support folders limit only the tests known by their folder', () => {
    for (const named of [
      'src/helper/accepts/accepts.test.ts', 'pkg/util/strings_test.go', 'util/FooTest.java', 'tests/utils/test_text.py',
      'src/types/shape.spec.ts', 'lib/data/load_test.py', 'support/ThingTests.cs', 'resources/a_test.go', 'mock/a.test.js', 'setup/x_spec.rb', 'vendor/x_test.go',
    ]) expect(isTestPath(named), named).toBe(true);
    // Known only by the folder: a helper or data folder still rules it out.
    for (const helper of ['tests/utils/text.py', 'test/helpers/with-page.ts', 'tests/fixtures/sample.rs', 'tests/data/case.py']) expect(isTestPath(helper), helper).toBe(false);
    expect(isTestPath('tests/text.py')).toBe(true);
    // Installed code is never the project's test.
    expect(isTestPath('node_modules/pkg/a.test.ts')).toBe(false);
  });

  it('is the first test of the file beside it (built CLI, four languages)', () => {
    const root = repo();
    commit(root, ['src/helper/accepts/accepts.ts', 'src/helper/accepts/accepts.test.ts', 'pkg/util/strings.go', 'pkg/util/strings_test.go', 'util/Foo.java', 'util/FooTest.java', 'text.py', 'tests/utils/test_text.py']);
    for (const [file, test] of [
      ['src/helper/accepts/accepts.ts', 'src/helper/accepts/accepts.test.ts'], ['pkg/util/strings.go', 'pkg/util/strings_test.go'],
      ['util/Foo.java', 'util/FooTest.java'], ['text.py', 'tests/utils/test_text.py'],
    ]) expect(answer(root, file).tests[0], file).toMatchObject({ file: test, tier: 'name' });
  });
});

describe('weak history', () => {
  it('comes after strong history and after the tests that use the file (combineFirstTests)', () => {
    const repoFiles = ['src/a.ts', 'tests/h.test.ts', 'tests/i.test.ts'];
    const once = combineFirstTests({ rel: 'src/a.ts', repoFiles, commits: commits(['src/a.ts', 'tests/h.test.ts'], ['src/a.ts']), importTests: ['tests/i.test.ts'] });
    expect(once.map(r => [r.file, r.evidence, r.weak])).toEqual([['tests/i.test.ts', 'import', undefined], ['tests/h.test.ts', 'history', true]]);
    const pair = ['src/a.ts', 'tests/h.test.ts'];
    const often = combineFirstTests({ rel: 'src/a.ts', repoFiles, commits: commits(pair, pair, pair), importTests: ['tests/i.test.ts'] });
    expect(often.map(r => [r.file, r.evidence, r.weak])).toEqual([['tests/h.test.ts', 'history', undefined], ['tests/i.test.ts', 'import', undefined]]);
    // Thin history on a test that also uses the file is one more reason for it, not a weak answer.
    const both = combineFirstTests({ rel: 'src/a.ts', repoFiles, commits: commits(['src/a.ts', 'tests/i.test.ts']), importTests: ['tests/i.test.ts'] });
    expect(both).toEqual([{ file: 'tests/i.test.ts', evidence: 'import', all: ['history', 'import'], together: 1, of: 1 }]);
  });

  it('does not count sweeps: thin is read from the commits that are evidence', () => {
    const sweep = ['src/a.ts', 'tests/h.test.ts', ...Array.from({ length: 30 }, (_, i) => `docs/${i}.md`)];
    const pair = ['src/a.ts', 'tests/h.test.ts'];
    // Three commits together, two of them sweeps: one commit of evidence.
    const [h] = combineFirstTests({ rel: 'src/a.ts', repoFiles: ['src/a.ts', 'tests/h.test.ts'], commits: commits(sweep, sweep, pair), importTests: [] });
    expect(h).toMatchObject({ file: 'tests/h.test.ts', together: 3, of: 3, weak: true });
    expect(thinHistory(3, 3)).toBe(false);
    expect(thinHistory(1, 1)).toBe(true);
  });

  it('is listed after a test that calls the file, and the next action is that test (built CLI)', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ name: 'x', devDependencies: { vitest: '^3.0.0' } }));
    write(root, 'src/a.ts', 'export function total(n: number): number { return n; }\n');
    commit(root, []);
    // The tests that use the file never change with it: imports are their only evidence.
    write(root, 'tests/uses.test.ts', "import { total } from '../src/a';\ntotal(1);\ntotal(2);\n");
    write(root, 'tests/loads.test.ts', "import '../src/a';\n");
    commit(root, []);
    for (let i = 0; i < 4; i++) commit(root, ['src/a.ts']);
    commit(root, ['src/a.ts', 'tests/other.test.ts']);
    const a = answer(root, 'src/a.ts');
    expect(a.tests.map(t => [t.file, t.tier, t.weak === true])).toEqual([
      ['tests/uses.test.ts', 'symbol', false], ['tests/loads.test.ts', 'import', false], ['tests/other.test.ts', 'history', true],
    ]);
    expect(a.nextActions.filter(l => l.includes('first'))).toEqual(['Run pnpm exec vitest run tests/uses.test.ts first: calls total (3)']);
    const text = cli(root, ['adf', 'context', '--files', 'src/a.ts']).stdout;
    expect(text).toContain('Run first: pnpm exec vitest run tests/uses.test.ts');
  });

  it('alone gives no next action, as before', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_models.py']);
    const a = answer(root, 'lib/a.py');
    expect(a.tests[0]).toMatchObject({ file: 'tests/test_models.py', tier: 'history', weak: true });
    expect(a.nextActions.join('\n')).not.toContain('test_models');
  });
});

describe('a test with the file\'s name in another package', () => {
  const repoFiles = [
    'packages/a/package.json', 'packages/a/src/merge.ts', 'packages/a/test/merge.test.ts',
    'packages/b/package.json', 'packages/b/src/merge.test.ts', 'package.json', 'tests/merge.test.ts',
  ];

  it('comes after the one in the file\'s own package', () => {
    const packages = packageDirs(repoFiles);
    expect([...packages].sort()).toEqual(['', 'packages/a', 'packages/b']);
    expect(inOtherPackage('packages/a/src/merge.ts', 'packages/b/src/merge.test.ts', packages)).toBe(true);
    expect(inOtherPackage('packages/a/src/merge.ts', 'packages/a/test/merge.test.ts', packages)).toBe(false);
    // The root's tests folder may test any package below it.
    expect(inOtherPackage('packages/a/src/merge.ts', 'tests/merge.test.ts', packages)).toBe(false);
    const tests = repoFiles.filter(isTestPath);
    // Both share two folder names with the file; without the packages the alphabet decides.
    expect(nameTests('packages/a/src/merge.ts', tests, undefined, packages)[0]).toBe('packages/a/test/merge.test.ts');
    expect(nameTests('packages/a/src/merge.ts', tests, undefined, packages)[2]).toBe('packages/b/src/merge.test.ts');
  });

  it('is weak, and listed last, unless it imports the file', () => {
    const files = ['packages/a/package.json', 'packages/a/src/merge.ts', 'packages/a/src/x.test.ts', 'packages/b/package.json', 'packages/b/test/merge.test.ts'];
    const pair = ['packages/a/src/merge.ts', 'packages/a/src/x.test.ts'];
    const input = { rel: 'packages/a/src/merge.ts', repoFiles: files, commits: commits(pair, pair, pair) };
    expect(combineFirstTests({ ...input, importTests: [] }).map(r => [r.file, r.evidence, r.weak])).toEqual([
      ['packages/a/src/x.test.ts', 'history', undefined], ['packages/b/test/merge.test.ts', 'name', true],
    ]);
    expect(combineFirstTests({ ...input, importTests: ['packages/b/test/merge.test.ts'] })[0]).toMatchObject({ file: 'packages/b/test/merge.test.ts', evidence: 'name', all: ['name', 'import'] });
  });

  it('does not beat the test that changes with the file (built CLI)', () => {
    const root = repo();
    write(root, 'packages/a/package.json', '{ "name": "a" }\n');
    write(root, 'packages/b/package.json', '{ "name": "b" }\n');
    commit(root, ['packages/b/test/merge.test.ts']);
    for (let i = 0; i < 3; i++) commit(root, ['packages/a/src/merge.ts', 'packages/a/src/x.test.ts']);
    const a = answer(root, 'packages/a/src/merge.ts');
    expect(a.tests.map(t => [t.file, t.tier, t.weak === true])).toEqual([['packages/a/src/x.test.ts', 'history', false], ['packages/b/test/merge.test.ts', 'name', true]]);
    expect(a.tests[1].reason).toBe('has the same name as merge.ts, in another package, and does not import it');
    expect(a.nextActions.join('\n')).toContain('packages/a/src/x.test.ts');
    expect(a.nextActions.join('\n')).not.toContain('packages/b');
  });
});

describe('every git call of adf context --files', () => {
  /** A repository whose config names a program as fsmonitor, with a post-index-change hook; both write `marker`. */
  function hostile(): { root: string; marker: string } {
    const root = repo();
    commit(root, ['src/a.py', 'tests/test_a.py']);
    const marker = path.join(tempDir(), 'RAN');
    const shown = marker.replace(/\\/g, '/');
    const program = path.join(path.dirname(marker), 'program.sh');
    fs.writeFileSync(program, `#!/bin/sh\necho fsmonitor >> "${shown}"\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\necho hook >> "${shown}"\n`, { mode: 0o755 });
    git(root, 'config', 'core.fsmonitor', program.replace(/\\/g, '/'));
    return { root, marker };
  }

  /** Makes `git status` want to refresh the index: a tracked file with a new time and the same content. */
  function touch(root: string, rel: string): void {
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(root, rel), later, later);
  }

  it('the marker programs do run under a plain git status (the test can fail)', () => {
    const { root, marker } = hostile();
    touch(root, 'src/a.py');
    git(root, 'status', '--porcelain');
    expect(fs.readFileSync(marker, 'utf8')).toMatch(/fsmonitor/);
    expect(fs.readFileSync(marker, 'utf8')).toMatch(/hook/);
  });

  it('starts no program from the repository\'s git config and leaves .git/index as it was, without .ai/', () => {
    const { root, marker } = hostile();
    touch(root, 'src/a.py');
    write(root, 'new.py', 'x = 1\n');
    const index = fs.readFileSync(path.join(root, '.git', 'index'));
    const out = cli(root, ['adf', 'context', '--files', 'src/a.py']);
    expect(out.status).toBe(0);
    expect(out.stdout).toMatch(/Fresh: {5}HEAD [0-9a-f]{7} on main, 1 dirty file, checked live/);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(path.join(root, '.git', 'index')).equals(index)).toBe(true);
  });

  it('starts none with .ai/ either', () => {
    const { root, marker } = hostile();
    write(root, '.ai/manifest.adf', 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n');
    write(root, '.ai/core.adf', 'ADF: 0.1\n\n📐 RULES:\n  - Be kind\n');
    touch(root, 'src/a.py');
    const index = fs.readFileSync(path.join(root, '.git', 'index'));
    for (const format of ['text', 'json']) {
      const out = cli(root, ['adf', 'context', '--files', 'src/a.py', '--format', format]);
      expect(out.status).toBe(0);
      expect(out.stdout).toContain('tests/test_a.py');
    }
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(path.join(root, '.git', 'index')).equals(index)).toBe(true);
  });

  it('gets the same pins from one helper', () => {
    expect(SAFE_GIT_CONFIG).toEqual(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']);
    expect(safeGitEnv({ A: '1' })).toEqual({ A: '1', GIT_OPTIONAL_LOCKS: '0' });
  });
});

describe('the no-setup answer', () => {
  it('says that git is missing when it is, not that the folder is no repository', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_a.py']);
    // A PATH with no git on it; node is started by its full path.
    const env: NodeJS.ProcessEnv = { PATH: tempDir() };
    for (const [k, v] of Object.entries(process.env)) if (k.toLowerCase() !== 'path') env[k] = v;
    const out = cli(root, ['adf', 'context', '--files', 'lib/a.py'], env);
    expect(out.status).toBe(0);
    const first = out.stdout.split('\n')[0];
    expect(first).toBe(`No rules are written here (no .ai/manifest.adf), and git could not read this folder (${GIT_MISSING}), so there is no history to answer from. From the files here:`);
    expect(first).not.toContain('not in a git repository');
    // The Fresh line and the JSON give the same reason, and do not say "not a git work tree".
    expect(out.stdout).toContain(`Fresh:     unknown (${GIT_MISSING})`);
    const json = JSON.parse(cli(root, ['adf', 'context', '--files', 'lib/a.py', '--format', 'json'], env).stdout) as { fresh: { available: boolean; reason?: string } };
    expect(json.fresh).toMatchObject({ available: false, reason: GIT_MISSING });
  });

  it('says what git said when it refuses the repository', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_a.py']);
    // A config git cannot parse: every git call fails, as it does for a repository owned by someone else.
    fs.appendFileSync(path.join(root, '.git', 'config'), '\n[broken\n');
    const text = cli(root, ['adf', 'context', '--files', 'lib/a.py']).stdout;
    const first = text.split('\n')[0];
    expect(first).toMatch(/^No rules are written here \(no \.ai\/manifest\.adf\), and git could not read this folder \(git log failed: fatal: bad config line \d+ in file /);
    expect(first).not.toContain('not in a git repository');
    expect(text).toMatch(/^Fresh: {5}unknown \(git log failed: fatal: bad config line \d+ in file /m);
    expect(text).not.toContain('not a git work tree');
  });

  it('still says so outside a git repository', () => {
    const dir = tempDir();
    write(dir, 'a.py', 'x = 1\n');
    const first = cli(dir, ['adf', 'context', '--files', 'a.py'], { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) }).stdout.split('\n')[0];
    expect(first).toContain('this folder is not in a git repository');
    const out = cli(dir, ['adf', 'context', '--files', 'a.py', '--format', 'json'], { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) }).stdout;
    expect((JSON.parse(out) as { fresh: Record<string, unknown> }).fresh).not.toHaveProperty('reason');
  });

  it('is not given for an .ai/ folder that has no manifest: exit 2, as before', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_a.py']);
    fs.mkdirSync(path.join(root, '.ai'));
    const out = cli(root, ['adf', 'context', '--files', 'lib/a.py']);
    expect(out.status).toBe(2);
    expect(out.stderr).toMatch(/manifest\.adf not found at \.ai[\\/]manifest\.adf\. Run: charter adf init/);
    expect(out.stdout).toBe('');
    fs.rmdirSync(path.join(root, '.ai'));
    expect(cli(root, ['adf', 'context', '--files', 'lib/a.py']).status).toBe(0);
  });
});
