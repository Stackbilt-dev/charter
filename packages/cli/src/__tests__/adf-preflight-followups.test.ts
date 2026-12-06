/**
 * Preflight follow-ups (#460):
 * 1. a module only the task or --keywords loads is listed under `For task:`
 *    and never sets `binds` (JSON `taskModules`), on the CLI and over MCP;
 * 2. with `.ai/` below the git root, a file finds the same ceiling as in the
 *    flat layout, however it is spelled and from any cwd;
 * 3. Git Bash / MSYS `/c/...` paths on Windows read as `C:\...`;
 * 4. a file that does not exist yet, given repo-relative from a
 *    subdirectory, is read as repo-relative.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { fromMsysPath, relativizeFilePath } from '../commands/adf-path-tokens';
import type { FileCeiling } from '../commands/adf-ceilings';
import { projectContextContent, resolveProjectContext } from '../commands/project-context';

const originalCwd = process.cwd();
const repoRoot = path.resolve(__dirname, '../../../..');
const tempDirs: string[] = [];
const onWindows = process.platform === 'win32';

afterEach(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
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

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

interface Run { code: number; out: string[]; err: string[] }

function run(format: 'json' | 'text', args: string[]): Run {
  const options: CLIOptions = { configPath: tempDir('charter-460-cfg-'), format, ciMode: false, yes: false };
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { out.push(String(msg ?? '')); });
  vi.spyOn(console, 'error').mockImplementation((msg?: unknown) => { err.push(String(msg ?? '')); });
  const code = adfContextCommand(options, args);
  vi.restoreAllMocks();
  return { code, out, err };
}

function runJson(args: string[]): Record<string, unknown> {
  const r = run('json', args);
  expect(r.code).toBe(0);
  return JSON.parse(r.out.join('\n')) as Record<string, unknown>;
}

/** The ceiling values, without the display path (which is git-root relative). */
function values(ceilings: unknown): Array<Omit<FileCeiling, 'file'>> {
  return (ceilings as FileCeiling[]).map(({ file: _file, ...rest }) => rest);
}

const BILLING_RULES = [
  'billing.adf → "Amounts are integer cents"  (.ai/billing.adf:3)',
  'billing.adf → "Never delete ledger rows"  (.ai/billing.adf:4)',
];

/** `.ai/` (billing on demand, empty docs module, a ceiling on src/billing/ledger.ts) under `dir`. */
function writeProject(dir: string): void {
  write(path.join(dir, '.ai', 'manifest.adf'), `ADF: 0.1
DEFAULT_LOAD:
  - core.adf

ON_DEMAND:
  - billing.adf (Triggers on: billing)
  - empty.adf (Triggers on: docs)

METRICS:
  LEDGER_LOC: src/billing/ledger.ts
`);
  write(path.join(dir, '.ai', 'core.adf'), 'ADF: 0.1\nMETRICS:\n  ledger_loc: 1 / 12 [lines]\n');
  write(path.join(dir, '.ai', 'billing.adf'), 'ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - Amounts are integer cents\n  - Never delete ledger rows\n');
  write(path.join(dir, '.ai', 'empty.adf'), 'ADF: 0.1\nCONTEXT:\n  - Nothing load-bearing here\n');
  write(path.join(dir, 'src', 'billing', 'ledger.ts'), 'a\nb\nc\n');
  write(path.join(dir, 'src', 'plain.yml'), 'x: 1\n');
}

function flatProject(): string {
  const dir = tempDir('charter-460-flat-');
  writeProject(dir);
  process.chdir(dir);
  return dir;
}

describe('1. task-only modules are not Binds (#460)', () => {
  it('--keywords alone loads the module: binds false, listed under For task, rules kept', () => {
    flatProject();
    const json = runJson(['--files', 'src/plain.yml', '--keywords', 'billing']);
    expect(json.binds).toBe(false);
    expect(json.resolvedModules).toEqual(['core.adf', 'billing.adf']);
    expect(json.taskModules).toEqual(['billing.adf']);
    expect((json.rules as Array<{ module: string }>).map(r => r.module)).toEqual(['billing.adf', 'billing.adf']);

    const text = run('text', ['--files', 'src/plain.yml', '--keywords', 'billing']).out;
    expect(text.slice(0, 3)).toEqual([
      'Nothing binds src/plain.yml: no on-demand module or ceiling applies.',
      `For task:  ${BILLING_RULES[0]}`,
      `           ${BILLING_RULES[1]}`,
    ]);
    // The module detail still follows, since --keywords asked for it.
    expect(text).toContain('    billing.adf (ON_DEMAND)');
  });

  it('--bundle: same binds and taskModules in JSON, and the For task block on stderr', () => {
    flatProject();
    const json = runJson(['--files', 'src/plain.yml', '--keywords', 'billing', '--bundle']);
    expect(json).toMatchObject({ binds: false, taskModules: ['billing.adf'] });
    expect(json.content).toContain('Amounts are integer cents');
    const text = run('text', ['--files', 'src/plain.yml', '--keywords', 'billing', '--bundle']);
    expect(text.err.slice(0, 2)).toEqual(['Nothing binds src/plain.yml: no on-demand module or ceiling applies.', `For task:  ${BILLING_RULES[0]}`]);
    expect(text.out.join('\n')).toMatch(/^ADF: 0\.1/);
  });

  it('a file that binds keeps Binds for its own modules and lists the task module after them', () => {
    flatProject();
    const json = runJson(['--files', 'src/billing/ledger.ts', '--keywords', 'docs']);
    expect(json).toMatchObject({ binds: true, taskModules: ['empty.adf'] });
    const text = run('text', ['--files', 'src/billing/ledger.ts', '--keywords', 'docs']).out;
    expect(text.slice(0, 4)).toEqual([
      `Binds:     ${BILLING_RULES[0]}`,
      `           ${BILLING_RULES[1]}`,
      'For task:  empty.adf (no load-bearing rules)',
      'Headroom:  ledger_loc 4/12 → 8 lines left [pass] (core.adf)',
    ]);
  });

  it('a module both the file and the task trigger is the file\'s, not the task\'s', () => {
    flatProject();
    const json = runJson(['--files', 'src/billing/ledger.ts', '--keywords', 'billing']);
    expect(json).toMatchObject({ binds: true, taskModules: [] });
    expect(run('text', ['--files', 'src/billing/ledger.ts', '--keywords', 'billing']).out[0]).toBe(`Binds:     ${BILLING_RULES[0]}`);
  });

  it('without a task module the nothing-binds answer is unchanged: one line, taskModules empty', () => {
    flatProject();
    expect(run('text', ['--files', 'src/plain.yml']).out)
      .toEqual(['Nothing binds src/plain.yml: no on-demand module or ceiling applies. Default modules only.']);
    expect(runJson(['--files', 'src/plain.yml']).taskModules).toEqual([]);
  });

  it('MCP getProjectContext gives the CLI answer: task bundle, the same text, the same fields', () => {
    const root = flatProject();
    const cli = runJson(['--files', 'src/plain.yml', '--keywords', 'billing']);
    const cliText = run('text', ['--files', 'src/plain.yml', '--keywords', 'billing']).out;
    const result = resolveProjectContext(path.join(root, '.ai'), 'billing', ['src/plain.yml']);
    expect(result.binds).toBe(false);
    expect(result.preflight?.taskModules).toEqual(['billing.adf']);
    expect(result.preflightText?.split('\n')).toEqual(cliText.slice(0, 3));
    const content = projectContextContent(result);
    expect(content).toHaveLength(3);
    expect(content[0].text).toContain('Amounts are integer cents');
    const fields = JSON.parse(content[2].text) as Record<string, unknown>;
    for (const key of ['rules', 'ceilings', 'unreadable', 'binds', 'nextActions', 'taskModules']) {
      expect(fields[key], key).toEqual(cli[key]);
    }
  });

  it('this repo: --files .github/workflows/ci.yml --keywords adf -> binds false, adf-dev.adf still loaded', () => {
    process.chdir(repoRoot);
    const ci = ['.github', 'workflows', 'ci.yml'].join('/');
    const json = runJson(['--files', ci, '--keywords', 'adf']);
    expect(json.binds).toBe(false);
    expect(json.resolvedModules).toContain('adf-dev.adf');
    expect(json.taskModules).toEqual(['adf-dev.adf']);
    const text = run('text', ['--files', ci, '--keywords', 'adf']).out;
    expect(text[0]).toBe(`Nothing binds ${ci}: no on-demand module or ceiling applies.`);
    expect(text[1]).toMatch(/^For task: {2}adf-dev\.adf → "/);
    expect(text.some(l => l.startsWith('Binds:'))).toBe(false);
    const mcp = resolveProjectContext(path.join(repoRoot, '.ai'), 'adf', [ci]);
    expect(mcp.binds).toBe(false);
    expect(mcp.bundle.resolvedModules).toContain('adf-dev.adf');
    expect(mcp.preflight?.taskModules).toEqual(['adf-dev.adf']);
  }, 30_000);
});

describe('2. .ai/ one level below the git root (#460)', () => {
  /** A git repo with the project (its .ai/ and sources) under apps/web/. */
  function nestedRepo(): { gitRoot: string; project: string } {
    const gitRoot = tempDir('charter-460-mono-');
    execFileSync('git', ['init', '-q'], { cwd: gitRoot, stdio: 'ignore' });
    const project = path.join(gitRoot, 'apps', 'web');
    writeProject(project);
    return { gitRoot, project };
  }

  it('reports the flat layout\'s ceilings for every spelling, CLI and MCP, from any cwd', () => {
    const flatRoot = tempDir('charter-460-flat-git-');
    execFileSync('git', ['init', '-q'], { cwd: flatRoot, stdio: 'ignore' });
    writeProject(flatRoot);
    process.chdir(flatRoot);
    const flat = values(runJson(['--files', 'src/billing/ledger.ts']).ceilings);
    expect(flat).toEqual([{ metric: 'ledger_loc', value: 4, ceiling: 12, headroom: 8, status: 'pass', module: 'core.adf' }]);

    const { gitRoot, project } = nestedRepo();
    const aiDir = path.join(project, '.ai');
    const cases: Array<[string, string, string[]]> = [
      ['project dir, default --ai-dir', project, ['--files', 'src/billing/ledger.ts']],
      ['git root, METRICS spelling', gitRoot, ['--files', 'src/billing/ledger.ts', '--ai-dir', 'apps/web/.ai']],
      ['git root, repo-relative', gitRoot, ['--files', 'apps/web/src/billing/ledger.ts', '--ai-dir', 'apps/web/.ai']],
      ['git root, absolute', gitRoot, ['--files', path.join(project, 'src', 'billing', 'ledger.ts'), '--ai-dir', aiDir]],
      ['src/billing, cwd-relative', path.join(project, 'src', 'billing'), ['--files', 'ledger.ts', '--ai-dir', '../../.ai']],
    ];
    for (const [label, cwd, args] of cases) {
      process.chdir(cwd);
      const out = runJson(args);
      expect(values(out.ceilings), label).toEqual(flat);
      // Locations stay relative to the git root, as for rules.
      expect((out.ceilings as FileCeiling[])[0].file, label).toBe('apps/web/src/billing/ledger.ts');
      expect((out.rules as Array<{ file: string }>)[0].file, label).toBe('apps/web/.ai/billing.adf');
    }

    // MCP passes an absolute aiDir and may run from the git root or anywhere else.
    for (const cwd of [gitRoot, project, tempDir('charter-460-elsewhere-')]) {
      process.chdir(cwd);
      const mcp = resolveProjectContext(aiDir, undefined, ['src/billing/ledger.ts']);
      expect(values(mcp.preflight?.ceilings), cwd).toEqual(flat);
      expect(mcp.bundle.resolvedModules, cwd).toEqual(['core.adf', 'billing.adf']);
    }
  }, 30_000);

  it('a file that exists under the cwd is still read cwd-relative first', () => {
    const { gitRoot } = nestedRepo();
    write(path.join(gitRoot, 'src', 'billing', 'ledger.ts'), 'other\n');
    process.chdir(gitRoot);
    const out = runJson(['--files', 'src/billing/ledger.ts', '--ai-dir', 'apps/web/.ai']);
    // gitRoot/src/billing/ledger.ts is a different file, which no METRICS source names.
    expect(out.ceilings).toEqual([]);
  });
});

describe('3. Git Bash / MSYS paths on Windows (#460)', () => {
  it('fromMsysPath maps /<drive>/... and /cygdrive/<drive>/... on win32 only', () => {
    expect(fromMsysPath('/c/Users/x/repo/a.ts', 'win32')).toBe('C:\\Users\\x\\repo\\a.ts');
    expect(fromMsysPath('/D/work/a.ts', 'win32')).toBe('D:\\work\\a.ts');
    expect(fromMsysPath('/cygdrive/e/src/a.ts', 'win32')).toBe('E:\\src\\a.ts');
    expect(fromMsysPath('/c', 'win32')).toBe('C:\\');
    expect(fromMsysPath('/c//Users//x/', 'win32')).toBe('C:\\Users\\x');
    // Not a drive spelling, or not Windows: unchanged.
    expect(fromMsysPath('/cc/x.ts', 'win32')).toBe('/cc/x.ts');
    expect(fromMsysPath('/home/user/a.ts', 'win32')).toBe('/home/user/a.ts');
    expect(fromMsysPath('src/a.ts', 'win32')).toBe('src/a.ts');
    expect(fromMsysPath('C:\\x\\a.ts', 'win32')).toBe('C:\\x\\a.ts');
    expect(fromMsysPath('/c/Users/x/a.ts', 'linux')).toBe('/c/Users/x/a.ts');
  });

  it.runIf(onWindows)('relativizeFilePath reads an MSYS path as the drive path it names', () => {
    const root = 'C:\\Users\\x\\repo';
    expect(relativizeFilePath('/c/Users/x/repo/packages/adf/src/manifest.ts', root)).toBe('packages/adf/src/manifest.ts');
    expect(relativizeFilePath('/C/users/X/Repo/packages/adf/src/manifest.ts', root)).toBe('packages/adf/src/manifest.ts');
    expect(relativizeFilePath('/d/Users/x/repo/a.ts', root)).toBeNull();
  });

  it.runIf(onWindows)('routes, binds and measures the same as the native and repo-relative spellings, CLI and MCP', () => {
    const root = flatProject();
    const msys = (drive: string) => `/${drive}${root.slice(2).replace(/\\/g, '/')}/src/billing/ledger.ts`;
    const spellings = ['src/billing/ledger.ts', path.join(root, 'src', 'billing', 'ledger.ts'), msys(root[0].toLowerCase()), msys(root[0].toUpperCase())];
    const base = runJson(['--files', spellings[0]]);
    expect(base.binds).toBe(true);
    const baseText = run('text', ['--files', spellings[0]]).out;
    for (const spelling of spellings.slice(1)) {
      const out = runJson(['--files', spelling]);
      for (const key of ['keywords', 'resolvedModules', 'rules', 'ceilings', 'binds', 'contract', 'nextActions', 'taskModules']) {
        expect(out[key], `${spelling} ${key}`).toEqual(base[key]);
      }
      expect(run('text', ['--files', spelling]).out, spelling).toEqual(baseText);
      process.chdir(tempDir('charter-460-msys-cwd-'));
      const mcp = resolveProjectContext(path.join(root, '.ai'), undefined, [spelling]);
      expect(mcp.keywords, spelling).toEqual(base.keywords);
      expect(mcp.preflight?.ceilings, spelling).toEqual(base.ceilings);
      process.chdir(root);
    }
    // In a list with another file, too.
    const list = runJson(['--files', `src/plain.yml,${msys(root[0].toLowerCase())}`]);
    expect(list.resolvedModules).toEqual(base.resolvedModules);
    expect(list.ceilings).toEqual(base.ceilings);
  }, 30_000);
});

describe('4. a new file, repo-relative, from a subdirectory (#460)', () => {
  /** packages/adf and packages/cli, with a module for each; cwd packages/cli. */
  function monorepo(): string {
    const root = tempDir('charter-460-sub-');
    write(path.join(root, '.ai', 'manifest.adf'), `ADF: 0.1
DEFAULT_LOAD:
  - core.adf

ON_DEMAND:
  - adf-dev.adf (Triggers on: ADF)
  - cli-dev.adf (Triggers on: cli)
`);
    write(path.join(root, '.ai', 'core.adf'), 'ADF: 0.1\nCONTEXT:\n  - core\n');
    write(path.join(root, '.ai', 'adf-dev.adf'), 'ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - ADF has zero runtime dependencies\n');
    write(path.join(root, '.ai', 'cli-dev.adf'), 'ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - CLI exit codes are a contract\n');
    write(path.join(root, 'packages', 'adf', 'src', 'manifest.ts'), 'x\n');
    write(path.join(root, 'packages', 'cli', 'src', 'local.ts'), 'x\n');
    return root;
  }

  it('gives the same keywords, modules and answer as from the repo root', () => {
    const root = monorepo();
    const fromRoot = (files: string) => { process.chdir(root); return runJson(['--files', files]); };
    const fromSub = (files: string) => { process.chdir(path.join(root, 'packages', 'cli')); return runJson(['--files', files, '--ai-dir', '../../.ai']); };

    const atRoot = fromRoot('packages/adf/src/new-file.ts');
    expect(atRoot.keywords).toEqual(['adf', 'new', 'file']);
    expect(atRoot.resolvedModules).toEqual(['core.adf', 'adf-dev.adf']);
    process.chdir(root);
    const rootText = run('text', ['--files', 'packages/adf/src/new-file.ts']).out;

    const spellings = ['packages/adf/src/new-file.ts', './packages/adf/src/new-file.ts', ...(onWindows ? ['packages\\adf\\src\\new-file.ts'] : [])];
    for (const spelling of spellings) {
      const sub = fromSub(spelling);
      expect(sub.keywords, spelling).toEqual(atRoot.keywords);
      expect(sub.resolvedModules, spelling).toEqual(atRoot.resolvedModules);
      expect(sub.rules, spelling).toEqual(atRoot.rules);
      expect(run('text', ['--files', spelling, '--ai-dir', '../../.ai']).out, spelling).toEqual(rootText);
    }
    // Several files, one of them new.
    expect(fromSub('packages/adf/src/new-file.ts,src/local.ts').keywords).toEqual(['adf', 'new', 'file', 'cli', 'local']);
    // MCP from the subdirectory, absolute aiDir.
    process.chdir(path.join(root, 'packages', 'cli'));
    expect(resolveProjectContext(path.join(root, '.ai'), undefined, ['packages/adf/src/new-file.ts']).keywords).toEqual(atRoot.keywords);
  }, 30_000);

  it('keeps a new file cwd-relative when its first segment is not at the root, or is also under the cwd', () => {
    const root = monorepo();
    process.chdir(path.join(root, 'packages', 'cli'));
    expect(runJson(['--files', 'src/new-local.ts', '--ai-dir', '../../.ai']).keywords).toEqual(['cli', 'new', 'local']);
    fs.mkdirSync(path.join(root, 'src'));
    expect(runJson(['--files', 'src/new-local.ts', '--ai-dir', '../../.ai']).keywords).toEqual(['cli', 'new', 'local']);
    expect(relativizeFilePath('../escape/new.ts', root, path.join(root, 'packages', 'cli'))).toBe('packages/escape/new.ts');
  });
});
