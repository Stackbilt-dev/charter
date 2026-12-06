/**
 * Integration tests: every command the evidence gate and the preflight answer
 * print must run as printed, and nothing else, in bash, PowerShell (through a
 * `.ps1` and a corepack-style `.cmd` shim) and cmd under code pages 437 and
 * 65001, typed or saved in a UTF-8 `.cmd` file with LF line endings, and a
 * `.ps1` file without a byte-order mark (#448, reviews of PR #470). A
 * stand-in `pnpm` prints the arguments it receives.
 *
 * PowerShell reads curly quotes as quotes and splits a bare `-a.b`; a `.cmd`
 * shim started from PowerShell drops the double quotes around a word with no
 * space, so `&` runs and `)` closes the shim's `IF` block; cmd expands
 * `%VAR%` inside double quotes. A non-ASCII character is read by its bytes in
 * the file's code page: a BOM-less `.ps1` is read as cp1252 (a byte of `Д` is
 * a curly quote there), and cmd at 65001 misreads a UTF-8 `.cmd` file with LF
 * line endings. A name with any of those characters gets no command,
 * and the name it shows instead must be inert wherever it is pasted. The
 * PowerShell and cmd runs need Windows.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI_BIN = path.resolve(__dirname, '../../../dist/bin.js');
const TIMEOUT = { timeout: 180000 };
const hasPowerShell = process.platform === 'win32'
  && spawnSync('powershell', ['-NoProfile', '-Command', 'exit 0'], { encoding: 'utf-8' }).status === 0;
const ch = (code: number): string => String.fromCharCode(code);
/** PowerShell 5.1 reads a script without a byte-order mark in the ANSI code page. */
const BOM = ch(0xfeff);

/** Names that no command may hold: some shell, shim or vitest would misread them. */
const UNSAFE = [
  `src/x${ch(0x201d)};echo PWNED;#.test.ts`,
  `src/a${ch(0x201c)};echo PWNED;${ch(0x201c)}.test.ts`,
  `src/a$${ch(0x2018)};echo PWNED;${ch(0x2019)}.test.ts`,
  'src/x&echo PWNED&.test.ts',
  'src/x$(echo PWNED).test.ts',
  'src/x`$(echo PWNED).test.ts',
  'src/%USERNAME%.test.ts',
  'src/a!b.test.ts',
  'src/(group)/x.test.ts',
  `src/a${ch(0x202e)}b.test.ts`,
  `src/x${ch(0x200b)}y.test.ts`,
  '-x.test.ts',
  // Non-ASCII: misread by a BOM-less .ps1 or by cmd running a UTF-8 .cmd file at 65001.
  `src/ echo PWNED x ${ch(0x65e5).repeat(13)}.test.ts`,
  `src/${ch(0x414)}.test.ts`,
  `src/${ch(0x414)} -x ${ch(0x414)}.test.ts`,
  `src/Jos${ch(0xe9)}.test.ts`,
  `src/my caf${ch(0xe9)}.test.ts`,
  `src/${ch(0x65e5)}${ch(0x672c)}.test.ts`,
];
/** Names bash, PowerShell and cmd read alike once quoted. */
const SAFE = [
  'src/app.test.ts',
  'src/my app.test.ts',
  'src/a,b @c.test.ts',
  'src/-x.y.test.ts',
  'src/x[id].test.ts',
  'src/[...slug]/page.test.ts',
  'src/x{a,b}.test.ts',
];

let bin = '';
/** The console code page before the tests, put back after each run that changes it. */
let codePage = 437;
let env: NodeJS.ProcessEnv = {};
const tempDirs: string[] = [];

beforeAll(() => {
  // The layout corepack and npm give pnpm: shims in bin/, the script they start one level up.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-shells-bin-'));
  tempDirs.push(root);
  bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, 'echoargs.js'), "process.argv.slice(2).forEach(a => console.log('<' + a + '>'));\n");
  fs.writeFileSync(path.join(bin, 'pnpm'), '#!/bin/sh\nnode "$(dirname "$0")/../echoargs.js" "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'pnpm.cmd'), [
    '@SETLOCAL',
    '@IF EXIST "%~dp0\\node.exe" (',
    '  "%~dp0\\node.exe"  "%~dp0\\..\\echoargs.js" %*',
    ') ELSE (',
    '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
    '  node  "%~dp0\\..\\echoargs.js" %*',
    ')',
    '',
  ].join('\r\n'));
  fs.writeFileSync(path.join(bin, 'pnpm.ps1'), '& node "$PSScriptRoot/../echoargs.js" $args\r\nexit $LASTEXITCODE\r\n');
  env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
  if (hasPowerShell) codePage = Number(/(\d+)/.exec(spawnSync('cmd.exe', ['/d', '/c', 'chcp'], { encoding: 'utf-8' }).stdout)?.[1] ?? 437);
});

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A failing repo (app_loc 6/5) whose only test is `name`, with pnpm and
 * vitest so a command is printed. With `aiSub`, its `.ai/` is in that
 * subdirectory and `src/app.ts` (3 lines) at the root, so Measure from the
 * root passes.
 */
function fixture(name: string, aiSub = ''): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-shells-')));
  tempDirs.push(dir);
  let rel = path.posix.relative(path.posix.dirname(name), 'src/app');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  const ai = aiSub ? `${aiSub}/.ai` : '.ai';
  const files: Record<string, string> = {
    [`${ai}/manifest.adf`]: 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n\n📊 METRICS:\n  APP_LOC: src/app.ts\n',
    [`${ai}/core.adf`]: `ADF: 0.1\n\n📊 METRICS:\n  app_loc: ${aiSub ? 6 : 4} / 5 [lines]\n`,
    'src/app.ts': 'export const a = 1;\n' + '// line\n'.repeat(aiSub ? 2 : 5),
    'pnpm-lock.yaml': '',
    'package.json': '{"devDependencies":{"vitest":"^4"}}',
    [name]: `import { a } from '${rel}';\na;\n`,
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

function cli(cwd: string, ...args: string[]): string {
  return spawnSync('node', [CLI_BIN, ...args], { cwd, encoding: 'utf-8' }).stdout;
}

/** The text and JSON the gate and the preflight answer give for `dir`. */
function answers(dir: string) {
  const gate = JSON.parse(cli(dir, 'adf', 'evidence', '--auto-measure', '--ci', '--format', 'json')) as {
    gateRepair: { items: Array<{ firstTest: { command: string | null } | null }> };
  };
  const pre = JSON.parse(cli(dir, 'adf', 'context', '--files', 'src/app.ts', '--format', 'json')) as {
    tests: Array<{ command: string | null }>;
    nextActions: string[];
  };
  const lines = [
    ...cli(dir, 'adf', 'evidence', '--auto-measure', '--ci').split('\n'),
    ...cli(dir, 'adf', 'context', '--files', 'src/app.ts').split('\n'),
    ...pre.nextActions,
  ];
  return { gate, pre, lines };
}

/** Every first-test command the gate and the preflight answer print, text and JSON. */
function printedCommands(dir: string): string[] {
  const { gate, pre, lines } = answers(dir);
  const fromText = lines.flatMap(line => /(pnpm exec vitest run .*?)(?: \(| first|$)/.exec(line)?.[1] ?? []);
  const fromJson = [gate.gateRepair.items[0].firstTest?.command, ...pre.tests.map(t => t.command)];
  return [...new Set([...fromJson, ...fromText].filter((c): c is string => typeof c === 'string'))];
}

/** Every name shown instead of a command, as printed. */
function displayedNames(dir: string): string[] {
  const shown = answers(dir).lines.flatMap(line => [...line.matchAll(/test is ("(?:[^"\\]|\\.)*")/g)].map(m => m[1]));
  return [...new Set(shown)];
}

type Run = { out: string; status: number | null };
const res = (r: ReturnType<typeof spawnSync>): Run => ({ out: `${r.stdout}${r.stderr}`.replace(/\r/g, ''), status: r.status });

function sh(command: string, cwd: string): Run {
  return res(spawnSync('sh', ['-c', command], { cwd, encoding: 'utf-8', env }));
}

/** In a `.ps1` file; without a byte-order mark, PowerShell 5.1 reads it in the ANSI code page. */
function ps(command: string, cwd: string, bom = true): Run {
  const script = path.join(cwd, 'run-printed.ps1');
  fs.writeFileSync(script, `${bom ? BOM : ''}${command}\r\nexit $LASTEXITCODE\r\n`, 'utf-8');
  return res(spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd, encoding: 'utf-8', env }));
}

function cmd(command: string, cwd: string, page?: number): Run {
  const line = page ? `chcp ${page} >nul & ${command}` : command;
  const run = res(spawnSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { cwd, encoding: 'utf-8', env, windowsVerbatimArguments: true }));
  if (page) spawnSync('cmd.exe', ['/d', '/c', `chcp ${codePage} >nul`]);
  return run;
}

/** Saved in a UTF-8 `.cmd` file with LF line endings, run at code page `page`. */
function cmdFile(command: string, cwd: string, page: number): Run {
  const file = path.join(cwd, 'run-printed.cmd');
  fs.writeFileSync(file, `@echo off\n${command}\n`, 'utf-8');
  return cmd(`call "${file}"`, cwd, page);
}

/** What each shell runs for `command`, as the stand-in prints it. */
function runEverywhere(command: string, cwd: string): Record<string, Run> {
  const runs: Record<string, Run> = { bash: sh(command, cwd) };
  if (!hasPowerShell) return runs;
  runs['powershell (.ps1 shim)'] = ps(command, cwd);
  runs['powershell (.cmd shim)'] = ps(command.replace(/^pnpm /, 'pnpm.cmd '), cwd);
  runs['powershell (.ps1 file without a BOM)'] = ps(command, cwd, false);
  runs['cmd (code page 437)'] = cmd(command, cwd, 437);
  runs['cmd (code page 65001)'] = cmd(command, cwd, 65001);
  runs['cmd (.cmd file, LF, code page 437)'] = cmdFile(command, cwd, 437);
  runs['cmd (.cmd file, LF, code page 65001)'] = cmdFile(command, cwd, 65001);
  return runs;
}

/** A line that is only PWNED, or only the user name, is something that ran. */
function ranSomething(out: string): boolean {
  const user = os.userInfo().username.toLowerCase();
  return out.split('\n').some(l => l.trim() === 'PWNED' || l.trim().toLowerCase() === user);
}

const want = (name: string) => `<exec>\n<vitest>\n<run>\n<${name}>\n`;

describe('Run first commands in bash, PowerShell and cmd', () => {
  it.skipIf(process.platform !== 'win32')('has PowerShell on Windows, so the PowerShell and cmd runs are not skipped', () => {
    expect(hasPowerShell).toBe(true);
  });

  it.each(UNSAFE)('gives no command for %s, and whatever it prints runs only the test', TIMEOUT, (name) => {
    const dir = fixture(name);
    const printed = printedCommands(dir);
    for (const command of printed) {
      for (const [shell, run] of Object.entries(runEverywhere(command, dir))) {
        expect(run.out, `${shell}: ${command}`).toBe(want(name));
      }
    }
    expect(printed).toEqual([]);
  });

  it.each([...UNSAFE, ...SAFE])('prints only ASCII commands for %s, whatever the code page', TIMEOUT, (name) => {
    for (const command of printedCommands(fixture(name))) expect(command).toMatch(/^[ -~]+$/);
  });

  it.each(UNSAFE)('shows %s as plain ASCII JSON that runs nothing when pasted into bash, PowerShell or cmd', TIMEOUT, (name) => {
    const dir = fixture(name);
    const shown = displayedNames(dir);
    // Gate text, preflight text and nextActions all show the same name.
    expect(shown).toHaveLength(1);
    const [display] = shown;
    expect(display).toMatch(/^"[ -~]*"$/);
    expect(display).not.toMatch(/[$`%!'&;()<>|^]/);
    expect(JSON.parse(display)).toBe(name);
    // Pasted after a test command, it arrives as typed: nothing in it was read as syntax.
    for (const [shell, run] of Object.entries(runEverywhere(`pnpm exec vitest run ${display}`, dir))) {
      expect(run.out, shell).toBe(want(display.slice(1, -1)));
    }
    // Pasted alone, nothing runs.
    const alone = [sh(display, dir), ...(hasPowerShell ? [ps(display, dir), cmd(display, dir)] : [])];
    for (const run of alone) expect(ranSomething(run.out), run.out).toBe(false);
  });

  it.each(SAFE)('prints a command for %s that bash, PowerShell and cmd run with exactly that file', TIMEOUT, (name) => {
    const dir = fixture(name);
    const printed = printedCommands(dir);
    expect(printed.length).toBeGreaterThan(0);
    for (const command of printed) {
      const runs = runEverywhere(command, dir);
      expect(Object.keys(runs)).toHaveLength(hasPowerShell ? 8 : 1);
      for (const [shell, run] of Object.entries(runs)) {
        expect(run.out, `${shell}: ${command}`).toBe(want(name));
      }
    }
  });

  it.each([
    ['auth module', '"auth module"'],
    ['-fix.auth', '"-fix.auth"'],
  ])('a Rerun with --task %s is quoted for every shell and fails again as printed in each', TIMEOUT, (task, quoted) => {
    const dir = fixture('src/app.test.ts');
    const out = cli(dir, 'adf', 'evidence', '--auto-measure', '--ci', '--task', task);
    const rerun = /^ {2}Rerun: {7}(.+)$/m.exec(out)?.[1] ?? '';
    expect(rerun.endsWith(` adf evidence --auto-measure --ci --task ${quoted}`)).toBe(true);
    expect(out).not.toContain('POSIX');
    for (const [shell, run] of Object.entries(runEverywhere(rerun, dir))) {
      // 1 is the gate failing again; 2 would be a misread argument.
      expect(run.status, `${shell}: ${run.out.slice(-300)}`).toBe(1);
      expect(run.out, shell).toContain('Verdict: FAIL');
    }
  });

  it('a Measure for an --ai-dir that starts with - is quoted for every shell and passes as printed in each', TIMEOUT, () => {
    const root = fixture('src/app.test.ts', '-pkg.v2');
    const sub = path.join(root, '-pkg.v2');
    const out = cli(sub, 'adf', 'evidence', '--auto-measure', '--ci');
    const measure = /^ {2}Measure: {5}(.+)$/m.exec(out)?.[1] ?? '';
    expect(measure.endsWith(' adf evidence --auto-measure --ci --ai-dir "-pkg.v2/.ai"')).toBe(true);
    expect(out).toContain('  Run from:    ./-pkg.v2\n');
    expect(out).not.toContain('POSIX');
    for (const [shell, run] of Object.entries(runEverywhere(measure, root))) {
      expect(run.status, `${shell}: ${run.out.slice(-300)}`).toBe(0);
      expect(run.out, shell).toContain('Verdict: PASS');
    }
  });

  it('a Rerun that only a POSIX shell reads correctly says so, and runs there', TIMEOUT, () => {
    const dir = fixture('src/app.test.ts');
    const task = `x${ch(0x201d)};echo PWNED;#`;
    const out = cli(dir, 'adf', 'evidence', '--auto-measure', '--ci', '--task', task);
    const rerun = /^ {2}Rerun: {7}(.+)$/m.exec(out)?.[1] ?? '';
    expect(rerun.endsWith(` --task '${task}'`)).toBe(true);
    expect(out).toContain('  Note:        The command is quoted for a POSIX shell (sh, bash, Git Bash). Run it there: PowerShell and cmd read its quoting differently and can run part of an argument as a command.\n');
    const bash = runEverywhere(rerun, dir).bash;
    expect(bash.status).toBe(1);
    expect(ranSomething(bash.out)).toBe(false);
  });
});
