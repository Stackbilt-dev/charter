/**
 * #497: `charter score --ci` failed below a hard-coded 60. The minimum now
 * comes from `--min <n>`, else `score.minimum` in .charter/config.json, else 60;
 * and the generated governance workflow runs `score --ci` and
 * `adf compile --check`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import { getGithubWorkflow } from '../commands/setup';
import { applyGovernanceWorkflow } from '../commands/github-workflow';

const originalCwd = process.cwd();
let tmp: string;
let out: string[];
let err: string[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-score-min-'));
  process.chdir(tmp);
  fs.writeFileSync('package.json', JSON.stringify({ name: 'plain', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync('README.md', '# Plain\n');
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { out.push(String(m ?? '')); });
  vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { err.push(String(m ?? '')); });
  vi.spyOn(process.stderr, 'write').mockImplementation((m: string | Uint8Array) => { err.push(String(m)); return true; });
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const config = (score: unknown): void => {
  fs.mkdirSync('.charter', { recursive: true });
  fs.writeFileSync('.charter/config.json', JSON.stringify({ score }, null, 2));
};

async function total(): Promise<number> {
  expect(await run(['score', '--format', 'json'])).toBe(0);
  return JSON.parse(out[0]).score.total as number;
}

describe('score --ci minimum (#497)', () => {
  it('defaults to 60', async () => {
    const score = await total();
    expect(score).toBeLessThan(60);
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', String(score), '--format', 'json'])).toBe(0);
  });

  it('--min sets it, at the score itself and one above', async () => {
    const score = await total();
    expect(score).toBeLessThan(100);
    expect(await run(['score', '--ci', '--min', String(score), '--format', 'json'])).toBe(0);
    expect(await run(['score', '--ci', '--min', String(score + 1), '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
  });

  it('score.minimum in .charter/config.json sets it, and --min overrides it', async () => {
    expect(await total()).toBeLessThan(100);
    config({ minimum: 100 });
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(1);
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
    config({ minimum: 0 });
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(0);
  });

  it('says in text output why --ci failed', async () => {
    expect(await total()).toBeLessThan(100);
    out = [];
    expect(await run(['score', '--ci', '--min', '100', '--format', 'text'])).toBe(1);
    expect(out.join('\n')).toContain('Below the CI minimum of 100');
  });

  it.each([
    [['--min', 'abc']],
    [['--min', '101']],
    [['--min', '-1']],
    [['--min', '7.5']],
    [['--min']],
    [['--min', '--format']],
  ])('rejects a bad --min with exit 2: %j', async extra => {
    await expect(run(['score', '--ci', ...extra])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('--min') });
  });

  it.each([['high'], [150], [-5], [null]])('rejects a bad score.minimum with exit 2 under --ci: %j', async minimum => {
    config({ minimum });
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('score.minimum') });
  });

  it('rejects --min with --badge with exit 2, rather than ignoring it', async () => {
    await expect(run(['score', '--badge', '--ci', '--min', 'abc'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('--badge') });
  });

  it.each([[5], ['high'], [[75]], [null]])('rejects a score setting that is not an object with exit 2 under --ci: %j', async score => {
    config(score);
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('must be an object') });
  });

  it('reads a .charter/config.json that starts with a BOM, as Windows PowerShell 5.1 writes it', async () => {
    fs.mkdirSync('.charter', { recursive: true });
    fs.writeFileSync('.charter/config.json', '\uFEFF' + JSON.stringify({ score: { minimum: 0 } }));
    expect(await run(['score', '--ci', '--format', 'json'])).toBe(0);
  });

  it('rejects --min without --ci with exit 2, rather than ignoring it', async () => {
    await expect(run(['score', '--min', '90'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('only applies with --ci') });
  });

  it('rejects a .charter/config.json that is not valid JSON with exit 2 under --ci, instead of using 60', async () => {
    fs.mkdirSync('.charter', { recursive: true });
    fs.writeFileSync('.charter/config.json', '{ "score": { "minimum": 0 }, }');
    await expect(run(['score', '--ci', '--format', 'json'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('could not be read as JSON') });
    // --min does not need the file.
    expect(await run(['score', '--ci', '--min', '0', '--format', 'json'])).toBe(0);
  });

  it('ignores score.minimum without --ci, so a bad value cannot break a plain report or the badge', async () => {
    config({ minimum: 'high' });
    expect(await run(['score', '--format', 'json'])).toBe(0);
    out = [];
    expect(await run(['score', '--badge'])).toBe(0);
  });
});

describe('generated governance workflow (#497)', () => {
  it.each([
    ['npm', 'npm exec --no --package=@stackbilt/cli -- charter'],
    ['pnpm', 'pnpm exec charter'],
  ] as const)('%s: runs adf compile --check when .ai/ exists, and does not gate on the score', (pm, cli) => {
    const yaml = getGithubWorkflow(pm);
    expect(yaml).toContain(
      `      - name: Vendor Files Match .ai\n        run: ${cli} adf compile --target all --check --format text\n        if: hashFiles('.ai/manifest.adf') != ''\n`,
    );
    // A score is a heuristic: a repo set up as getting-started.md says scores 56/100.
    expect(yaml).not.toContain('score --ci');
    expect(yaml).toContain('score --badge --write');
  });

  it('a repo set up with charter setup alone, without .ai/, skips the compile check', async () => {
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(fs.existsSync('.ai/manifest.adf')).toBe(false);
    const lines = fs.readFileSync('.github/workflows/charter-governance.yml', 'utf-8').split(/\r?\n/);
    const at = lines.findIndex(l => l.includes('adf compile --target all --check'));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1].trim()).toBe("if: hashFiles('.ai/manifest.adf') != ''");
  });

  it('a repo set up as getting-started.md says (setup, then adf init) passes the compile check', async () => {
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(await run(['adf', 'init', '--yes'])).toBe(0);
    expect(fs.existsSync('.ai/manifest.adf')).toBe(true);
    for (const f of ['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']) expect(fs.existsSync(f), f).toBe(false);
    out = [];
    expect(await run(['adf', 'compile', '--target', 'all', '--check', '--format', 'json'])).toBe(0);
    const check = JSON.parse(out.join('\n')) as { upToDate: boolean; missing: string[]; skipped: string[]; targets: Array<{ file: string; status: string }> };
    expect(check.upToDate).toBe(true);
    expect(check.missing).toEqual([]);
    expect(check.skipped).toEqual(['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']);
    expect(check.targets.map(row => row.status)).toEqual(['skipped-absent', 'skipped-absent', 'skipped-absent', 'skipped-absent']);
    // A file named with --target is still one the user asked about.
    out = [];
    expect(await run(['adf', 'compile', '--target', 'claude', '--check'])).toBe(1);
    expect(out.join('\n')).toContain('[missing] CLAUDE.md');
    // A recorded file that is missing still fails under --target all.
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.rmSync('CLAUDE.md');
    out = [];
    expect(await run(['adf', 'compile', '--target', 'all', '--check'])).toBe(1);
    expect(out.join('\n')).toContain('[missing] CLAUDE.md');
    expect(out.join('\n')).toContain('[skip] GEMINI.md is not on disk and not recorded in VENDORS; not checked.');
  });

  it('refreshing a #409 workflow names the step it adds', () => {
    const history = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'charter-governance-history.json'), 'utf-8')) as Array<{ commit: string; packageManager: 'npm' | 'pnpm'; text: string }>;
    const old = history.find(h => h.commit === '#409' && h.packageManager === 'npm');
    expect(old).toBeDefined();
    fs.mkdirSync('.github/workflows', { recursive: true });
    fs.writeFileSync('.github/workflows/charter-governance.yml', old!.text);
    const outcome = applyGovernanceWorkflow(path.join('.github', 'workflows', 'charter-governance.yml'), getGithubWorkflow('npm'), {
      force: false, configDir: '.charter', command: 'setup', packageManager: 'npm',
    });
    expect(outcome).toEqual({ action: 'updated', addedSteps: ['Vendor Files Match .ai'] });
  });
});
