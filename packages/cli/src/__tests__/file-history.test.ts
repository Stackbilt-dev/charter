/**
 * History in the preflight answer (#437): "Also changes" from the file's own
 * commits, the first test from its name and its history in any language,
 * and the answer in a repository with no `.ai/`.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { NO_RULES_LINE } from '../commands/adf-context-nosetup';
import { clearPathTokenRootCache } from '../commands/adf-path-tokens';
import {
  alsoChanges, fileHistory, historyLogArgs, pairEvidence, parseHistoryLog, readHistoryLog,
} from '../commands/file-history';
import type { FileHistory, HistoryCommit } from '../commands/file-history';
import { combineFirstTests, isTestPath, nameTests, testStem, thinHistory } from '../commands/first-test';
import { projectContextContent, resolveProjectContext } from '../commands/project-context';
import { createTestCommands, UNKNOWN_RUNNER_NOTE } from '../commands/test-command';
import { setTelemetryFlagOptOut } from '../telemetry';

const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  setTelemetryFlagOptOut(false);
  clearPathTokenRootCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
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
/** One commit that changes every file in `files`. */
function commit(root: string, files: string[]): void {
  tick++;
  for (const f of files) write(root, f, `// ${f} ${tick}\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', `c${tick}`);
}

function repo(): string {
  const root = tempDir('charter-history-');
  git(root, 'init', '-q', '-b', 'main');
  return root;
}

function run(format: 'json' | 'text', args: string[]): { code: number; out: string[] } {
  const options: CLIOptions = { configPath: tempDir('charter-history-cfg-'), format, ciMode: false, yes: false };
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { out.push(String(msg ?? '')); });
  const code = adfContextCommand(options, args);
  vi.restoreAllMocks();
  return { code, out };
}

function commits(...lists: string[][]): HistoryCommit[] {
  return lists.map((files, i) => ({ sha: String(i).padStart(40, '0'), files, bulk: files.length > 30 }));
}

describe('co-change evidence', () => {
  it('parses name-status -z output and leaves deletions out', () => {
    const sha = 'a'.repeat(40);
    const log = parseHistoryLog(`\x01${sha}\0\nM\0a.ts\0D\0gone.ts\0A\0dir/b c.ts\0\x01${'b'.repeat(40)}\0\nM\0a.ts\0`);
    expect(log).toEqual([
      { sha, files: ['a.ts', 'dir/b c.ts'], bulk: false },
      { sha: 'b'.repeat(40), files: ['a.ts'], bulk: false },
    ]);
  });

  it('shows a companion only at 5 commits together and a weighted share of 0.7', () => {
    const five = commits(...Array.from({ length: 5 }, () => ['a.ts', 'b.ts']));
    expect(alsoChanges(five, 'a.ts', () => true)).toEqual([{ file: 'b.ts', together: 5, of: 5, confidence: 1 }]);
    // Four together: silent, however regular.
    expect(alsoChanges(five.slice(1), 'a.ts', () => true)).toEqual([]);
    // Five together of ten, the five being the oldest: below 0.7.
    const old = commits(...Array.from({ length: 5 }, () => ['a.ts']), ...Array.from({ length: 5 }, () => ['a.ts', 'b.ts']));
    expect(pairEvidence(old, 'a.ts').get('b.ts')?.confidence).toBeLessThan(0.7);
    expect(alsoChanges(old, 'a.ts', () => true)).toEqual([]);
  });

  it('leaves out deleted files, sweeps over 30 files, and all but the 3 strongest', () => {
    const many = Array.from({ length: 31 }, (_, i) => `s${i}.ts`);
    const log = commits(...Array.from({ length: 6 }, () => ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'gone.ts']), ['a.ts', ...many]);
    const shown = alsoChanges(log, 'a.ts', f => f !== 'gone.ts');
    expect(shown.map(c => c.file)).toEqual(['b.ts', 'c.ts', 'd.ts']);
    // The sweep is in "of" (git shows it) but is no evidence for its 31 files.
    expect(shown[0]).toMatchObject({ together: 6, of: 7 });
    expect(pairEvidence(log, 'a.ts').get('s0.ts')).toMatchObject({ support: 0, together: 1 });
  });

  it('passes the file name to git as a literal path after --', () => {
    const args = historyLogArgs(':(glob)**/*.ts');
    expect(args[0]).toBe('--literal-pathspecs');
    expect(args.slice(-2)).toEqual(['--', ':(glob)**/*.ts']);
    expect(args).toContain('--no-renames');
    expect(args).toContain('--no-merges');
  });
});

describe('history of a real repository', () => {
  it('prints counts that git reproduces, and says unknown for a new file', () => {
    const root = repo();
    for (let i = 0; i < 6; i++) commit(root, ['src/a.ts', 'src/b.ts']);
    commit(root, ['src/a.ts']);
    commit(root, ['[a].ts', 'other.ts']);
    write(root, 'src/new.ts', 'export const x = 1;\n');
    const exists = (f: string): boolean => fs.existsSync(path.join(root, f));

    const h = fileHistory(root, 'src/a.ts', 'src/a.ts', exists);
    expect(h).toMatchObject({ status: 'ok', commits: 7, counted: 7, alsoChanges: [{ file: 'src/b.ts', together: 6, of: 7 }] });
    // The same numbers from git alone.
    const mine = git(root, 'log', '--no-merges', '--format=%H', '-n', '200', '--', 'src/a.ts').split('\n').filter(Boolean);
    const theirs = new Set(git(root, 'log', '--no-merges', '--format=%H', '--', 'src/b.ts').split('\n').filter(Boolean));
    expect(mine).toHaveLength(h.commits);
    expect(mine.filter(s => theirs.has(s))).toHaveLength(h.alsoChanges[0].together);
    expect(h.reproduce).toBe('git log --no-merges --no-renames --full-diff --name-only -n 200 --format=%h -- src/a.ts');

    expect(fileHistory(root, 'src/new.ts', 'src/new.ts', exists)).toMatchObject({ status: 'unknown', reason: 'new file: no commit touches it yet' });
    expect(fileHistory(root, null, '../x.ts', exists)).toMatchObject({ status: 'unknown', reason: 'the path is outside the repository' });
    // `[a].ts` is that file, not a pattern that also matches a.ts.
    expect(readHistoryLog(root, '[a].ts').commits).toHaveLength(1);
    expect(readHistoryLog(root, 'a.ts').commits).toHaveLength(0);
    expect(readHistoryLog(root, '--all').commits).toHaveLength(0);
  });

  it('says unknown in a shallow clone, and outside git', () => {
    const root = repo();
    for (let i = 0; i < 6; i++) commit(root, ['a.ts', 'b.ts']);
    const shallow = path.join(tempDir('charter-history-shallow-'), 'clone');
    git(root, 'clone', '-q', '--depth', '1', `file://${root.replace(/\\/g, '/')}`, shallow);
    const h = fileHistory(shallow, 'a.ts', 'a.ts', () => true);
    expect(h.status).toBe('unknown');
    expect(h.reason).toBe('shallow clone: 1 commit of this file is here, and older ones may be cut off (git fetch --unshallow fetches them)');
    expect(fileHistory(tempDir('charter-history-plain-'), 'a.ts', 'a.ts', () => true)).toMatchObject({ status: 'unknown', reason: 'not a git work tree' });
  });
});

describe('test files in any language', () => {
  it('knows a test by its name or its folder', () => {
    for (const t of [
      'src/a.test.ts', 'test/merge.ts', 'tests/test_client.py', 'pkg/client_test.go', 'tests/derive.rs',
      'src/test/java/org/x/FooTest.java', 'spec/models/user_spec.rb', 'test/test_site.rb', 'tests/FooTest.php',
    ]) expect(isTestPath(t), t).toBe(true);
    for (const s of [
      'src/a.ts', 'httpx/_client.py', 'command.go', 'src/lib.rs', 'src/main/java/org/x/Foo.java', 'tests/conftest.py',
      'test/helpers/server.ts', 'tests/fixtures/a.py', 'README.md', 'src/test/java/org/x/Helper.java', 'lib/attest.rb',
    ]) expect(isTestPath(s), s).toBe(false);
  });

  it('gives a source file and its tests the same stem', () => {
    for (const f of ['merge.ts', 'merge.test.ts', 'test_merge.py', '_merge.py', 'merge_test.go', 'MergeTest.java', 'MergeTests.java', 'merge_spec.rb', 'test/merge.ts']) {
      expect(testStem(f), f).toBe('merge');
    }
    expect(testStem('StringUtilsTest.java')).toBe(testStem('StringUtils.java'));
    expect(testStem('latest.ts')).toBe('latest');
  });

  it('ranks the test with the file\'s name before tests that only use its symbols (ky: merge.ts)', () => {
    const repoFiles = ['source/utils/merge.ts', 'test/merge.ts', 'test/retry.ts', 'test/main.ts', 'test/helpers/merge.ts'];
    const ranked = combineFirstTests({ rel: 'source/utils/merge.ts', repoFiles, commits: [], importTests: ['test/retry.ts', 'test/main.ts', 'test/merge.ts'] });
    expect(ranked.map(r => r.file)).toEqual(['test/merge.ts', 'test/retry.ts', 'test/main.ts']);
    expect(ranked[0]).toMatchObject({ evidence: 'name', all: ['name', 'import'] });
  });

  it('prefers the nearest same-name test, and needs the folder for a generic name', () => {
    const tests = ['packages/a/test/parse.test.ts', 'packages/b/test/parse.test.ts', 'packages/a/test/index.test.ts', 'packages/b/test/b/index.test.ts'];
    expect(nameTests('packages/b/src/parse.ts', tests)[0]).toBe('packages/b/test/parse.test.ts');
    expect(nameTests('packages/b/src/b/index.ts', tests)).toEqual(['packages/b/test/b/index.test.ts']);
    expect(nameTests('src/parse.py', tests)).toEqual([]);
  });

  it('orders tests with the same history by the import ranking, not the alphabet', () => {
    // One commit changed three tests: history cannot tell them apart.
    const log = commits(['src/files.ts', 'test/a.test.ts', 'test/rank.test.ts', 'test/z.test.ts']);
    const repoFiles = ['src/files.ts', 'test/a.test.ts', 'test/rank.test.ts', 'test/z.test.ts'];
    const ranked = combineFirstTests({ rel: 'src/files.ts', repoFiles, commits: log, importTests: ['test/rank.test.ts'], tieBreak: ['test/rank.test.ts', 'test/z.test.ts'] });
    expect(ranked.map(r => r.file)).toEqual(['test/rank.test.ts', 'test/z.test.ts', 'test/a.test.ts']);
    // One commit together is thin: the test that also uses the file is placed by that, the others are weak.
    expect(ranked[0]).toMatchObject({ evidence: 'import', all: ['history', 'import'] });
    expect(ranked.map(r => r.weak)).toEqual([undefined, true, true]);
    // A test that changed with the file often enough (3 commits of 3) still comes first.
    const pair = ['src/files.ts', 'test/a.test.ts'];
    const more = [...log, ...commits(pair, pair)];
    expect(combineFirstTests({ rel: 'src/files.ts', repoFiles, commits: more, importTests: ['test/rank.test.ts'] })[0].file).toBe('test/a.test.ts');
  });

  it('names tests that changed with the file when none has its name', () => {
    const log = commits(['lib/a.py', 'tests/test_models.py'], ['lib/a.py', 'tests/test_models.py', 'docs/a.md'], ['lib/a.py', 'tests/test_once.py']);
    const ranked = combineFirstTests({ rel: 'lib/a.py', repoFiles: ['lib/a.py', 'tests/test_models.py', 'tests/test_once.py'], commits: log, importTests: [] });
    expect(ranked).toEqual([
      { file: 'tests/test_models.py', evidence: 'history', all: ['history'], together: 2, of: 3, weak: true },
      { file: 'tests/test_once.py', evidence: 'history', all: ['history'], together: 1, of: 3, weak: true },
    ]);
    // A sweep is no evidence, and a deleted test is not a candidate.
    const sweep = commits(['lib/a.py', 'tests/test_gone.py'], ['lib/a.py', 'tests/test_models.py', ...Array.from({ length: 30 }, (_, i) => `f${i}.py`)]);
    expect(combineFirstTests({ rel: 'lib/a.py', repoFiles: ['lib/a.py', 'tests/test_models.py'], commits: sweep, importTests: [] })).toEqual([]);
  });
});

describe('the command for a test', () => {
  function project(files: Record<string, string>): string {
    const root = tempDir('charter-history-cmd-');
    for (const [rel, text] of Object.entries(files)) write(root, rel, text);
    return root;
  }

  it('is given only when the repository names the runner', () => {
    expect(createTestCommands(project({})).commandFor('tests/test_a.py')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
    expect(createTestCommands(project({ 'pyproject.toml': '[tool.pytest.ini_options]\n' })).commandFor('tests/test_a.py').command).toBe('python -m pytest tests/test_a.py');
    const go = createTestCommands(project({ 'go.mod': 'module x\n' }));
    expect(go.commandFor('pkg/doc/md_docs_test.go').command).toBe('go test ./pkg/doc');
    expect(go.commandFor('command_test.go').command).toBe('go test .');
    const rust = createTestCommands(project({ 'Cargo.toml': '[workspace]\n', 'clap_derive/Cargo.toml': '[package]\nname = "clap_derive"\n' }));
    // From the crate's folder, so no `-p` (which needs a workspace above that lists the crate).
    expect(rust.commandFor('clap_derive/tests/basic.rs')).toEqual({ command: 'cargo test --test basic', dir: 'clap_derive' });
    expect(rust.commandFor('clap_derive/tests/ui/a.rs').command).toBeNull();
    expect(createTestCommands(project({ 'pom.xml': '<project/>' })).commandFor('src/test/java/org/x/FooTest.java').command).toBe('mvn test -Dtest=FooTest');
    const ruby = createTestCommands(project({ Gemfile: 'gem "rspec"\n' }));
    expect(ruby.commandFor('spec/a_spec.rb').command).toBe('bundle exec rspec spec/a_spec.rb');
    expect(ruby.commandFor('test/test_a.rb').command).toBe('bundle exec ruby -Itest test/test_a.rb');
    const js = createTestCommands(project({ 'package.json': '{"devDependencies":{"ava":"1"}}' }));
    expect(js.commandFor('test/merge.ts').command).toBe('npx --no ava test/merge.ts');
    expect(createTestCommands(project({ 'package.json': '{}' })).commandFor('test/merge.ts')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
  });

  it('is not given for a name a shell reads specially', () => {
    const py = createTestCommands(project({ 'pytest.ini': '[pytest]\n' }));
    expect(py.commandFor('tests/test_$(x).py').command).toBeNull();
    expect(py.commandFor('tests/test a.py').command).toBe('python -m pytest "tests/test a.py"');
  });
});

describe('adf context --files without .ai/', () => {
  function pythonRepo(): string {
    const root = repo();
    write(root, 'pytest.ini', '[pytest]\n');
    for (let i = 0; i < 6; i++) commit(root, ['lib/client.py', 'tests/test_client.py', 'docs/api.md']);
    return root;
  }

  it('answers from history and tests, and says that no rules are written', () => {
    const root = pythonRepo();
    process.chdir(root);
    const text = run('text', ['--files', 'lib/client.py']);
    expect(text.code).toBe(0);
    expect(text.out[0]).toBe(NO_RULES_LINE);
    expect(text.out).toContain('Run first: python -m pytest tests/test_client.py');
    expect(text.out).toContain("           (has the same name as client.py; changed together in 6 of this file's last 6 commits)");
    expect(text.out).toContain("Also changes: docs/api.md (changed together in 6 of this file's last 6 commits)");
    expect(text.out).toContain("              tests/test_client.py (changed together in 6 of this file's last 6 commits)");
    expect(text.out.some(l => l.startsWith('Fresh:     HEAD '))).toBe(true);

    const json = JSON.parse(run('json', ['--files', 'lib/client.py']).out.join('\n')) as Record<string, unknown>;
    expect(json).toMatchObject({ keywords: [], resolvedModules: [], rules: [], binds: false, rulesWritten: false });
    expect((json.tests as Array<{ file: string; tier: string }>)[0]).toMatchObject({ file: 'tests/test_client.py', tier: 'name', command: 'python -m pytest tests/test_client.py' });
    expect((json.history as FileHistory[])[0].alsoChanges.map(c => c.file)).toEqual(['docs/api.md', 'tests/test_client.py']);
    expect((json.nextActions as string[]).join('\n')).toContain('Check whether docs/api.md, tests/test_client.py need a change too');
  });

  it('still fails where the manifest is needed, or exists elsewhere', () => {
    const root = pythonRepo();
    process.chdir(root);
    const missing = /manifest\.adf not found/;
    expect(() => run('text', ['--keywords', 'client'])).toThrow(missing);
    expect(() => run('text', ['--files', 'lib/client.py', '--bundle'])).toThrow(missing);
    expect(() => run('text', ['--files', 'lib/client.py', '--ai-dir', 'rules'])).toThrow(missing);
    // From a subfolder of a repository that has rules at its root: the rules exist, so do not say they do not.
    write(root, '.ai/manifest.adf', 'ADF: 0.1\n');
    process.chdir(path.join(root, 'lib'));
    clearPathTokenRootCache();
    expect(() => run('text', ['--files', 'client.py'])).toThrow(missing);
  });
});

describe('thin history', () => {
  it('is said to be weak in the text and the JSON, and is no next action', () => {
    const root = repo();
    write(root, 'pytest.ini', '[pytest]\n');
    commit(root, ['lib/a.py', 'tests/test_models.py']);
    commit(root, ['lib/a.py', 'tests/test_models.py']);
    process.chdir(root);
    const text = run('text', ['--files', 'lib/a.py']).out;
    expect(text).toContain('Run first: python -m pytest tests/test_models.py');
    expect(text).toContain("           (weak evidence: changed together in 2 of this file's last 2 commits)");
    const json = JSON.parse(run('json', ['--files', 'lib/a.py']).out.join('\n')) as { tests: Array<{ file: string; weak?: boolean }>; nextActions: string[] };
    expect(json.tests[0]).toMatchObject({ file: 'tests/test_models.py', tier: 'history', weak: true });
    expect(json.nextActions.join('\n')).not.toContain('test_models');

    // Three commits together of three: no longer thin.
    commit(root, ['lib/a.py', 'tests/test_models.py']);
    const strong = JSON.parse(run('json', ['--files', 'lib/a.py']).out.join('\n')) as { tests: Array<{ weak?: boolean }>; nextActions: string[] };
    expect(strong.tests[0].weak).toBeUndefined();
    expect(strong.nextActions.join('\n')).toContain('Run python -m pytest tests/test_models.py first');
    expect(thinHistory(5, 75)).toBe(true);
    expect(thinHistory(8, 75)).toBe(false);
    expect(thinHistory(1, 1)).toBe(true);
  });

  it('a test with the same name is not weak, however little history it has', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_a.py']);
    process.chdir(root);
    const json = JSON.parse(run('json', ['--files', 'lib/a.py']).out.join('\n')) as { tests: Array<{ tier: string; weak?: boolean }> };
    expect(json.tests[0]).toMatchObject({ tier: 'name' });
    expect(json.tests[0].weak).toBeUndefined();
  });
});

describe('the no-setup answer writes nothing into the repository', () => {
  it('leaves no .charter/ behind (built CLI)', () => {
    const root = repo();
    commit(root, ['lib/a.py', 'tests/test_a.py']);
    const bin = path.resolve(__dirname, '../../dist/bin.js');
    const env = { ...process.env };
    delete env.CHARTER_TELEMETRY;
    delete env.DO_NOT_TRACK;
    const out = execFileSync(process.execPath, [bin, 'adf', 'context', '--files', 'lib/a.py'], { cwd: root, env, encoding: 'utf8' });
    expect(out.split('\n')[0]).toBe(NO_RULES_LINE);
    expect(fs.existsSync(path.join(root, '.charter'))).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });
});

describe('with .ai/: the CLI and MCP give the same history', () => {
  it('adds Also changes, history and rulesWritten to both', () => {
    const root = repo();
    write(root, '.ai/manifest.adf', 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n');
    write(root, '.ai/core.adf', 'ADF: 0.1\n\n📐 RULES:\n  - Be kind\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'rules');
    for (let i = 0; i < 5; i++) commit(root, ['src/a.go', 'src/a_test.go', 'go.mod']);
    process.chdir(root);
    const text = run('text', ['--files', 'src/a.go']).out;
    expect(text[0]).toMatch(/^Nothing binds src\/a\.go/);
    expect(text).toContain('Run first: go test ./src');
    expect(text).toContain("Also changes: go.mod (changed together in 5 of this file's last 5 commits)");
    const cli = JSON.parse(run('json', ['--files', 'src/a.go']).out.join('\n')) as { history: FileHistory[]; tests: unknown[]; rulesWritten: boolean };
    expect(cli.rulesWritten).toBe(true);
    const result = resolveProjectContext(path.join(root, '.ai'), undefined, ['src/a.go']);
    const content = projectContextContent(result);
    const mcp = JSON.parse(content[content.length - 1].text) as { history: FileHistory[]; tests: unknown[]; rulesWritten: boolean };
    expect(mcp.history).toEqual(cli.history);
    expect(mcp.tests).toEqual(cli.tests);
    expect(mcp.rulesWritten).toBe(true);
    expect(content[0].text).toBe(text.join('\n'));
  });
});
