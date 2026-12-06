/**
 * Integration tests: every command the evidence gate and the preflight answer
 * print for a test file must run that test, and nothing else, in bash,
 * PowerShell (through a `.ps1` and a `.cmd` shim) and cmd (#448, review of
 * PR #470). A stand-in `pnpm` prints the arguments it receives.
 *
 * PowerShell reads curly quotes as quotes, a `.cmd` shim started from
 * PowerShell drops the double quotes around a word with no space, and cmd
 * expands `%VAR%` inside double quotes, so a name with those characters must
 * get no command at all. The PowerShell and cmd runs need Windows.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI_BIN = path.resolve(__dirname, '../../../dist/bin.js');
const TIMEOUT = { timeout: 120000 };
const hasPowerShell = process.platform === 'win32'
  && spawnSync('powershell', ['-NoProfile', '-Command', 'exit 0'], { encoding: 'utf-8' }).status === 0;
const ch = (code: number): string => String.fromCharCode(code);
/** PowerShell 5.1 reads a script without a byte-order mark in the ANSI code page. */
const BOM = ch(0xfeff);

/** Names that no command may hold: PowerShell, a .cmd shim, cmd or vitest would misread them. */
const UNSAFE = [
  `src/x${ch(0x201d)};echo PWNED;#.test.ts`,
  `src/a${ch(0x201c)};echo PWNED;${ch(0x201c)}.test.ts`,
  `src/a$${ch(0x2018)};echo PWNED;${ch(0x2019)}.test.ts`,
  'src/x&whoami&.test.ts',
  'src/%USERNAME%.test.ts',
  '-x.test.ts',
];
/** Names bash, PowerShell and cmd read alike once quoted. */
const SAFE = ['src/app.test.ts', 'src/my app.test.ts', 'src/a,b @c.test.ts'];

let bin = '';
let env: NodeJS.ProcessEnv = {};
const tempDirs: string[] = [];

beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-shells-bin-'));
  tempDirs.push(bin);
  fs.writeFileSync(path.join(bin, 'echoargs.js'), "process.argv.slice(2).forEach(a => console.log('<' + a + '>'));\n");
  fs.writeFileSync(path.join(bin, 'pnpm'), '#!/bin/sh\nnode "$(dirname "$0")/echoargs.js" "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'pnpm.cmd'), '@echo off\r\nnode "%~dp0echoargs.js" %*\r\n');
  fs.writeFileSync(path.join(bin, 'pnpm.ps1'), '& node "$PSScriptRoot/echoargs.js" $args\r\nexit $LASTEXITCODE\r\n');
  env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
});

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A failing repo (app_loc 6/5) whose only test is `name`, with pnpm and vitest so a command is printed. */
function fixture(name: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-shells-')));
  tempDirs.push(dir);
  let rel = path.posix.relative(path.posix.dirname(name), 'src/app');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  const files: Record<string, string> = {
    '.ai/manifest.adf': 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n\n📊 METRICS:\n  APP_LOC: src/app.ts\n',
    '.ai/core.adf': 'ADF: 0.1\n\n📊 METRICS:\n  app_loc: 4 / 5 [lines]\n',
    'src/app.ts': 'export const a = 1;\n' + '// line\n'.repeat(5),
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

/** Every first-test command the gate and the preflight answer print, text and JSON. */
function printedCommands(dir: string): string[] {
  const gate = JSON.parse(cli(dir, 'adf', 'evidence', '--auto-measure', '--ci', '--format', 'json')) as {
    gateRepair: { items: Array<{ firstTest: { command: string | null } | null }> };
  };
  const pre = JSON.parse(cli(dir, 'adf', 'context', '--files', 'src/app.ts', '--format', 'json')) as {
    tests: Array<{ command: string | null }>;
    nextActions: string[];
  };
  const fromText = [
    ...cli(dir, 'adf', 'evidence', '--auto-measure', '--ci').split('\n'),
    ...cli(dir, 'adf', 'context', '--files', 'src/app.ts').split('\n'),
    ...pre.nextActions,
  ].flatMap(line => /(pnpm exec vitest run .*?)(?: \(| first|$)/.exec(line)?.[1] ?? []);
  const fromJson = [gate.gateRepair.items[0].firstTest?.command, ...pre.tests.map(t => t.command)];
  return [...new Set([...fromJson, ...fromText].filter((c): c is string => typeof c === 'string'))];
}

/** What each shell runs for `command`, as the stand-in prints it. */
function runEverywhere(command: string, cwd: string): Record<string, { out: string; status: number | null }> {
  const res = (r: ReturnType<typeof spawnSync>) => ({ out: `${r.stdout}${r.stderr}`.replace(/\r/g, ''), status: r.status });
  const runs: Record<string, { out: string; status: number | null }> = {
    bash: res(spawnSync('sh', ['-c', command], { cwd, encoding: 'utf-8', env })),
  };
  if (!hasPowerShell) return runs;
  const ps = (text: string) => {
    const script = path.join(cwd, 'run-printed.ps1');
    fs.writeFileSync(script, `${BOM}${text}\r\nexit $LASTEXITCODE\r\n`, 'utf-8');
    return res(spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd, encoding: 'utf-8', env }));
  };
  runs['powershell (.ps1 shim)'] = ps(command);
  runs['powershell (.cmd shim)'] = ps(command.replace(/^pnpm /, 'pnpm.cmd '));
  runs.cmd = res(spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd, encoding: 'utf-8', env, windowsVerbatimArguments: true }));
  return runs;
}

describe('Run first commands in bash, PowerShell and cmd', () => {
  it.skipIf(process.platform !== 'win32')('has PowerShell on Windows, so the PowerShell and cmd runs are not skipped', () => {
    expect(hasPowerShell).toBe(true);
  });

  it.each(UNSAFE)('gives no command for %s, and whatever it prints runs only the test', TIMEOUT, (name) => {
    const dir = fixture(name);
    const printed = printedCommands(dir);
    for (const command of printed) {
      for (const [shell, run] of Object.entries(runEverywhere(command, dir))) {
        expect(run.out, `${shell}: ${command}`).toBe(`<exec>\n<vitest>\n<run>\n<${name}>\n`);
      }
    }
    expect(printed).toEqual([]);
  });

  it.each(SAFE)('prints a command for %s that bash, PowerShell and cmd run with exactly that file', TIMEOUT, (name) => {
    const dir = fixture(name);
    const printed = printedCommands(dir);
    expect(printed.length).toBeGreaterThan(0);
    for (const command of printed) {
      const runs = runEverywhere(command, dir);
      expect(Object.keys(runs)).toHaveLength(hasPowerShell ? 4 : 1);
      for (const [shell, run] of Object.entries(runs)) {
        expect(run.out, `${shell}: ${command}`).toBe(`<exec>\n<vitest>\n<run>\n<${name}>\n`);
      }
    }
  });

  it.skipIf(!hasPowerShell)('a Rerun quoted for bash, PowerShell and cmd fails again as printed in each of them', TIMEOUT, () => {
    const dir = fixture('src/app.test.ts');
    const out = cli(dir, 'adf', 'evidence', '--auto-measure', '--ci', '--task', 'auth module');
    const rerun = /^ {2}Rerun: {7}(.+)$/m.exec(out)?.[1] ?? '';
    expect(rerun).toMatch(/ adf evidence --auto-measure --ci --task "auth module"$/);
    expect(out).not.toContain('POSIX');
    for (const [shell, run] of Object.entries(runEverywhere(rerun, dir))) {
      // 1 is the gate failing again; 2 would be a misread argument.
      expect(run.status, `${shell}: ${run.out.slice(-300)}`).toBe(1);
      expect(run.out, shell).toContain('Verdict: FAIL');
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
    expect(bash.out).not.toContain('PWNED\n');
  });
});
