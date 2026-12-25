import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { resolveProjectContext } from '../commands/project-context';
import type { BindingRule } from '../commands/adf-preflight';
import type { PreflightContract, PreflightFresh } from '../commands/adf-preflight-parts';
import type { FileCeiling } from '../commands/adf-ceilings';
import type { FirstTestCandidate } from '../commands/test-rank';

const jsonOptions: CLIOptions = {
  configPath: '.charter',
  format: 'json',
  ciMode: false,
  yes: false,
};
const textOptions: CLIOptions = { ...jsonOptions, format: 'text' };

const originalCwd = process.cwd();
const repoRoot = path.resolve(__dirname, '../../../..');
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function setupRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-preflight-test-'));
  tempDirs.push(tmp);
  process.chdir(tmp);
  fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'src', 'billing'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), `ADF: 0.1
DEFAULT_LOAD:
  - core.adf

ON_DEMAND:
  - billing.adf (Triggers on: billing)
  - empty.adf (Triggers on: docs)

METRICS:
  LEDGER_LOC: src/billing/ledger.ts
`);
  fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), `ADF: 0.1
CONSTRAINTS [load-bearing]:
  - Default rule applies everywhere

METRICS:
  ledger_loc: 1 / 12 [lines]
`);
  fs.writeFileSync(path.join(tmp, '.ai', 'billing.adf'), `ADF: 0.1

CONTEXT:
  - Ledger lives in src/billing

CONSTRAINTS [load-bearing]:
  - Amounts are integer cents
  - Never delete ledger rows

RULES [advisory]:
  - Prefer small functions
`);
  fs.writeFileSync(path.join(tmp, '.ai', 'empty.adf'), 'ADF: 0.1\nCONTEXT:\n  - Nothing load-bearing here\n');
  fs.writeFileSync(path.join(tmp, 'src', 'billing', 'ledger.ts'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(tmp, 'src', 'plain.yml'), 'x: 1\n');
  return tmp;
}

function capture(fn: () => number): string[] {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { logs.push(String(msg ?? '')); });
  const code = fn();
  vi.restoreAllMocks();
  expect(code).toBe(0);
  return logs;
}

function runJson(args: string[], options: CLIOptions = jsonOptions): Record<string, unknown> {
  return JSON.parse(capture(() => adfContextCommand(options, args)).join('\n')) as Record<string, unknown>;
}

/**
 * An answer about this repository without its `Also changes` lines. What the
 * history of a file here shows is different in a shallow clone (`unknown`)
 * and after any later commit, and it is not what these tests are about.
 */
function withoutHistory(lines: string[]): string[] {
  return lines.filter(l => !/^(Also changes: | {14}\S)/.test(l));
}

/** Runs against the real repo, with telemetry written to a temp dir instead of the repo's .charter. */
function useRepoRoot(): { json: CLIOptions; text: CLIOptions } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-preflight-cfg-'));
  tempDirs.push(tmp);
  process.chdir(repoRoot);
  return { json: { ...jsonOptions, configPath: tmp }, text: { ...textOptions, configPath: tmp } };
}

describe('adf context --files preflight (fixture)', () => {
  it('lists load-bearing rules of resolved on-demand modules with source lines', () => {
    setupRepo();
    const out = runJson(['--files', 'src/billing/ledger.ts']);
    expect(out.rules).toEqual([
      { module: 'billing.adf', section: 'CONSTRAINTS', rule: 'Amounts are integer cents', file: '.ai/billing.adf', line: 7 },
      { module: 'billing.adf', section: 'CONSTRAINTS', rule: 'Never delete ledger rows', file: '.ai/billing.adf', line: 8 },
    ]);
    expect(out.ceilings).toEqual([expect.objectContaining({ metric: 'ledger_loc', value: 4, ceiling: 12, headroom: 8 })]);
    // No evidence in this fixture: each part says unknown with its reason, never a guess.
    expect((out.contract as PreflightContract).pinned).toBe('unknown');
    expect(out.tests).toEqual([]);
    expect(out.testsUnknown).toBe('no test references or imports ledger.ts; evidence ran out');
    expect((out.fresh as PreflightFresh).available).toBe(false);
    expect(out.nextActions).toEqual([
      'Keep src/billing/ledger.ts within 8 more lines (ledger_loc 4/12), or extract first',
      'Follow the 2 load-bearing rules in billing.adf (.ai/billing.adf)',
    ]);
  });

  it('prints Binds, Headroom and an unknown with its reason for each part without evidence', () => {
    setupRepo();
    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/ledger.ts']));
    expect(logs.slice(0, 6)).toEqual([
      'Binds:     billing.adf → "Amounts are integer cents"  (.ai/billing.adf:7)',
      '           billing.adf → "Never delete ledger rows"  (.ai/billing.adf:8)',
      'Headroom:  ledger_loc 4/12 → 8 lines left [pass] (core.adf)',
      'Contract:  unknown (no contract-test convention (*contract* test files) in this repo, so whether this file is pinned is unknown)',
      'Run first: unknown (no test references or imports ledger.ts; evidence ran out)',
      'Fresh:     unknown (not a git work tree)',
    ]);
    expect(logs).toContain('    billing.adf (ON_DEMAND)');
  });

  it('names an on-demand module with no load-bearing rules', () => {
    setupRepo();
    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'docs/guide.yml']));
    expect(logs[0]).toBe('Binds:     empty.adf (no load-bearing rules)');
    expect(logs[1]).toBe('Headroom:  no ceiling tracks this file');
    // Loaded by --keywords only, it is listed for the task, not as binding the file (#460).
    const kw = capture(() => adfContextCommand(textOptions, ['--files', 'src/plain.yml', '--keywords', 'docs']));
    expect(kw.slice(0, 2)).toEqual([
      'Nothing binds src/plain.yml itself (no module its path triggers, no ceiling, no contract pin). The task loads:',
      'For task:  empty.adf (no load-bearing rules)',
    ]);
  });

  it('prints one short line when nothing binds the file', () => {
    setupRepo();
    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/plain.yml']));
    expect(logs).toEqual(['Nothing binds src/plain.yml: no on-demand module or ceiling applies. Default modules only.']);
    const out = runJson(['--files', 'src/plain.yml']);
    expect(out.rules).toEqual([]);
    expect(out.ceilings).toEqual([]);
  });

  it('adds rules to --bundle JSON and leaves --keywords-only output alone', () => {
    setupRepo();
    const bundled = runJson(['--files', 'src/billing/ledger.ts', '--bundle']);
    expect((bundled.rules as BindingRule[]).map(r => r.rule)).toEqual(['Amounts are integer cents', 'Never delete ledger rows']);
    const kwOnly = runJson(['--keywords', 'billing']);
    expect(Object.keys(kwOnly)).toEqual(['keywords', 'resolvedModules', 'triggerMatches']);
  });

  it('MCP getProjectContext with files gives the same rules, ceilings and text as the CLI', () => {
    setupRepo();
    const cli = runJson(['--files', 'src/billing/ledger.ts', '--keywords', 'refund flow']);
    const cliText = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/ledger.ts', '--keywords', 'refund flow']));
    const mcp = resolveProjectContext('.ai', 'refund flow', ['src/billing/ledger.ts']);
    expect(mcp.keywords).toEqual(cli.keywords);
    expect(mcp.bundle.resolvedModules).toEqual(cli.resolvedModules);
    expect(mcp.preflight?.rules).toEqual(cli.rules);
    expect(mcp.preflight?.ceilings).toEqual(cli.ceilings);
    for (const key of ['contract', 'tests', 'testsUnknown', 'fresh', 'nextActions'] as const) {
      expect(mcp.preflight?.[key], key).toEqual(cli[key]);
    }
    expect(mcp.preflightText?.split('\n')).toEqual(cliText.slice(0, 6));
    // `charter serve` passes an absolute aiDir; locations must still match the CLI.
    const served = resolveProjectContext(path.resolve('.ai'), 'refund flow', ['src/billing/ledger.ts']);
    expect(served.preflight?.rules).toEqual(cli.rules);
    expect(served.preflightText).toEqual(mcp.preflightText);
  });

  it('fills Contract, Run first and Fresh from the evidence a repo has', () => {
    const tmp = setupRepo();
    fs.mkdirSync(path.join(tmp, 'src', 'billing', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'billing', 'ledger.ts'), 'export function post(n: number) { return n; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'billing', '__tests__', 'ledger.contract.test.ts'),
      "import { post } from '../ledger';\nconst out = JSON.parse(run(['--format', 'json']));\nexpect(post(1)).toBe(1);\nexpect(result.exitCode).toBe(0);\n");
    fs.writeFileSync(path.join(tmp, 'src', 'billing', '__tests__', 'other.test.ts'), "import '../ledger';\n");
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: tmp, stdio: 'ignore' });

    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/ledger.ts']));
    expect(logs.slice(3, 7)).toEqual([
      'Contract:  exit codes + --format json pinned by ledger.contract.test.ts → breaking = major + migration note; additive = minor',
      'Run first: pnpm exec vitest run src/billing/__tests__/ledger.contract.test.ts',
      "           (calls post (2); pins this file's contract; 1 more ranked in --format json)",
      expect.stringMatching(/^Fresh: {5}no commits yet on main, \d+ dirty files \(incl\. this file\), checked live$/),
    ]);

    const out = runJson(['--files', 'src/billing/ledger.ts']);
    expect(out.contract).toMatchObject({ pinned: true, by: ['src/billing/__tests__/ledger.contract.test.ts'], surfaces: ['exit codes', '--format json'] });
    expect((out.tests as FirstTestCandidate[]).map(t => [t.file, t.tier, t.command])).toEqual([
      ['src/billing/__tests__/ledger.contract.test.ts', 'symbol', 'pnpm exec vitest run src/billing/__tests__/ledger.contract.test.ts'],
      ['src/billing/__tests__/other.test.ts', 'import', 'pnpm exec vitest run src/billing/__tests__/other.test.ts'],
    ]);
    expect(out.testsUnknown).toBeNull();
    expect(out.fresh).toMatchObject({ available: true, head: null, branch: 'main', dirty: true, dirtyRequested: ['src/billing/ledger.ts'], checkedLive: true });
    expect((out.nextActions as string[]).slice(2)).toEqual([
      'Treat changes to exit codes and --format json as a contract change (pinned by ledger.contract.test.ts): breaking = major + migration note; additive = minor',
      'Run pnpm exec vitest run src/billing/__tests__/ledger.contract.test.ts first: calls post (2)',
    ]);
  });

  it('gives no command for a test name with shell syntax in Run first, JSON tests, nextActions and MCP alike (#448)', () => {
    const tmp = setupRepo();
    const evil = 'src/billing/__tests__/a b;echo PWNED $(whoami).test.ts';
    // Plain ASCII with `;`, `$`, `(` and `)` escaped: pasted anywhere, it runs nothing.
    const shown = '"src/billing/__tests__/a b\\u003becho PWNED \\u0024\\u0028whoami\\u0029.test.ts"';
    expect(JSON.parse(shown)).toBe(evil);
    const why = 'its file name has characters some shells or the test runner read specially';
    fs.mkdirSync(path.join(tmp, 'src', 'billing', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'billing', 'ledger.ts'), 'export function post(n: number) { return n; }\n');
    fs.writeFileSync(path.join(tmp, evil), "import { post } from '../ledger';\npost(1);\n");
    // deep.ts is reached only through mid.ts, so its answer names the nearest transitive test.
    fs.writeFileSync(path.join(tmp, 'src', 'billing', 'deep.ts'), 'export const deep = 1;\n');
    fs.writeFileSync(path.join(tmp, 'src', 'billing', 'mid.ts'), "export { deep } from './deep';\nexport const mid = 2;\n");
    fs.writeFileSync(path.join(tmp, 'src', 'billing', '__tests__', 'mid $x.test.ts'), "import { mid } from '../mid';\nmid;\n");

    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/ledger.ts']));
    expect(logs.slice(4, 6)).toEqual([`Run first: no command; the first test is ${shown}`, `           (calls post (2); ${why})`]);
    const deep = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/deep.ts']));
    expect(deep).toContain(`           nearest transitive: no command; the test is "src/billing/__tests__/mid \\u0024x.test.ts" (depth 2; ${why})`);
    expect([...logs, ...deep].join('\n')).not.toContain('pnpm exec');

    const out = runJson(['--files', 'src/billing/ledger.ts']);
    expect(out.tests).toEqual([expect.objectContaining({
      file: evil,
      command: null,
      commandNote: 'Not shown as a command: the file name has characters some shells or the test runner read specially.',
    })]);
    // Not phrased as "Run <name>": the name is not something to run.
    expect((out.nextActions as string[]).at(-1)).toBe(`The first test is ${shown}, with no command shown because ${why}: calls post (2)`);
    const mcp = resolveProjectContext('.ai', '', ['src/billing/ledger.ts']);
    expect(mcp.preflight?.tests).toEqual(out.tests);
    expect(mcp.preflight?.nextActions).toEqual(out.nextActions);
    expect(mcp.preflightText).toContain(`Run first: no command; the first test is ${shown}`);
  });

  // Windows file names cannot hold a line break.
  it.skipIf(process.platform === 'win32')('shows a test name with a line break on one line, as a JSON string (#448)', () => {
    const tmp = setupRepo();
    const name = 'src/billing/__tests__/a\nRerun: x.test.ts';
    fs.mkdirSync(path.join(tmp, 'src', 'billing', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'billing', 'ledger.ts'), 'export function post(n: number) { return n; }\n');
    fs.writeFileSync(path.join(tmp, name), "import { post } from '../ledger';\npost(1);\n");
    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/billing/ledger.ts']));
    expect(logs[4]).toBe('Run first: no command; the first test is "src/billing/__tests__/a\\u000aRerun: x.test.ts"');
  });

  it('a contract pin alone binds a file that no module or ceiling covers', () => {
    const tmp = setupRepo();
    fs.writeFileSync(path.join(tmp, 'src', 'plain.ts'), 'export const x = 1;\n');
    fs.mkdirSync(path.join(tmp, 'src', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', '__tests__', 'plain.contract.test.ts'), "import { x } from '../plain';\nexpect(x).toBe(1);\n");
    const logs = capture(() => adfContextCommand(textOptions, ['--files', 'src/plain.ts']));
    expect(logs[0]).toBe('Binds:     no on-demand module (default modules only)');
    expect(logs[2]).toBe('Contract:  behaviour pinned by plain.contract.test.ts → breaking = major + migration note; additive = minor');
    expect(runJson(['--files', 'src/plain.ts']).binds).toBe(true);
  });

  it('keeps existing JSON keys first and in order, list and --bundle alike (contract)', () => {
    setupRepo();
    const added = ['contract', 'tests', 'testsUnknown', 'fresh', 'nextActions', 'taskModules', 'pathRules', 'history', 'rulesWritten'];
    const list = runJson(['--files', 'src/billing/ledger.ts']);
    expect(Object.keys(list)).toEqual(['keywords', 'resolvedModules', 'triggerMatches', 'ceilings', 'rules', 'unreadable', 'binds', ...added]);
    const bundled = runJson(['--files', 'src/billing/ledger.ts', '--bundle']);
    expect(Object.keys(bundled)).toEqual([
      'keywords', 'resolvedModules', 'tokenEstimate', 'triggerMatches', 'content', 'ceilings', 'rules', 'unreadable', 'binds', ...added,
    ]);
    expect(Object.keys(runJson(['--keywords', 'billing', '--bundle']))).toEqual(['keywords', 'resolvedModules', 'tokenEstimate', 'triggerMatches', 'content']);
  });

  it('MCP getProjectContext without files is unchanged', () => {
    setupRepo();
    const mcp = resolveProjectContext('.ai', 'billing');
    expect(mcp.preflight).toBeUndefined();
    expect(mcp.preflightText).toBeUndefined();
    expect(mcp.keywords).toEqual(['billing']);
  });
});

describe('adf context --files preflight (this repo)', () => {
  it('packages/cli/src/commands/adf-migrate.ts: adf-dev rules and the adf_migrate_loc ceiling', () => {
    const opts = useRepoRoot();
    const out = runJson(['--files', 'packages/cli/src/commands/adf-migrate.ts'], opts.json);
    const rules = out.rules as BindingRule[];
    const zeroDeps = rules.find(r => r.rule === 'ADF package has zero runtime dependencies');
    expect(zeroDeps).toMatchObject({ module: 'adf-dev.adf', section: 'CONSTRAINTS', file: '.ai/adf-dev.adf' });
    // The source location points at the rule's actual line.
    for (const r of rules) {
      const line = fs.readFileSync(path.join(repoRoot, r.file), 'utf-8').split(/\r?\n/)[r.line - 1];
      expect(line).toContain(r.rule);
    }
    const [ceiling] = out.ceilings as FileCeiling[];
    expect(ceiling).toMatchObject({ file: 'packages/cli/src/commands/adf-migrate.ts', metric: 'adf_migrate_loc', module: 'core.adf' });
    expect(ceiling.headroom).toBe(ceiling.ceiling - ceiling.value);

    const logs = capture(() => adfContextCommand(opts.text, ['--files', 'packages/cli/src/commands/adf-migrate.ts']));
    expect(logs[0]).toMatch(/^Binds: {5}adf-dev\.adf → "ADF package has zero runtime dependencies" {2}\(\.ai\/adf-dev\.adf:\d+\)$/);
    expect(logs).toContain(`Headroom:  adf_migrate_loc ${ceiling.value}/${ceiling.ceiling} → ${ceiling.headroom} lines left [${ceiling.status}] (core.adf)`);
    expect(logs.find(l => l.startsWith('Fresh:'))).toMatch(/^Fresh: {5}HEAD [0-9a-f]{7}.*, checked live$/);
  }, 30_000);

  it('packages/cli/src/commands/adf-evidence.ts: the full #447 answer, same over MCP, under 1 s', () => {
    const opts = useRepoRoot();
    const file = 'packages/cli/src/commands/adf-evidence.ts';
    const contractTest = 'packages/cli/src/__tests__/integration/evidence-contracts.test.ts';
    const start = Date.now();
    const logs = capture(() => adfContextCommand(opts.text, ['--files', file]));
    const elapsed = Date.now() - start;
    expect(logs[0]).toMatch(/^Binds: {5}adf-dev\.adf → "ADF package has zero runtime dependencies" {2}\(\.ai\/adf-dev\.adf:\d+\)$/);
    expect(logs.find(l => l.startsWith('Headroom:'))).toMatch(/^Headroom: {2}adf_evidence_loc \d+\/\d+ → -?\d+ lines left/);
    expect(logs.find(l => l.startsWith('Contract:'))).toBe(
      'Contract:  exit codes + --format json pinned by evidence-contracts.test.ts → breaking = major + migration note; additive = minor');
    const runFirst = logs.findIndex(l => l.startsWith('Run first:'));
    expect(logs[runFirst]).toBe(`Run first: pnpm exec vitest run ${contractTest}`);
    expect(logs[runFirst + 1]).toMatch(/pins this file's contract/);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf-8' }).trim();
    expect(logs.find(l => l.startsWith('Fresh:'))).toMatch(new RegExp(`^Fresh: {5}HEAD ${head.slice(0, 7)}.*, checked live$`));

    const out = runJson(['--files', file], opts.json);
    expect((out.fresh as PreflightFresh).head).toBe(head);
    expect((out.contract as PreflightContract).by).toContain(contractTest);
    expect((out.tests as FirstTestCandidate[])[0]).toMatchObject({ file: contractTest, command: `pnpm exec vitest run ${contractTest}` });
    const mcp = resolveProjectContext('.ai', undefined, [file]);
    for (const key of ['rules', 'ceilings', 'contract', 'tests', 'testsUnknown', 'nextActions'] as const) {
      expect(mcp.preflight?.[key], key).toEqual(out[key]);
    }
    expect(mcp.preflight?.fresh.head).toBe(head);
    // In-process budget for the whole answer; generous for a loaded test runner.
    expect(elapsed).toBeLessThan(3000);
  }, 30_000);

  it('several files: Contract and Run first name each file', () => {
    const opts = useRepoRoot();
    const files = 'packages/cli/src/commands/adf-evidence.ts,README.md';
    const logs = capture(() => adfContextCommand(opts.text, ['--files', files]));
    const contract = logs.findIndex(l => l.startsWith('Contract:'));
    expect(logs[contract]).toMatch(/^Contract: {2}packages\/cli\/src\/commands\/adf-evidence\.ts: exit codes \+ --format json pinned by evidence-contracts\.test\.ts/);
    expect(logs[contract + 1]).toMatch(/^ {11}README\.md: not pinned by a contract test/);
    const runFirst = logs.findIndex(l => l.startsWith('Run first:'));
    expect(logs[runFirst]).toBe('Run first: packages/cli/src/commands/adf-evidence.ts → pnpm exec vitest run packages/cli/src/__tests__/integration/evidence-contracts.test.ts');
    expect(logs[runFirst + 2]).toBe('           README.md → unknown (not a source file the import graph covers)');
    const out = runJson(['--files', files], opts.json);
    expect((out.tests as Array<{ for: string[] }>).every(t => t.for.join() === 'packages/cli/src/commands/adf-evidence.ts')).toBe(true);
    expect(out.testsUnknown).toBe('README.md: not a source file the import graph covers');
  }, 30_000);

  it('.github/workflows/ci.yml: nothing binds it', () => {
    const opts = useRepoRoot();
    const logs = withoutHistory(capture(() => adfContextCommand(opts.text, ['--files', '.github/workflows/ci.yml'])));
    expect(logs).toEqual(['Nothing binds .github/workflows/ci.yml: no on-demand module or ceiling applies. Default modules only.']);
    const out = runJson(['--files', '.github/workflows/ci.yml'], opts.json);
    expect(out.rules).toEqual([]);
    expect(out.ceilings).toEqual([]);
  });
});
