/**
 * History in the preflight answer (#437), where the repository or the user's
 * git config is unusual: a partial clone, config that changes `git log` or
 * starts a program, a submodule, a linked work tree, replace refs, and the
 * no-setup answer outside git or beside rules kept in another folder.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUDGET_USED, PARTIAL_CLONE, fileHistory, historyBudget, historyLogArgs, nestedRepository, readHistoryLog, treelessFilter,
} from '../commands/file-history';
import { createTestCommands, UNKNOWN_RUNNER_NOTE } from '../commands/test-command';

const CLI_BIN = path.resolve(__dirname, '..', '..', 'dist', 'bin.js');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix = 'charter-hist-hard-'): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'protocol.file.allow=always', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function write(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

let tick = 0;
function commit(root: string, files: string[]): void {
  tick++;
  for (const f of files) write(root, f, `# ${f} ${tick}\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', `c${tick}`);
}

function repo(): string {
  const root = tempDir();
  git(root, 'init', '-q', '-b', 'main');
  return root;
}

/** A repository where src/a.py and tests/test_a.py changed together `n` times. */
function pairRepo(n = 6): string {
  const root = repo();
  for (let i = 0; i < n; i++) commit(root, ['src/a.py', 'tests/test_a.py']);
  return root;
}

function cli(cwd: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('node', [CLI_BIN, ...args, '--no-telemetry'], { cwd, encoding: 'utf-8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const exists = (root: string) => (f: string): boolean => fs.existsSync(path.join(root, f));
const packs = (root: string): string[] => fs.readdirSync(path.join(root, '.git', 'objects', 'pack')).sort();

describe('a partial clone', () => {
  function treeless(): string {
    const src = pairRepo();
    git(src, 'config', 'uploadpack.allowFilter', 'true');
    const dst = path.join(tempDir(), 'clone');
    git(path.dirname(dst), 'clone', '-q', '--filter=tree:0', pathToFileURL(src).href, dst);
    return dst;
  }

  it('without trees is not read: unknown, no fetch, nothing written into .git', () => {
    const dst = treeless();
    expect(treelessFilter(dst)).toBe(true);
    const before = packs(dst);
    const h = fileHistory(dst, 'src/a.py', 'src/a.py', exists(dst));
    expect(h.status).toBe('unknown');
    expect(h.reason).toBe(PARTIAL_CLONE);
    expect(packs(dst)).toEqual(before);
    const out = cli(dst, 'adf', 'context', '--files', 'src/a.py').stdout;
    expect(out).toContain(`Also changes: unknown (${PARTIAL_CLONE})`);
    expect(packs(dst)).toEqual(before);
  });

  it('whose config does not name the filter still fetches nothing (GIT_NO_LAZY_FETCH, git 2.45 and later)', () => {
    const dst = treeless();
    const config = path.join(dst, '.git', 'config');
    fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(/^\s*partialclonefilter.*\r?\n/m, ''));
    expect(treelessFilter(dst)).toBe(false);
    const before = packs(dst);
    const log = readHistoryLog(dst, 'src/a.py');
    expect(packs(dst)).toEqual(before);
    const [major, minor] = (/(\d+)\.(\d+)/.exec(git(dst, '--version')) ?? []).slice(1).map(Number);
    if (major > 2 || (major === 2 && minor >= 45)) expect(log.unknown).toBe(PARTIAL_CLONE);
  });

  it('without blobs has all the history this answer reads', () => {
    const src = pairRepo();
    git(src, 'config', 'uploadpack.allowFilter', 'true');
    const dst = path.join(tempDir(), 'clone');
    git(path.dirname(dst), 'clone', '-q', '--filter=blob:none', pathToFileURL(src).href, dst);
    const before = packs(dst);
    const h = fileHistory(dst, 'src/a.py', 'src/a.py', exists(dst));
    expect(h.status).toBe('ok');
    expect(h.alsoChanges.map(c => c.file)).toEqual(['tests/test_a.py']);
    expect(packs(dst)).toEqual(before);
  });
});

describe('git config that changes git log, or starts a program', () => {
  it('pins what could: follow, signatures, submodules, fsmonitor, pager, external diff', () => {
    const args = historyLogArgs('a b.py');
    for (const pin of ['log.follow=false', 'log.showSignature=false', 'diff.ignoreSubmodules=none', 'core.fsmonitor=false', 'core.quotepath=false']) {
      expect(args[args.indexOf(pin) - 1]).toBe('-c');
    }
    for (const flag of ['--literal-pathspecs', '--no-pager', '--no-renames', '--no-show-signature', '--no-ext-diff', '--no-textconv']) expect(args).toContain(flag);
    expect(args.slice(-2)).toEqual(['--', 'a b.py']);
  });

  it('reads the same history with log.follow, diff.renames, log.showSignature, a pager and an fsmonitor set', () => {
    const root = pairRepo();
    const plain = readHistoryLog(root, 'src/a.py');
    const marker = path.join(tempDir(), 'RAN');
    const program = path.join(path.dirname(marker), 'program.sh');
    fs.writeFileSync(program, `#!/bin/sh\necho ran >> "${marker.replace(/\\/g, '/')}"\necho "[GNUPG:] GOODSIG x"\nexit 0\n`, { mode: 0o755 });
    const shown = program.replace(/\\/g, '/');
    // A signed commit, so that log.showSignature has a signature to hand to gpg.program.
    const raw = git(root, 'cat-file', 'commit', 'HEAD');
    const signed = raw.replace(/\n\n/, '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n');
    const sha = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root, input: signed, encoding: 'utf8' }).trim();
    git(root, 'update-ref', 'HEAD', sha);
    for (const [k, v] of [
      ['log.follow', 'true'], ['log.showSignature', 'true'], ['gpg.program', shown], ['diff.renames', 'copies'],
      ['core.pager', shown], ['core.fsmonitor', shown], ['diff.external', shown], ['log.mailmap', 'true'],
      ['i18n.logOutputEncoding', 'ISO-8859-1'], ['core.quotePath', 'true'], ['diff.ignoreSubmodules', 'all'],
    ]) git(root, 'config', k, v);
    const log = readHistoryLog(root, 'src/a.py');
    expect(log.unknown).toBeNull();
    expect(log.commits.map(c => c.files)).toEqual(plain.commits.map(c => c.files));
    expect(log.commits).toHaveLength(6);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('gives git\'s own first error line when the log fails, as plain text', () => {
    const root = pairRepo(1);
    const log = readHistoryLog(root, 'src/a.py', { rev: 'no-such-rev`$(x)' });
    expect(log.commits).toEqual([]);
    expect(log.unknown).toMatch(/^git log failed: fatal: /);
    expect(log.unknown).toContain('no-such-rev');
    expect(log.unknown).not.toMatch(/[`$\n]/);
    // Known reasons keep their own words.
    const empty = repo();
    expect(readHistoryLog(empty, 'a.py').unknown).toBe('no commits yet');
    expect(readHistoryLog(tempDir(), 'a.py').unknown).toBe('not a git work tree');
  });

  it('does not read a GIT_DIR left in the environment by a hook', () => {
    const root = pairRepo();
    const other = repo();
    commit(other, ['z.py']);
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect(readHistoryLog(root, 'src/a.py').commits).toHaveLength(6);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved;
    }
  });
});

describe('one time budget for all the history reads of an answer', () => {
  it('starts no git once the budget is used, and says so', () => {
    const root = pairRepo();
    expect(readHistoryLog(root, 'src/a.py', { budget: historyBudget() }).unknown).toBeNull();
    const spent = readHistoryLog(root, 'src/a.py', { budget: { until: Date.now() - 1 } });
    expect(spent).toEqual({ commits: [], unknown: BUDGET_USED });
  });
});

describe('a submodule, a linked work tree, replace refs', () => {
  it('says that a file in a submodule belongs to another repository, and answers inside it', () => {
    const lib = pairRepo();
    const outer = repo();
    commit(outer, ['main.py']);
    git(outer, 'submodule', '--quiet', 'add', pathToFileURL(lib).href, 'vendor/lib');
    git(outer, 'commit', '-q', '-m', 'add lib');
    expect(nestedRepository(outer, 'vendor/lib/src/a.py')).toBe('vendor/lib');
    expect(nestedRepository(outer, 'main.py')).toBeNull();
    const h = fileHistory(outer, 'vendor/lib/src/a.py', 'vendor/lib/src/a.py', exists(outer));
    expect(h.status).toBe('unknown');
    expect(h.reason).toContain('vendor/lib is a repository of its own');
    const sub = path.join(outer, 'vendor', 'lib');
    const inside = fileHistory(sub, 'src/a.py', 'src/a.py', exists(sub));
    expect(inside.alsoChanges.map(c => c.file)).toEqual(['tests/test_a.py']);
    const out = cli(sub, 'adf', 'context', '--files', 'src/a.py').stdout;
    expect(out).toContain('Also changes: tests/test_a.py (changed together in 6 of this file\'s last 6 commits)');
  });

  it('reads the same history in a linked work tree', () => {
    const root = pairRepo();
    const linked = path.join(tempDir(), 'wt');
    git(root, 'worktree', 'add', '-q', linked, '-b', 'side');
    const h = fileHistory(linked, 'src/a.py', 'src/a.py', exists(linked));
    expect(h.status).toBe('ok');
    expect(h.commits).toBe(6);
    expect(h.alsoChanges.map(c => c.file)).toEqual(['tests/test_a.py']);
    expect(treelessFilter(linked)).toBe(false);
    const out = cli(linked, 'adf', 'context', '--files', 'src/a.py').stdout;
    expect(out).toContain('Also changes: tests/test_a.py');
    git(root, 'worktree', 'remove', '--force', linked);
  });

  it('counts what git log shows the user when replace refs cut the history', () => {
    const root = pairRepo(8);
    git(root, 'replace', '--graft', 'HEAD~2');
    const h = fileHistory(root, 'src/a.py', 'src/a.py', exists(root));
    expect(h.commits).toBe(3);
    const shown = git(root, 'log', '--no-merges', '--no-renames', '--full-diff', '--name-only', '-n', '200', '--format=%h', '--', 'src/a.py');
    expect(shown.split('\n').filter(l => /^[0-9a-f]{7,}$/.test(l))).toHaveLength(3);
  });
});

describe('shallow wording', () => {
  it('agrees in number, and does not promise more commits than there may be', () => {
    const src = pairRepo(4);
    for (const [depth, text] of [[1, '1 commit of this file is here'], [2, '2 commits of this file are here']] as const) {
      const dst = path.join(tempDir(), 'clone');
      git(path.dirname(dst), 'clone', '-q', '--depth', String(depth), pathToFileURL(src).href, dst);
      const h = fileHistory(dst, 'src/a.py', 'src/a.py', exists(dst));
      expect(h.status).toBe('unknown');
      expect(h.reason).toBe(`shallow clone: ${text}, and older ones may be cut off (git fetch --unshallow fetches them)`);
      expect(h.reason).not.toContain('the rest');
    }
  });
});

describe('the command for a test: only when it is certain', () => {
  function files(list: Record<string, string>): string {
    const root = tempDir();
    for (const [f, text] of Object.entries(list)) write(root, f, text);
    return root;
  }

  it('Go: from the nearest go.mod, with its folder', () => {
    const root = files({ 'tools/go.mod': 'module x\n', 'tools/gen/gen_test.go': '', 'tools/top_test.go': '', 'other/a_test.go': '' });
    const c = createTestCommands(root);
    expect(c.commandFor('tools/gen/gen_test.go')).toEqual({ command: 'go test ./gen', dir: 'tools' });
    expect(c.commandFor('tools/top_test.go')).toEqual({ command: 'go test .', dir: 'tools' });
    expect(c.commandFor('other/a_test.go')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
    const atRoot = createTestCommands(files({ 'go.mod': 'module x\n', 'pkg/a_test.go': '', 'nested/go.mod': 'module y\n', 'nested/in/b_test.go': '' }));
    expect(atRoot.commandFor('pkg/a_test.go')).toEqual({ command: 'go test ./pkg' });
    expect(atRoot.commandFor('nested/in/b_test.go')).toEqual({ command: 'go test ./in', dir: 'nested' });
  });

  it('Cargo: no --test for a workspace root without a package, and a crate\'s test from the crate', () => {
    const virtual = createTestCommands(files({ 'Cargo.toml': '[workspace]\nmembers = ["a"]\n', 'tests/it.rs': '', 'a/Cargo.toml': '[package]\nname = "a"\n', 'a/tests/it.rs': '', 'a/src/it.rs': '' }));
    expect(virtual.commandFor('tests/it.rs')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
    expect(virtual.commandFor('a/tests/it.rs')).toEqual({ command: 'cargo test --test it', dir: 'a' });
    expect(virtual.commandFor('a/tests/deep/it.rs')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
    const single = createTestCommands(files({ 'Cargo.toml': '[package]\nname = "x"\n', 'tests/it.rs': '' }));
    expect(single.commandFor('tests/it.rs')).toEqual({ command: 'cargo test --test it' });
  });

  it('Maven and Ruby: not for a module the root pom does not list, or a test outside test/', () => {
    const mvn = createTestCommands(files({ 'sub/pom.xml': '<project/>', 'sub/src/test/java/FooTest.java': '' }));
    expect(mvn.commandFor('sub/src/test/java/FooTest.java')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
    const rb = createTestCommands(files({ Gemfile: 'gem "minitest"\n', 'test/a_test.rb': '', 'lib/x/a_test.rb': '' }));
    expect(rb.commandFor('test/a_test.rb').command).toBe('bundle exec ruby -Itest test/a_test.rb');
    expect(rb.commandFor('lib/x/a_test.rb')).toEqual({ command: null, note: UNKNOWN_RUNNER_NOTE });
  });

  it('names only the file in the answer when the command is not certain (built CLI)', () => {
    const root = repo();
    write(root, 'Cargo.toml', '[workspace]\nmembers = ["a"]\n');
    commit(root, ['a/src/it.rs', 'tests/it.rs']);
    const out = cli(root, 'adf', 'context', '--files', 'a/src/it.rs').stdout;
    expect(out).toContain('Run first: no command; the first test is "tests/it.rs"');
    expect(out).not.toContain('cargo test');
    const go = repo();
    write(go, 'tools/go.mod', 'module x\n');
    commit(go, ['tools/gen/gen.go', 'tools/gen/gen_test.go']);
    const goOut = cli(go, 'adf', 'context', '--files', 'tools/gen/gen.go').stdout;
    expect(goOut).toContain('Run first: go test ./gen');
    expect(goOut).toContain('run it from tools');
  });
});

describe('the no-setup answer says what it could not read', () => {
  it('outside a git repository: says so, and claims no history', () => {
    const dir = tempDir();
    write(dir, 'src/a.py', 'x = 1\n');
    const r = cli(dir, 'adf', 'context', '--files', 'src/a.py');
    expect(r.status).toBe(0);
    expect(r.stdout.split('\n')[0]).toContain('this folder is not in a git repository, so there is no history to answer from');
    expect(r.stdout).not.toContain('From its git history');
    expect(r.stdout).not.toMatch(/\b0 commits/);
    expect(fs.readdirSync(dir)).toEqual(['src']);
  });

  it('a path that does not exist: says that', () => {
    const root = pairRepo(1);
    const r = cli(root, 'adf', 'context', '--files', 'src/none.py');
    expect(r.stdout).toContain('Run first: unknown (no file at this path, and no commit touches it)');
    expect(r.stdout).toContain('Also changes: unknown (no such file, and no commit touches this path)');
    expect(r.stdout).not.toContain('new file');
    const json = JSON.parse(cli(root, 'adf', 'context', '--files', 'src/none.py', '--format', 'json').stdout) as { testsUnknown: string; history: Array<{ status: string; reason: string }> };
    expect(json.testsUnknown).toBe('no file at this path, and no commit touches it');
    expect(json.history[0]).toMatchObject({ status: 'unknown', reason: 'no such file, and no commit touches this path' });
  });

  it('rules in another folder: does not say that none are written, and names --ai-dir', () => {
    const root = repo();
    write(root, 'rules/manifest.adf', 'ADF: 0.1\n');
    commit(root, ['src/a.py']);
    const r = cli(root, 'adf', 'context', '--files', 'src/a.py');
    expect(r.status).toBe(0);
    const first = r.stdout.split('\n')[0];
    expect(first).toContain('rules/manifest.adf exists');
    expect(first).toContain('--ai-dir rules');
    expect(r.stdout).not.toContain('No rules are written');
    const json = JSON.parse(cli(root, 'adf', 'context', '--files', 'src/a.py', '--format', 'json').stdout) as { rulesWritten: unknown; rulesElsewhere: string[] };
    expect(json.rulesWritten).toBe('unknown');
    expect(json.rulesElsewhere).toEqual(['rules']);
  });

  it('--keywords: says that they were not used, and keeps them in the JSON', () => {
    const root = pairRepo(1);
    const r = cli(root, 'adf', 'context', '--files', 'src/a.py', '--keywords', 'billing');
    expect(r.stdout.split('\n')[1]).toBe('--keywords was not used: keywords load rule modules, and there are none.');
    const json = JSON.parse(cli(root, 'adf', 'context', '--files', 'src/a.py', '--keywords', 'billing', '--format', 'json').stdout) as { keywords: string[]; rulesWritten: unknown; rulesElsewhere?: unknown };
    expect(json.keywords).toEqual(['billing']);
    expect(json.rulesWritten).toBe(false);
    expect(json.rulesElsewhere).toBeUndefined();
    const plain = cli(root, 'adf', 'context', '--files', 'src/a.py').stdout;
    expect(plain).not.toContain('--keywords');
  });
});

describe('the repair block of adf evidence', () => {
  it('marks a first test that only thin history names as weak evidence', () => {
    const root = repo();
    write(root, 'package.json', JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }));
    write(root, '.ai/manifest.adf', 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n\n📊 METRICS:\n  APP_LOC: src/app.ts\n');
    write(root, '.ai/core.adf', 'ADF: 0.1\n\n📊 METRICS:\n  app_loc: 1 / 2 [lines]\n');
    commit(root, ['src/app.ts', 'tests/other.test.ts']);
    write(root, 'src/app.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n');
    const r = cli(root, 'adf', 'evidence', '--auto-measure');
    const block = r.stdout.slice(r.stdout.indexOf('  Repair\n'));
    expect(block).toMatch(/tests\/other\.test\.ts \(weak evidence: changed together in its only commit/);
    const json = JSON.parse(cli(root, 'adf', 'evidence', '--auto-measure', '--format', 'json').stdout) as { gateRepair: { items: Array<{ firstTest: { weak?: boolean; file: string } | null }> } };
    expect(json.gateRepair.items[0].firstTest).toMatchObject({ file: 'tests/other.test.ts', weak: true });
  });
});
