/** GHSA-j4x3-rr9v-x6r5: links that a repository commits must not take Charter's reads and writes out of it. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs'; // the default import is the object that the guard wraps
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installOutsideLinkGuard, type OutsideLinkGuardOptions } from '../outside-link-guard';

const BIN = path.resolve(__dirname, '../../dist/bin.js');
const ADF = 'ADF: 0.1\n\nCONTEXT:\n  - OUTSIDE\n';
let tmp: string;
let repo: string;
let out: string;
let undo: (() => void) | undefined;
let warnings: string[];
const inRepo = (...parts: string[]) => path.join(repo, ...parts);
const install = (options: OutsideLinkGuardOptions = {}) => { undo = installOutsideLinkGuard({ cwd: repo, warn: m => warnings.push(m), ...options }); };
/** A folder link: a junction on Windows, which needs no rights. */
const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, 'junction');
const REFUSED = { code: 'ERR_CHARTER_OUTSIDE_LINK' };

const fileLinks = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-link-probe-'));
  try {
    fs.symlinkSync('x', path.join(dir, 'l'));
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

beforeEach(() => {
  warnings = [];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-out-link-'));
  repo = path.join(tmp, 'repo');
  out = path.join(tmp, 'out');
  for (const dir of [inRepo('.git', 'hooks'), inRepo('.ai'), inRepo('docs'), out]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(out, 'x.adf'), ADF);
  fs.writeFileSync(inRepo('docs', 'x.adf'), ADF);
});
afterEach(() => {
  undo?.();
  undo = undefined;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('folder links', () => {
  it('refuses every way to write through one that leads outside', async () => {
    linkDir(out, inRepo('.charter'));
    install();
    const to = inRepo('.charter', 'x.adf');
    const calls: Array<() => unknown> = [
      () => fs.writeFileSync(to, 'x'), () => fs.appendFileSync(to, 'x'), () => fs.openSync(to, 'a'), () => fs.openSync(to, 'r+'),
      () => fs.openSync(to, fs.constants.O_RDWR), () => fs.createWriteStream(to), () => fs.truncateSync(to), () => fs.mkdirSync(inRepo('.charter', 'a', 'b'), { recursive: true }),
      () => fs.copyFileSync(inRepo('docs', 'x.adf'), to), () => fs.renameSync(inRepo('docs', 'x.adf'), to), () => fs.renameSync(to, inRepo('docs', 'y')),
      () => fs.rmSync(to), () => fs.unlinkSync(to), () => fs.chmodSync(to, 0o600), () => fs.writeFileSync(inRepo('.charter', 'new'), 'x'),
    ];
    for (const call of calls) expect(call, String(call)).toThrow(expect.objectContaining(REFUSED));
    await expect(fs.promises.writeFile(to, 'x')).rejects.toMatchObject(REFUSED);
    await expect(new Promise((resolve, reject) => fs.writeFile(to, 'x', e => (e ? reject(e) : resolve(1))))).rejects.toMatchObject(REFUSED);
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
    expect(fs.readFileSync(path.join(out, 'x.adf'), 'utf-8')).toBe(ADF);
    expect(warnings.filter(w => w.includes('x.adf'))).toHaveLength(1);
  });

  it('refuses to write into .git through a link, and allows .git itself', () => {
    linkDir(inRepo('.git', 'hooks'), inRepo('generated'));
    install();
    expect(() => fs.writeFileSync(inRepo('generated', 'pre-commit'), 'x')).toThrow(/\.git folder/);
    fs.writeFileSync(inRepo('.git', 'hooks', 'pre-commit'), 'x');
  });

  it('keeps what is in .ai/ in it, for reads too', () => {
    linkDir(out, inRepo('.ai', 'sub'));
    linkDir(inRepo('docs'), inRepo('.ai', 'docs'));
    fs.mkdirSync(inRepo('.ai', 'real'));
    fs.writeFileSync(inRepo('.ai', 'real', 'x.adf'), ADF);
    linkDir(inRepo('.ai', 'real'), inRepo('.ai', 'alias'));
    install();
    for (const dir of ['sub', 'docs']) {
      expect(() => fs.readFileSync(inRepo('.ai', dir, 'x.adf'))).toThrow(expect.objectContaining(REFUSED));
      expect(() => fs.writeFileSync(inRepo('.ai', dir, 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
    }
    expect(fs.readFileSync(inRepo('.ai', 'alias', 'x.adf'), 'utf-8')).toBe(ADF);
  });

  it('takes .ai itself as a link in the repository, and not to somewhere else', () => {
    fs.rmdirSync(inRepo('.ai'));
    linkDir(inRepo('docs'), inRepo('.ai'));
    install();
    expect(fs.readFileSync(inRepo('.ai', 'x.adf'), 'utf-8')).toBe(ADF);
    undo!();
    fs.rmSync(inRepo('.ai'));
    linkDir(out, inRepo('.ai'));
    install();
    expect(() => fs.readFileSync(inRepo('.ai', 'x.adf'))).toThrow(expect.objectContaining(REFUSED));
  });

  it('covers the folder given with --ai-dir, in another place too', () => {
    const other = path.join(tmp, 'rules');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'core.adf'), ADF);
    linkDir(out, path.join(other, 'sub'));
    install({ aiDir: other });
    expect(fs.readFileSync(path.join(other, 'core.adf'), 'utf-8')).toBe(ADF);
    expect(() => fs.writeFileSync(path.join(other, 'sub', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it('leaves alone: links that stay in the repository, other reads, paths the user gives, a repository behind a link', () => {
    linkDir(inRepo('docs'), inRepo('manual'));
    linkDir(out, inRepo('vendor'));
    linkDir(repo, path.join(tmp, 'alias'));
    install();
    fs.writeFileSync(inRepo('manual', 'new.md'), 'x');
    expect(fs.readFileSync(inRepo('vendor', 'x.adf'), 'utf-8')).toBe(ADF);
    fs.writeFileSync(path.join(out, 'report.json'), 'x');
    undo!();
    install({ cwd: path.join(tmp, 'alias') });
    fs.writeFileSync(path.join(tmp, 'alias', '.ai', 'core.adf'), ADF);
    fs.writeFileSync(path.join(tmp, 'alias', 'docs', 'more.md'), 'x');
    expect(warnings).toEqual([]);
  });

  it('allows rules shared from another .ai/ of the repository', () => {
    fs.mkdirSync(inRepo('packages', 'a', '.ai'), { recursive: true });
    fs.writeFileSync(inRepo('.ai', 'core.adf'), ADF);
    linkDir(inRepo('.ai'), inRepo('packages', 'a', '.ai', 'shared'));
    install();
    expect(fs.readFileSync(inRepo('packages', 'a', '.ai', 'shared', 'core.adf'), 'utf-8')).toBe(ADF);
  });

  it('covers another folder that a flag names', () => {
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    linkDir(out, path.join(other, '.github'));
    install({ folders: [other] });
    expect(() => fs.writeFileSync(path.join(other, '.github', 'new.yml'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it.each([['--path', true], ['--ai-dir', false], ['the nearest .git', undefined]])('keeps a project below the current folder in itself (%s)', (_, byPath) => {
    const sibling = path.join(tmp, 'sibling', '.ai');
    fs.mkdirSync(sibling, { recursive: true });
    if (byPath !== undefined) fs.rmSync(inRepo('.git'), { recursive: true });
    linkDir(sibling, inRepo('.ai', 'sub'));
    linkDir(sibling, inRepo('.charter'));
    install({ cwd: tmp, ...(byPath ? { folders: [repo] } : byPath === false ? { aiDir: inRepo('.ai') } : {}) });
    for (const file of [inRepo('.ai', 'sub', 'x'), inRepo('.charter', 'x')]) expect(() => fs.writeFileSync(file, 'x'), file).toThrow(expect.objectContaining(REFUSED));
    fs.writeFileSync(inRepo('.ai', 'core.adf'), ADF);
  });

  it('does not trust a folder that a flag names when it is a link', () => {
    linkDir(out, inRepo('pkg'));
    install({ folders: [inRepo('pkg')] });
    expect(() => fs.writeFileSync(inRepo('pkg', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it('does not trust a repository that a link in another one leads to', () => {
    fs.mkdirSync(path.join(out, 'other', '.git'), { recursive: true });
    linkDir(out, inRepo('pkg'));
    const other = inRepo('pkg', 'other');
    install({ cwd: path.join(out, 'other'), folders: [other] });
    for (const file of [path.join(other, 'x'), path.join(other, '.git', 'x')]) expect(() => fs.writeFileSync(file, 'x'), file).toThrow(expect.objectContaining(REFUSED));
    fs.writeFileSync(path.join(out, 'other', '.git', 'x'), 'x');
  });

  it("opens a repository through the user's own link", () => {
    const own = path.join(tmp, 'own');
    linkDir(repo, own);
    install({ cwd: out, folders: [own] });
    fs.writeFileSync(path.join(own, '.ai', 'core.adf'), ADF);
    fs.writeFileSync(path.join(own, '.git', 'x'), 'x');
    linkDir(out, inRepo('.charter'));
    expect(() => fs.writeFileSync(path.join(own, '.charter', 'x'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it('does not say on every run that the log is not written', () => {
    linkDir(out, inRepo('.charter'));
    install();
    expect(() => fs.appendFileSync(inRepo('.charter', 'telemetry', 'events.ndjson'), 'x')).toThrow(expect.objectContaining(REFUSED));
    expect(warnings).toEqual([]);
  });

  it('does not take a repository above a folder it does not track for its own', () => {
    const git = (...args: string[]) => expect(spawnSync('git', args, { cwd: repo }).status).toBe(0);
    fs.rmSync(inRepo('.git'), { recursive: true });
    git('init', '-q');
    fs.mkdirSync(inRepo('unpacked'));
    linkDir(inRepo('docs'), inRepo('unpacked', '.charter'));
    install({ cwd: inRepo('unpacked') });
    expect(() => fs.writeFileSync(inRepo('unpacked', '.charter', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
    undo!();
    fs.writeFileSync(inRepo('unpacked', 'package.json'), '{}');
    git('add', 'unpacked/package.json');
    // A name that git could take for a pattern
    fs.mkdirSync(inRepo('[u]npacked'));
    linkDir(inRepo('docs'), inRepo('[u]npacked', '.charter'));
    install({ cwd: inRepo('[u]npacked') });
    expect(() => fs.writeFileSync(inRepo('[u]npacked', '.charter', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
    undo!();
    install({ cwd: inRepo('unpacked') });
    fs.writeFileSync(inRepo('unpacked', '.charter', 'x.adf'), 'x');
  });

  it('works in a git worktree', () => {
    fs.rmSync(inRepo('.git'), { recursive: true });
    fs.writeFileSync(inRepo('.git'), 'gitdir: ../elsewhere/.git/worktrees/repo\n');
    linkDir(out, inRepo('.charter'));
    install();
    fs.writeFileSync(inRepo('.ai', 'core.adf'), ADF);
    expect(() => fs.writeFileSync(inRepo('.charter', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it('knows the repository from a folder in it', () => {
    linkDir(out, inRepo('.charter'));
    install({ cwd: inRepo('docs') });
    expect(() => fs.writeFileSync(inRepo('.charter', 'x.adf'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });
});

describe.runIf(fileLinks)('file links', () => {
  it('refuses to write through one that leads outside, also when nothing is there yet', () => {
    fs.symlinkSync(path.join(out, 'x.adf'), inRepo('AGENTS.md'));
    fs.symlinkSync(path.join('..', 'out', 'new'), inRepo('GEMINI.md'));
    fs.symlinkSync('GEMINI.md', inRepo('CLAUDE.md'));
    install();
    for (const file of ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md']) {
      expect(() => fs.writeFileSync(inRepo(file), 'x'), file).toThrow(expect.objectContaining(REFUSED));
    }
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
  });

  it('reads a vendor file through one only for commands that do not move its text', () => {
    fs.symlinkSync(path.join(out, 'x.adf'), inRepo('CLAUDE.md'));
    fs.writeFileSync(inRepo('AGENTS.md'), 'agents');
    fs.symlinkSync('AGENTS.md', inRepo('GEMINI.md'));
    install();
    expect(fs.readFileSync(inRepo('CLAUDE.md'), 'utf-8')).toBe(ADF);
    undo!();
    install({ strictReads: true });
    expect(() => fs.readFileSync(inRepo('CLAUDE.md'))).toThrow(expect.objectContaining(REFUSED));
    expect(fs.readFileSync(inRepo('GEMINI.md'), 'utf-8')).toBe('agents');
    fs.writeFileSync(inRepo('GEMINI.md'), 'same file');
    expect(fs.readFileSync(inRepo('AGENTS.md'), 'utf-8')).toBe('same file');
  });

  it('follows each link before the .. after it, as the system does', () => {
    fs.symlinkSync('..', inRepo('d'));
    fs.symlinkSync('../..', inRepo('.ai', 'e'));
    fs.symlinkSync('.git/hooks', inRepo('g'));
    fs.symlinkSync('docs', inRepo('m'));
    fs.symlinkSync('d/../out-new', inRepo('CLAUDE.md'));
    fs.symlinkSync('e/../out-new', inRepo('.ai', '.adf.lock'));
    fs.symlinkSync('g/../new-hook', inRepo('AGENTS.md'));
    fs.symlinkSync('m/../REAL.md', inRepo('GEMINI.md'));
    install();
    if (process.platform !== 'win32') expect(() => fs.writeFileSync(`${repo}/d/../out-new`, 'x')).toThrow(expect.objectContaining(REFUSED));
    for (const file of ['CLAUDE.md', path.join('.ai', '.adf.lock'), 'AGENTS.md']) {
      expect(() => fs.writeFileSync(inRepo(file), 'x'), file).toThrow(expect.objectContaining(REFUSED));
    }
    fs.writeFileSync(inRepo('REAL.md'), '');
    if (process.platform !== 'win32') {
      fs.writeFileSync(inRepo('GEMINI.md'), 'x');
      expect(fs.readFileSync(inRepo('REAL.md'), 'utf-8')).toBe('x');
    }
  });

  it.runIf(process.platform === 'linux')('is not misled by a link whose name is not valid text', () => {
    const bytes = (text: string) => Buffer.from(text, 'latin1');
    fs.symlinkSync('..', bytes(inRepo('d\xff')));
    fs.symlinkSync(bytes('d\xff/out/new'), inRepo('CLAUDE.md'));
    fs.symlinkSync(bytes('d\xff/out/x.adf'), inRepo('AGENTS.md'));
    install();
    for (const file of ['CLAUDE.md', 'AGENTS.md']) expect(() => fs.writeFileSync(inRepo(file), 'x'), file).toThrow(expect.objectContaining(REFUSED));
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
  });

  it('writes through no link to something that is not there, in the repository either', () => {
    fs.symlinkSync('AGENTS.md', inRepo('CLAUDE.md'));
    install();
    expect(() => fs.writeFileSync(inRepo('CLAUDE.md'), 'x')).toThrow(/not there/);
    expect(() => fs.mkdirSync(`${inRepo('CLAUDE.md')}/`)).toThrow(/not there/);
    fs.writeFileSync(inRepo('AGENTS.md'), 'x');
    fs.writeFileSync(inRepo('CLAUDE.md'), 'y');
    expect(fs.readFileSync(inRepo('AGENTS.md'), 'utf-8')).toBe('y');
  });

  it('gives up on links that go round', () => {
    fs.symlinkSync('b', inRepo('a'));
    fs.symlinkSync('a', inRepo('b'));
    install();
    expect(() => fs.writeFileSync(inRepo('a', 'x'), 'x')).toThrow(expect.objectContaining(REFUSED));
  });

  it('takes no text from outside for commands that write it to the repository', () => {
    fs.symlinkSync(path.join(out, 'x.adf'), inRepo('README.md'));
    install();
    expect(fs.readFileSync(inRepo('README.md'), 'utf-8')).toBe(ADF);
    expect(() => fs.copyFileSync(inRepo('README.md'), inRepo('copy'))).toThrow(expect.objectContaining(REFUSED));
    undo!();
    install({ strictReads: true });
    expect(() => fs.readFileSync(inRepo('README.md'))).toThrow(expect.objectContaining(REFUSED));
  });

  it('deletes and renames the link itself', () => {
    fs.symlinkSync(path.join(out, 'x.adf'), inRepo('a'));
    fs.symlinkSync(path.join(out, 'x.adf'), inRepo('b'));
    install();
    fs.unlinkSync(inRepo('a'));
    fs.renameSync(inRepo('b'), inRepo('c'));
    expect(fs.readFileSync(path.join(out, 'x.adf'), 'utf-8')).toBe(ADF);
  });
});

describe('the charter program', { timeout: 60_000 }, () => {
  const charter = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { cwd: repo, encoding: 'utf-8' });
  const manifest = (more = '') => fs.writeFileSync(inRepo('.ai', 'manifest.adf'), `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n${more}`);

  it.each([
    ['adf', 'migrate', '--yes'], ['adf', 'tidy'], ['adf', 'bundle', '--task', 'widget'], ['adf', 'compile', '--target', 'agents', '--write'],
    ['adf', 'migrate', '--yes', '--ai-dir', '.ai'], ['bootstrap', '--yes', '--skip-install'], ['adf', 'fmt', '.ai/sub/x.adf', '--write'],
  ])('%s %s %s %s: a linked folder in .ai/', (...args) => {
    linkDir(out, inRepo('.ai', 'sub'));
    fs.writeFileSync(inRepo('.ai', 'core.adf'), 'ADF: 0.1\n\nCONTEXT:\n  - ok\n');
    manifest('  - sub/x.adf\n\nON_DEMAND:\n  - sub/new.adf (Triggers on: widget, gadget)\n');
    fs.writeFileSync(inRepo('CLAUDE.md'), '# P\n\n## Notes\n\n- The widget holds a gadget\n');
    const { stdout, stderr } = charter(...args);
    expect(stdout).not.toContain('OUTSIDE');
    if (args[1] !== 'tidy') expect(stderr).toContain('does not follow the link');
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
    expect(fs.readFileSync(path.join(out, 'x.adf'), 'utf-8')).toBe(ADF);
    expect(fs.readFileSync(inRepo('CLAUDE.md'), 'utf-8')).toContain('The widget holds a gadget');
  });

  it('does not log to a linked .charter folder, and still answers', () => {
    linkDir(out, inRepo('.charter'));
    expect(charter('--version')).toMatchObject({ status: 0, stdout: expect.stringContaining('charter v'), stderr: '' });
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
  });

  it('keeps to the project whose --config is given', () => {
    fs.rmSync(inRepo('.git'), { recursive: true });
    fs.mkdirSync(inRepo('.charter'));
    linkDir(out, inRepo('.charter', 'telemetry'));
    spawnSync(process.execPath, [BIN, '--version', '--config', path.join('repo', '.charter')], { cwd: tmp });
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
  });

  it.runIf(process.platform === 'linux')('does not run in a folder whose name is not valid text', () => {
    const bytes = (text: string) => Buffer.from(text, 'latin1');
    fs.mkdirSync(bytes(inRepo('p\xffg')));
    fs.symlinkSync(out, bytes(inRepo('p\xffg/.charter')));
    fs.mkdirSync(inRepo('p\uFFFDg')); // the lookalike
    const run = (dir: string) => spawnSync('sh', ['-c', `cd ${dir} && exec "$0" "$1" --version`, process.execPath, BIN], { cwd: repo, encoding: 'utf-8' });
    expect(run('p$(printf "\\377")g')).toMatchObject({ status: 2, stderr: expect.stringContaining('not valid text') });
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
    expect(run('p$(printf "\\357\\277\\275")g').status).toBe(0);
  });

  it.runIf(fileLinks)('takes no outside text into .ai/ or a backup', () => {
    manifest();
    fs.writeFileSync(inRepo('.ai', 'core.adf'), 'ADF: 0.1\n\nCONTEXT:\n  - ok\n');
    fs.writeFileSync(path.join(out, 'x.adf'), '{"name":"OUTSIDE","description":"OUTSIDE"}');
    fs.mkdirSync(inRepo('.charter'));
    for (const file of ['README.md', 'package.json', '.mcp.json', path.join('.charter', 'config.json')]) fs.symlinkSync(path.join(out, 'x.adf'), inRepo(file));
    for (const args of [['adf', 'populate', '--yes'], ['init', '--force'], ['bootstrap', '--yes', '--force', '--skip-install']]) charter(...args);
    const real = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === '.git' ? [] : real(path.join(dir, e.name))) : e.isFile() ? [path.join(dir, e.name)] : []));
    expect(real(repo).filter(f => fs.readFileSync(f, 'utf-8').includes('OUTSIDE') && !f.endsWith(path.join('docs', 'x.adf')))).toEqual([]);
  });

  it.runIf(fileLinks)('does not create a file outside through a link and ..', () => {
    manifest('\nON_DEMAND:\n  - new.adf (Triggers on: widget, gadget)\n');
    fs.writeFileSync(inRepo('.ai', 'core.adf'), 'ADF: 0.1\n\nCONTEXT:\n  - ok\n');
    fs.symlinkSync('../..', inRepo('.ai', 'e'));
    fs.symlinkSync('e/out/created', inRepo('.ai', 'new.adf'));
    fs.symlinkSync('../../out', inRepo('docs', 'o'));
    fs.symlinkSync('docs/o/../created', inRepo('AGENTS.md'));
    fs.writeFileSync(inRepo('CLAUDE.md'), '# P\n\n## Notes\n\n- The widget holds a gadget\n');
    charter('adf', 'migrate', '--yes');
    charter('adf', 'compile', '--target', 'agents', '--write');
    expect(fs.readdirSync(out)).toEqual(['x.adf']);
    expect(fs.readdirSync(tmp).sort()).toEqual(['out', 'repo']);
  });

  it.runIf(fileLinks)('leaves the file that .ai/core.adf or CLAUDE.md leads to as it was', () => {
    const rc = path.join(out, 'x.adf');
    manifest();
    fs.symlinkSync(rc, inRepo('.ai', 'core.adf'));
    fs.writeFileSync(inRepo('CLAUDE.md'), '# P\n\n## Notes\n\n- The door is red\n');
    expect(charter('adf', 'migrate', '--yes').status).not.toBe(0);
    fs.unlinkSync(inRepo('.ai', 'core.adf'));
    fs.writeFileSync(inRepo('.ai', 'core.adf'), 'ADF: 0.1\n');
    fs.unlinkSync(inRepo('CLAUDE.md'));
    fs.symlinkSync(rc, inRepo('CLAUDE.md'));
    expect(charter('adf', 'migrate', '--yes').status).not.toBe(0);
    expect(charter('adf', 'compile', '--target', 'claude', '--write').status).not.toBe(0);
    expect(fs.readFileSync(rc, 'utf-8')).toBe(ADF);
    expect(fs.readFileSync(inRepo('.ai', 'core.adf'), 'utf-8')).not.toContain('OUTSIDE');
  });
});
