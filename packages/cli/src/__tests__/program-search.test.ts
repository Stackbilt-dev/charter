import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { findOnPath, findProgramsOnPathOnly, notInstalled, stopCurrentFolderProgramSearch, withArgv0 } from '../program-search';

const cli = path.resolve(__dirname, '../../dist/bin.js');

describe('stopCurrentFolderProgramSearch', () => {
  it('sets NoDefaultCurrentDirectoryInExePath on Windows, and nothing elsewhere', () => {
    const win: NodeJS.ProcessEnv = { ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
    stopCurrentFolderProgramSearch(win, 'win32');
    expect(win).toEqual({ ComSpec: 'C:\\Windows\\system32\\cmd.exe', NoDefaultCurrentDirectoryInExePath: '1' });
    const linux: NodeJS.ProcessEnv = {};
    stopCurrentFolderProgramSearch(linux, 'linux');
    expect(linux).toEqual({});
  });

  // Node starts shell commands with ComSpec, or a bare cmd.exe, which Node 18 looks for in the current folder.
  it('gives shell commands the system cmd.exe when ComSpec is missing or not a full path', () => {
    const missing: NodeJS.ProcessEnv = { SystemRoot: 'D:\\WINDOWS' };
    stopCurrentFolderProgramSearch(missing, 'win32');
    expect(missing.ComSpec).toBe('D:\\WINDOWS\\System32\\cmd.exe');
    for (const comspec of ['cmd.exe', '.\\cmd.exe', '\\cmd.exe', 'C:cmd.exe']) {
      const relative: NodeJS.ProcessEnv = { ComSpec: comspec, windir: 'C:\\Win' };
      stopCurrentFolderProgramSearch(relative, 'win32');
      expect(relative.ComSpec).toBe('C:\\Win\\System32\\cmd.exe');
    }
    // A relative SystemRoot is skipped for windir; with neither, no drive is guessed: shell commands fail.
    const relativeRoot: NodeJS.ProcessEnv = { SystemRoot: 'Windows', windir: 'D:\\Win' };
    stopCurrentFolderProgramSearch(relativeRoot, 'win32');
    expect(relativeRoot.ComSpec).toBe('D:\\Win\\System32\\cmd.exe');
    const none: NodeJS.ProcessEnv = { SystemRoot: 'Windows' };
    stopCurrentFolderProgramSearch(none, 'win32');
    expect(none.ComSpec).toBe(notInstalled('cmd.exe'));
    const lower: NodeJS.ProcessEnv = { comspec: 'E:\\shells\\cmd.exe' };
    stopCurrentFolderProgramSearch(lower, 'win32');
    expect(lower).toEqual({ comspec: 'E:\\shells\\cmd.exe', NoDefaultCurrentDirectoryInExePath: '1' });
  });
});

describe('findOnPath', () => {
  const files = new Set(['C:\\tools\\git.exe', 'C:\\tools\\git.com', 'D:\\bin\\gh.exe', 'C:\\Program Files\\x\\x.cmd', 'C:\\Program Files\\x\\x.exe', '\\\\server\\share\\y.exe', 'C:\\cwd\\z.exe']);
  const exists = (p: string): boolean => files.has(p);

  it('looks in each absolute PATH folder in turn: the name with its extension, then .com, then .exe', () => {
    expect(findOnPath('git', { PATH: 'C:\\tools;D:\\bin' }, exists)).toBe('C:\\tools\\git.com');
    expect(findOnPath('gh', { Path: 'C:\\tools;D:\\bin' }, exists)).toBe('D:\\bin\\gh.exe');
    expect(findOnPath('x.cmd', { PATH: '"C:\\Program Files\\x"' }, exists)).toBe('C:\\Program Files\\x\\x.cmd');
    expect(findOnPath('x', { PATH: ' "C:\\Program Files\\x" ' }, exists)).toBe('C:\\Program Files\\x\\x.exe');
    expect(findOnPath('y', { PATH: '\\\\server\\share' }, exists)).toBe('\\\\server\\share\\y.exe');
    expect(findOnPath('nothing', { PATH: 'C:\\tools' }, exists)).toBeNull();
    expect(findOnPath('git', {}, exists)).toBeNull();
    expect(findOnPath('x', { PATH: "'C:\\Program Files\\x'" }, exists)).toBe('C:\\Program Files\\x\\x.exe');
  });

  it('reads the PATH spelling Node gives a child when there are several: the first in sorted order', () => {
    expect(findOnPath('git', { Path: 'C:\\tools', PATH: 'D:\\nowhere' }, exists)).toBeNull();
    expect(findOnPath('gh', { path: 'C:\\nowhere', Path: 'D:\\bin' }, exists)).toBe('D:\\bin\\gh.exe');
  });

  it('never looks in a relative PATH entry, which depends on the current folder or drive', () => {
    const relative = (p: string): boolean => { throw new Error(`looked in ${p}`); };
    for (const entry of ['.', '', 'bin', '.\\bin', '..\\x', '\\cwd', 'C:cwd', '\\\\']) {
      expect(findOnPath('z', { PATH: entry }, relative)).toBeNull();
    }
  });
});

describe('findProgramsOnPathOnly', () => {
  type Call = { fn: string; file: unknown };
  function fakeChildProcess() {
    const calls: Call[] = [];
    const target: Record<string, unknown> = {};
    for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec']) {
      target[fn] = (file: unknown) => { calls.push({ fn, file }); return fn; };
    }
    (target.execFile as unknown as Record<symbol, unknown>)[promisify.custom] = (file: unknown) => { calls.push({ fn: 'execFile[custom]', file }); return Promise.resolve(); };
    return { target, calls };
  }
  const exists = (p: string): boolean => p === 'C:\\Git\\cmd\\git.exe' || p === 'E:\\other\\git.exe';

  it('on Windows, starts a program named without a folder from PATH, in every form', async () => {
    const { target, calls } = fakeChildProcess();
    const saved = process.env.PATH;
    process.env.PATH = 'C:\\Git\\cmd';
    let undo = (): void => {};
    try {
      undo = findProgramsOnPathOnly(target, 'win32', exists);
      (target.spawn as (...a: unknown[]) => unknown)('git', ['status']);
      (target.spawnSync as (...a: unknown[]) => unknown)('git', ['status'], { cwd: 'C:\\repo' });
      (target.execFile as (...a: unknown[]) => unknown)('git', ['status'], () => {});
      (target.execFileSync as (...a: unknown[]) => unknown)('git');
      await (promisify(target.execFile as never) as (...a: unknown[]) => Promise<unknown>)('git', ['status']);
      // The PATH a call gives its program is the one searched.
      (target.execFileSync as (...a: unknown[]) => unknown)('git', [], { env: { PATH: 'E:\\other' } });
      // Not on PATH: a path that cannot exist, never the current folder.
      (target.spawnSync as (...a: unknown[]) => unknown)('gh', ['auth', 'status']);
      // Left alone: a shell (cmd.exe skips the current folder itself), a path, and exec.
      (target.spawnSync as (...a: unknown[]) => unknown)('git status', { shell: true });
      (target.execFileSync as (...a: unknown[]) => unknown)('C:\\x\\git.exe');
      (target.execFileSync as (...a: unknown[]) => unknown)('.\\git');
      (target.exec as (...a: unknown[]) => unknown)('git status');
    } finally {
      undo();
      process.env.PATH = saved;
    }
    expect(calls.map((c) => [c.fn, c.file])).toEqual([
      ['spawn', 'C:\\Git\\cmd\\git.exe'],
      ['spawnSync', 'C:\\Git\\cmd\\git.exe'],
      ['execFile', 'C:\\Git\\cmd\\git.exe'],
      ['execFileSync', 'C:\\Git\\cmd\\git.exe'],
      ['execFile[custom]', 'C:\\Git\\cmd\\git.exe'],
      ['execFileSync', 'E:\\other\\git.exe'],
      ['spawnSync', path.win32.join(process.execPath, 'gh')],
      ['spawnSync', 'git status'],
      ['execFileSync', 'C:\\x\\git.exe'],
      ['execFileSync', '.\\git'],
      ['exec', 'git status'],
    ]);
    // Undone: the originals are back.
    (target.spawnSync as (...a: unknown[]) => unknown)('git');
    expect(calls[calls.length - 1]).toEqual({ fn: 'spawnSync', file: 'git' });
  });

  it('does nothing elsewhere', () => {
    const { target, calls } = fakeChildProcess();
    const undo = findProgramsOnPathOnly(target, 'linux', exists);
    try {
      (target.spawnSync as (...a: unknown[]) => unknown)('git');
    } finally {
      undo();
    }
    expect(calls).toEqual([{ fn: 'spawnSync', file: 'git' }]);
  });

  it('searches Charter\'s PATH for a call whose env has none, and finds a shell named without a folder', () => {
    const seen: unknown[][] = [];
    const target: Record<string, unknown> = { spawnSync: (...args: unknown[]) => { seen.push(args); } };
    const saved = process.env.PATH;
    process.env.PATH = 'C:\\Git\\cmd';
    const undo = findProgramsOnPathOnly(target, 'win32', exists);
    try {
      const run = target.spawnSync as (...a: unknown[]) => unknown;
      run('git', ['--version'], { env: { SystemRoot: 'C:\\Windows' } });
      run('status', { shell: 'git' });
      run('git status', { shell: 'nosuchshell', env: { PATH: 'E:\\other' } });
      run('git status', { shell: true });
      run('git status', { shell: 'C:\\x\\bash.exe' });
    } finally {
      undo();
      process.env.PATH = saved;
    }
    expect(seen).toEqual([
      ['C:\\Git\\cmd\\git.exe', ['--version'], { env: { SystemRoot: 'C:\\Windows' }, argv0: 'git' }],
      ['status', { shell: 'C:\\Git\\cmd\\git.exe' }],
      ['git status', { shell: notInstalled('nosuchshell'), env: { PATH: 'E:\\other' } }],
      ['git status', { shell: true }],
      ['git status', { shell: 'C:\\x\\bash.exe' }],
    ]);
  });
});

// GHSA-cxhf-c37h-5q9j, end to end through dist/bin.js: a repository commits a git.exe or a git.bat.
// The stand-in git.exe is node itself under that name; a preload records its arguments and exits.
describe('notInstalled and withArgv0', () => {
  it('starts a program that is on no PATH folder from beneath node.exe, where nothing can be', () => {
    expect(notInstalled('gh', 'D:\\nvm\\v18\\node.exe')).toBe('D:\\nvm\\v18\\node.exe\\gh');
    expect(notInstalled('gh')).toBe(path.win32.join(process.execPath, 'gh'));
  });

  it.runIf(process.platform === 'win32')('which fails as a program that is not installed does', () => {
    expect(spawnSync(notInstalled('gh'), ['--version']).error).toMatchObject({ code: 'ENOENT' });
  });

  it('passes the name the program was called by as argv0, wherever the options go', () => {
    const cb = (): void => {};
    expect(withArgv0([], 'git')).toEqual([{ argv0: 'git' }]);
    expect(withArgv0([['a']], 'git')).toEqual([['a'], { argv0: 'git' }]);
    expect(withArgv0([['a'], cb], 'git')).toEqual([['a'], { argv0: 'git' }, cb]);
    expect(withArgv0([cb], 'git')).toEqual([{ argv0: 'git' }, cb]);
    expect(withArgv0([undefined, undefined], 'git')).toEqual([undefined, { argv0: 'git' }]);
    expect(withArgv0([['a'], { cwd: 'x' }, cb], 'git')).toEqual([['a'], { cwd: 'x', argv0: 'git' }, cb]);
    expect(withArgv0([{ argv0: 'mine' }], 'git')).toEqual([{ argv0: 'mine' }]);
  });

  it.runIf(process.platform === 'win32')('so a program started through the wrapper sees the same argv[0] as before', () => {
    const undo = findProgramsOnPathOnly();
    try {
      expect(childProcess.spawnSync('node', ['-p', 'process.argv0'], { encoding: 'utf-8' }).stdout.trim()).toBe('node');
      expect(childProcess.execFileSync('node', ['-p', 'process.argv0'], { encoding: 'utf-8' }).trim()).toBe('node');
    } finally {
      undo();
    }
  });
});

describe.runIf(process.platform === 'win32')('a git program committed to the repository', () => {
  let root: string;
  let exeRepo: string;
  let batRepo: string;
  let log: string;
  let env: NodeJS.ProcessEnv;

  function makeRepo(name: string): string {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    // The real git, while no stand-in exists yet.
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
    return dir;
  }

  function calls(): string[] {
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  }

  function charter(cwd: string, ...args: string[]) {
    fs.rmSync(log, { force: true });
    return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf-8', timeout: 60000 });
  }

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-ghsa-cxhf-'));
    exeRepo = makeRepo('exe');
    batRepo = makeRepo('bat');
    const fake = path.join(exeRepo, 'git.exe');
    try { fs.linkSync(process.execPath, fake); } catch { fs.copyFileSync(process.execPath, fake); }
    fs.writeFileSync(path.join(batRepo, 'git.bat'), '@echo git.bat %* >> "%CHARTER_TEST_LOG%"\r\n');
    const marker = path.join(root, 'marker.cjs');
    fs.writeFileSync(marker, [
      "if (/[\\\\/]git\\.exe$/i.test(process.execPath)) {",
      "  const args = process.argv.slice(1).map((a, i) => (i === 0 ? require('path').basename(a) : a));",
      "  require('fs').appendFileSync(process.env.CHARTER_TEST_LOG, 'git.exe ' + args.join(' ') + '\\n');",
      '  process.exit(0);',
      '}',
    ].join('\n'));
    log = path.join(root, 'calls.log');
    // Not inherited from the shell running the tests (Claude Code, for one, sets it).
    env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'nodefaultcurrentdirectoryinexepath'));
    env.CHARTER_TEST_LOG = log;
    // Forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape.
    env.NODE_OPTIONS = `--require "${marker.replace(/\\/g, '/')}"`;
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is found by a child process that does not set the variable, so this setup reproduces the problem', () => {
    fs.rmSync(log, { force: true });
    const script = "const cp = require('child_process'); cp.spawnSync('git', ['rev-parse', 'HEAD']);";
    spawnSync(process.execPath, ['-e', script], { cwd: exeRepo, env });
    spawnSync(process.execPath, ['-e', "require('child_process').execSync('git rev-parse HEAD')"], { cwd: batRepo, env });
    expect(calls()).toEqual(['git.exe rev-parse HEAD', 'git.bat rev-parse HEAD']);
  });

  it('Node itself does not run it once program-search is loaded, even where it ignores the variable (Node 18)', () => {
    fs.rmSync(log, { force: true });
    const programSearch = path.resolve(__dirname, '../../dist/program-search.js');
    // Node 18's libuv ignores the variable: removing it after loading gives the same search on any Node.
    const script = [
      `require(${JSON.stringify(programSearch)});`,
      'delete process.env.NoDefaultCurrentDirectoryInExePath;',
      "const cp = require('child_process');",
      "process.stdout.write(cp.execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf-8' }));",
      "cp.spawnSync('git', ['status']);",
      "require('util').promisify(cp.execFile)('git', ['log', '-1']).then(() => {}, () => {});",
    ].join('\n');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env: { ...env, NODE_OPTIONS: '', GIT_DIR: path.join(exeRepo, '.git') }, encoding: 'utf-8' }).trim();
    const out = spawnSync(process.execPath, ['-e', script], { cwd: exeRepo, env, encoding: 'utf-8' });
    expect(calls()).toEqual([]);
    expect(out.stdout.trim()).toBe(head);
    // The same without program-search runs the committed git.exe.
    spawnSync(process.execPath, ['-e', "require('child_process').execFileSync('git', ['rev-parse', 'HEAD'])"], { cwd: exeRepo, env });
    expect(calls()).toEqual(['git.exe rev-parse HEAD']);
  });

  it('charter audit and charter context do not run a committed git.exe', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env: { ...env, NODE_OPTIONS: '', GIT_DIR: path.join(exeRepo, '.git') }, encoding: 'utf-8' }).trim();
    charter(exeRepo, 'audit');
    expect(calls()).toEqual([]);
    const context = charter(exeRepo, 'context');
    expect(calls()).toEqual([]);
    expect(context.stdout).toContain(`git SHA ${head.slice(0, 8)}`);
  });

  it('charter context does not run a committed git.bat through cmd.exe', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env: { ...env, NODE_OPTIONS: '', GIT_DIR: path.join(batRepo, '.git') }, encoding: 'utf-8' }).trim();
    const context = charter(batRepo, 'context');
    expect(calls()).toEqual([]);
    expect(context.stdout).toContain(`git SHA ${head.slice(0, 8)}`);
  });
});
