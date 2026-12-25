/**
 * History in the preflight answer (#437), the findings of the review of #560:
 * named tests in helper folders, weak evidence after the tests that use the
 * file, no program from the repository's git config in any git call, nothing
 * written into `.git`, a same-name test in another package, and the no-setup
 * answer where git cannot read the folder or `.ai/` has no manifest. Then the
 * second review: vendored tests and test input, a same-name test that does
 * not import the file, config text that made a regular expression slow, a
 * bare repository planted in the work tree, and the words for "no command".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GIT_MISSING, treelessFilter } from '../commands/file-history';
import type { HistoryCommit } from '../commands/file-history';
import { combineFirstTests, inFixtureFolder, inOtherPackage, isTestPath, nameTests, packageDirs, thinHistory } from '../commands/first-test';
import { createTestCommands } from '../commands/test-command';
import { UNKNOWN_RUNNER } from '../commands/test-files';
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
      'src/types/shape.spec.ts', 'lib/data/load_test.py', 'support/ThingTests.cs', 'resources/a_test.go', 'mock/a.test.js', 'setup/x_spec.rb',
    ]) expect(isTestPath(named), named).toBe(true);
    // Known only by the folder: a helper or data folder still rules it out.
    for (const helper of ['tests/utils/text.py', 'test/helpers/with-page.ts', 'tests/fixtures/sample.rs', 'tests/data/case.py']) expect(isTestPath(helper), helper).toBe(false);
    expect(isTestPath('tests/text.py')).toBe(true);
    // Installed or vendored code and test input are never the project's tests, however they are named.
    for (const outside of ['node_modules/pkg/a.test.ts', 'vendor/x_test.go', 'vendor/github.com/z/client/client_test.go', 'pkg/testdata/client_test.go', 'vendor/lib/tests/a.py']) {
      expect(isTestPath(outside), outside).toBe(false);
    }
    // Except for a file that is itself under a folder of that name: a project whose own source is there.
    expect(isTestPath('vendor/x_test.go', 'vendor/x.go')).toBe(true);
    expect(isTestPath('vendor/x_test.go', 'vendors/x.go')).toBe(false);
    // A folder of the same name elsewhere can be the mirrored test tree; a folder of another name is not.
    expect(isTestPath('test/vendor/x_test.go', 'src/vendor/x.go')).toBe(true);
    expect(isTestPath('vendor/testdata/x_test.go', 'vendor/x.go')).toBe(false);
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
    const tests = repoFiles.filter(f => isTestPath(f));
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
    expect(a.tests[1].reason).toBe('has the same name as merge.ts, in another package, and Charter found no import of it');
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
    expect(SAFE_GIT_CONFIG).toEqual(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit']);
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

describe('vendored code and test input', () => {
  it('give no first test, by name, folder, history or import (built CLI)', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ name: 'x', devDependencies: { vitest: '^3.0.0' } }));
    write(root, 'pnpm-lock.yaml', '');
    write(root, 'src/client.ts', 'export function go(): number { return 1; }\n');
    write(root, 'test/all.test.ts', "import { go } from '../src/client';\ngo();\ngo();\n");
    // One that imports the file, one with its name, one known by its folder: all in every commit of the file.
    write(root, 'vendor/lib/uses.test.ts', "import { go } from '../../src/client';\ngo();\n");
    for (let i = 0; i < 3; i++) commit(root, ['src/client.ts', 'vendor/lib/client.test.ts', 'vendor/lib/uses.test.ts', 'testdata/client.test.ts', 'node_modules/p/client.test.ts']);
    const a = answer(root, 'src/client.ts');
    expect(a.tests.map(t => t.file)).toEqual(['test/all.test.ts']);
    expect(a.nextActions.filter(l => l.includes('first'))).toEqual(["Run pnpm exec vitest run test/all.test.ts first: changed together in 1 of this file's last 3 commits; calls go (3)"]);
  });

  it('give none in Go either, and the project\'s own test is first', () => {
    const root = repo();
    write(root, 'go.mod', 'module example.com/x\n');
    commit(root, ['vendor/github.com/z/client/client_test.go', 'testdata/client_test.go']);
    for (let i = 0; i < 3; i++) commit(root, ['pkg/client.go', 'pkg/all_test.go']);
    const a = answer(root, 'pkg/client.go');
    expect(a.tests.map(t => [t.file, t.tier])).toEqual([['pkg/all_test.go', 'history']]);
    expect(a.nextActions.join('\n')).not.toMatch(/vendor|testdata/);
  });

  it('say unknown when they are all there is, and still answer for a file under the same folder', () => {
    const root = repo();
    write(root, 'go.mod', 'module example.com/x\n');
    commit(root, ['client.go', 'vendor/z/client.go', 'vendor/z/client_test.go']);
    expect(answer(root, 'client.go')).toMatchObject({ tests: [], testsUnknown: 'no test has this file\'s name, and none changed with it in its 1 commit' });
    const own = answer(root, 'vendor/z/client.go');
    expect(own.tests[0]).toMatchObject({ file: 'vendor/z/client_test.go', tier: 'name' });
    expect(own.tests[0].weak).toBeUndefined();
    // The test file itself is still the test to run when it is the one asked about.
    expect(answer(root, 'vendor/z/client_test.go').tests[0]).toMatchObject({ file: 'vendor/z/client_test.go', tier: 'seed' });
  });
});

describe('a project\'s own folder named vendor', () => {
  it('finds its tests in a mirrored tree, in any language (built CLI)', () => {
    const root = repo();
    const pairs = [
      ['src/vendor/pricing.ts', 'test/vendor/pricing.test.ts'],
      ['src/main/java/com/shop/vendor/VendorService.java', 'src/test/java/com/shop/vendor/VendorServiceTest.java'],
      ['app/models/vendor/invoice.rb', 'spec/models/vendor/invoice_spec.rb'],
      ['app/vendor/orders.py', 'tests/vendor/test_orders.py'],
    ];
    write(root, 'src/vendor/pricing.ts', 'export const price = (): number => 1;\n');
    write(root, 'test/vendor/pricing.test.ts', "import { price } from '../../src/vendor/pricing';\nprice();\n");
    commit(root, pairs.slice(1).flat());
    for (const [file, test] of pairs) {
      const [first] = answer(root, file).tests;
      expect(first, file).toMatchObject({ file: test });
      expect(first.weak, file).toBeUndefined();
    }
  }, 30_000);
});

describe('a test with the file\'s name that does not import it', () => {
  it('is weak in a fixture or mock folder (combineFirstTests)', () => {
    expect(inFixtureFolder('src/client.ts', 'fixtures/app/client.test.ts')).toBe(true);
    expect(inFixtureFolder('src/client.ts', 'test/__mocks__/client.test.ts')).toBe(true);
    expect(inFixtureFolder('fixtures/app/client.ts', 'fixtures/app/client.test.ts')).toBe(false);
    expect(inFixtureFolder('src/client.ts', 'src/client.test.ts')).toBe(false);
    const repoFiles = ['src/client.py', 'fixtures/app/test_client.py', 'tests/test_all.py'];
    const pair = ['src/client.py', 'tests/test_all.py'];
    const ranked = combineFirstTests({ rel: 'src/client.py', repoFiles, commits: commits(pair, pair, pair), importTests: [] });
    expect(ranked.map(r => [r.file, r.evidence, r.weak, r.nameOnly])).toEqual([
      ['tests/test_all.py', 'history', undefined, undefined], ['fixtures/app/test_client.py', 'name', true, 'fixture'],
    ]);
    // Without the fixture folder the name is the first evidence, as before.
    const plain = combineFirstTests({ rel: 'src/client.py', repoFiles: ['src/client.py', 'tests/test_client.py', 'tests/test_all.py'], commits: commits(pair, pair, pair), importTests: [] });
    expect(plain[0]).toMatchObject({ file: 'tests/test_client.py', evidence: 'name' });
    expect(plain[0].weak).toBeUndefined();
  });

  it('does not come before a test that uses the file\'s symbols (combineFirstTests)', () => {
    const repoFiles = ['a/src/parser.ts', 'a/test/all.test.ts', 'b/test/parser.test.ts'];
    const input = { rel: 'a/src/parser.ts', repoFiles, commits: commits(['a/src/parser.ts']) };
    expect(combineFirstTests({ ...input, importTests: ['a/test/all.test.ts'] }).map(r => [r.file, r.evidence, r.weak, r.nameOnly])).toEqual([
      ['a/test/all.test.ts', 'import', undefined, undefined], ['b/test/parser.test.ts', 'name', true, 'unused'],
    ]);
    // One that imports the file keeps its place, and so does every same-name test where no test uses the file.
    expect(combineFirstTests({ ...input, importTests: ['a/test/all.test.ts'], tieBreak: ['a/test/all.test.ts', 'b/test/parser.test.ts'] })[0]).toMatchObject({ file: 'b/test/parser.test.ts', evidence: 'name' });
    const none = combineFirstTests({ ...input, importTests: [] });
    expect(none[0]).toMatchObject({ file: 'b/test/parser.test.ts', evidence: 'name' });
    expect(none[0].weak).toBeUndefined();
    // Nor is one that reaches the file through another module: a command's own test that calls the entry point.
    const own = combineFirstTests({ ...input, importTests: ['a/test/all.test.ts'], reachTests: ['b/test/parser.test.ts'] });
    expect(own[0]).toMatchObject({ file: 'b/test/parser.test.ts', evidence: 'name' });
    expect(own[0].weak).toBeUndefined();
  });

  it('keeps its place when it enters through another module, also beyond the listed ones (built CLI)', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ name: 'x', devDependencies: { vitest: '^3.0.0' } }));
    write(root, 'src/populate.ts', 'export function populate(): number { return 1; }\n');
    write(root, 'src/main.ts', "import { populate } from './populate';\nexport const main = (): number => populate();\n");
    write(root, 'test/merge.test.ts', "import { populate } from '../src/populate';\npopulate();\n");
    for (const n of ['a', 'b', 'c', 'd', 'populate']) write(root, `test/${n}.test.ts`, "import { main } from '../src/main';\nmain();\n");
    commit(root, []);
    const a = answer(root, 'src/populate.ts');
    expect(a.tests[0]).toMatchObject({ file: 'test/populate.test.ts' });
    expect(a.tests[0].weak).toBeUndefined();
    expect(a.tests[0].reason).toMatch(/^has the same name as populate\.ts(;|$)/);
  });

  it('is never said not to import the file where Charter has not looked, or where it imports types (built CLI)', () => {
    const root = repo();
    write(root, 'core/pom.xml', '<project/>\n');
    write(root, 'core-tests/pom.xml', '<project/>\n');
    write(root, 'core/src/main/java/a/Foo.java', 'package a; public class Foo {}\n');
    write(root, 'core-tests/src/test/java/b/FooTest.java', 'package b; import a.Foo; class FooTest {}\n');
    write(root, 'src/client.py', 'def go(): pass\n');
    write(root, 'tests/fixtures/test_client.py', 'from src.client import go\n');
    write(root, 'ts/parser.ts', 'export interface P { a: number }\nexport const parse = (): number => 1;\n');
    write(root, 'ts/parser.test.ts', "import type { P } from './parser';\nconst p: P = { a: 1 };\n");
    write(root, 'ts/all.test.ts', "import { parse } from './parser';\nparse();\n");
    commit(root, []);
    const reason = (file: string, test: string): string | undefined => answer(root, file).tests.find(t => t.file === test)?.reason;
    expect(reason('core/src/main/java/a/Foo.java', 'core-tests/src/test/java/b/FooTest.java')).toMatch(/^has the same name as Foo\.java, in another package(;|$)/);
    expect(reason('src/client.py', 'tests/fixtures/test_client.py')).toMatch(/^has the same name as client\.py, in a fixture or mock folder(;|$)/);
    expect(reason('ts/parser.ts', 'ts/parser.test.ts')).toMatch(/^has the same name as parser\.ts, but imports only types from it(;|$)/);
  }, 30_000);

  it('is listed after the test that calls the file, with both reasons (built CLI, no package.json per package)', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ name: 'x', devDependencies: { vitest: '^3.0.0' } }));
    write(root, 'pnpm-lock.yaml', '');
    write(root, 'packages/a/src/parser.ts', 'export function parseThing(): number { return 1; }\n');
    write(root, 'packages/a/test/all.test.ts', "import { parseThing } from '../src/parser';\nparseThing();\nparseThing();\n");
    write(root, 'packages/b/test/parser.test.ts', "test('x', () => {});\n");
    write(root, 'fixtures/app/parser.test.ts', "test('y', () => {});\n");
    commit(root, []);
    const a = answer(root, 'packages/a/src/parser.ts');
    expect(a.tests.map(t => [t.file, t.tier, t.weak === true])).toEqual([
      ['packages/a/test/all.test.ts', 'symbol', false], ['fixtures/app/parser.test.ts', 'history', true], ['packages/b/test/parser.test.ts', 'history', true],
    ]);
    expect(a.tests[1].reason).toBe('has the same name as parser.ts, in a fixture or mock folder, and Charter found no import of it; changed together in its only commit');
    expect(a.tests[2].reason).toBe('has the same name as parser.ts, but Charter found no import of it; changed together in its only commit');
    expect(a.nextActions.filter(l => l.includes('first'))).toEqual(['Run pnpm exec vitest run packages/a/test/all.test.ts first: changed together in its only commit; calls parseThing (3)']);
  });
});

describe('config text with very many blank lines', () => {
  const blank = '\n'.repeat(400_000);

  it('does not slow the Cargo.toml read', () => {
    const root = tempDir();
    write(root, 'Cargo.toml', `${blank}  [package]\nname = "x"\n`);
    write(root, 'ws/Cargo.toml', `${blank}[workspace]\n`);
    const started = Date.now();
    expect(createTestCommands(root).commandFor('tests/a.rs')).toEqual({ command: 'cargo test --test a' });
    expect(createTestCommands(root).commandFor('ws/tests/a.rs').command).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('does not slow the partial-clone check of .git/config', () => {
    const root = tempDir();
    write(root, '.git/config', `[core]\n\tbare = false\n${blank}[remote "origin"]\n\t promisor = true\n\t PartialCloneFilter = tree:0\n`);
    const other = tempDir();
    write(other, '.git/config', `[core]\n\tbare = false\n${blank}# partialclonefilter = tree:0\n`);
    const started = Date.now();
    expect(treelessFilter(root)).toBe(true);
    expect(treelessFilter(other)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('a bare repository planted in the work tree', () => {
  it('is not taken for the repository: its clean filter does not run (built CLI, after a plain clone)', () => {
    const marker = path.join(tempDir(), 'RAN').replace(/\\/g, '/');
    const program = path.join(path.dirname(marker), 'filter.sh').replace(/\\/g, '/');
    fs.writeFileSync(program, `#!/bin/sh\necho "$1" >> "${marker}"\ncat\n`, { mode: 0o755 });
    // A repository whose files are a second repository's git directory: HEAD, config, objects, refs, index.
    const inner = repo();
    write(inner, '.gitattributes', '*.py filter=z\n');
    write(inner, 'a.py', 'x = 1\n');
    commit(inner, []);
    const origin = repo();
    const evil = path.join(origin, 'evil');
    fs.cpSync(path.join(inner, '.git'), evil, { recursive: true });
    fs.rmSync(path.join(evil, 'hooks'), { recursive: true, force: true });
    fs.writeFileSync(path.join(evil, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n[filter "z"]\n\tclean = sh ${program} clean\n`);
    write(origin, 'evil/.gitattributes', '*.py filter=z\n');
    write(origin, 'evil/a.py', 'x = 1\n');
    commit(origin, []);
    const clone = path.join(tempDir(), 'clone');
    git(path.dirname(clone), 'clone', '-q', `file://${origin.replace(/\\/g, '/')}`, clone);
    const planted = path.join(clone, 'evil');
    // Same size, new content and time: git status has to run the clean filter to compare it.
    fs.writeFileSync(path.join(planted, 'a.py'), 'x = 2\n');

    const out = cli(planted, ['adf', 'context', '--files', 'a.py']);
    expect(out.status).toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
    expect(out.stdout).toMatch(/git could not read this folder \(git log failed: fatal: cannot use bare repository/);
    // From the clone's root the answer is the clone's own, as before.
    const parent = cli(clone, ['adf', 'context', '--files', 'evil/a.py']);
    expect(parent.stdout).toMatch(/Fresh: {5}HEAD [0-9a-f]{7} on main, 1 dirty file \(incl\. this file\), checked live/);
    expect(fs.existsSync(marker)).toBe(false);
    // The test can fail: without the pin git takes the folder for a repository and runs the filter.
    git(planted, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'status', '--porcelain');
    expect(fs.readFileSync(marker, 'utf8')).toContain('clean');
  });

  it('leaves a linked work tree and a submodule answering as before', () => {
    const root = repo();
    commit(root, ['src/a.py', 'tests/test_a.py']);
    const sub = repo();
    commit(sub, ['b.py', 'test_b.py']);
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', `file://${sub.replace(/\\/g, '/')}`, 'sub');
    git(root, 'commit', '-q', '-m', 'sub');
    const linked = path.join(tempDir(), 'wt');
    git(root, 'worktree', 'add', '-q', linked, '-b', 'wt');
    for (const [cwd, file, test, branch] of [[linked, 'src/a.py', 'tests/test_a.py', 'wt'], [path.join(root, 'sub'), 'b.py', 'test_b.py', 'main'], [path.join(root, 'src'), 'a.py', 'tests/test_a.py', 'main']]) {
      const text = cli(cwd, ['adf', 'context', '--files', file]).stdout;
      expect(text, cwd).toContain(`the first test is "${test}"`);
      expect(text, cwd).toMatch(new RegExp(`Fresh: {5}HEAD [0-9a-f]{7} on ${branch}, tree clean, checked live`));
    }
  });
});

describe('a test for which Charter has no command', () => {
  it('says that of Charter, not that the repository names no runner', () => {
    expect(UNKNOWN_RUNNER).toBe('Charter knows no command for this test');
    const root = repo();
    write(root, 'build.gradle', "plugins { id 'java' }\n");
    write(root, 'package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
    commit(root, ['src/main/java/Foo.java', 'src/test/java/FooTest.java', 'lib/a.js', 'test/a.test.js']);
    for (const [file, test] of [['src/main/java/Foo.java', 'src/test/java/FooTest.java'], ['lib/a.js', 'test/a.test.js']]) {
      const out = cli(root, ['adf', 'context', '--files', file, '--format', 'json']).stdout;
      expect(out).not.toMatch(/no runner is named|names the test runner/);
      const a = JSON.parse(out) as Answer;
      expect(a.tests[0]).toMatchObject({ file: test, command: null, commandNote: 'Not shown as a command: Charter knows no command for this test.' });
      expect(a.nextActions.find(l => l.includes('first test'))).toContain(`with no command shown because ${UNKNOWN_RUNNER}: `);
      const text = cli(root, ['adf', 'context', '--files', file]).stdout;
      expect(text).toContain(`; ${UNKNOWN_RUNNER}`);
      expect(text).not.toMatch(/no runner is named|names the test runner/);
    }
  });
});

describe('a test that imports the file and uses none of its symbols', () => {
  it('is not called weak evidence: no weak in JSON, a next action, and the reason says what it is', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ name: 'x', devDependencies: { vitest: '^3.0.0' } }));
    write(root, 'pnpm-lock.yaml', '');
    write(root, 'src/x.ts', 'export const x = 1;\n');
    write(root, 'src/imp.test.ts', "import './x';\ntest('t', () => {});\n");
    commit(root, []);
    const a = answer(root, 'src/x.ts');
    const reason = 'changed together in its only commit; imports x.ts directly but none of its exported symbols';
    expect(a.tests).toHaveLength(1);
    expect(a.tests[0]).toMatchObject({ file: 'src/imp.test.ts', tier: 'import', reason });
    expect(a.tests[0].weak).toBeUndefined();
    expect(a.nextActions.filter(l => l.includes('first'))).toEqual([`Run pnpm exec vitest run src/imp.test.ts first: ${reason}`]);
    const text = cli(root, ['adf', 'context', '--files', 'src/x.ts']).stdout;
    expect(text).toContain(`Run first: pnpm exec vitest run src/imp.test.ts\n           (${reason})`);
    expect(text).not.toContain('weak evidence');
  });
});
