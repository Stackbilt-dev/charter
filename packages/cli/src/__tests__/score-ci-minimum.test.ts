/**
 * #497: `charter score --ci` failed below a hard-coded 60. The minimum now
 * comes from `--min <n>`, else `score.minimum` in .charter/config.json, else 60.
 * The generated governance workflow runs `adf compile --target all --check`,
 * which skips a vendor file a repo never set up, and a refresh that adds that
 * step says so, and warns when it would fail now.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import { getGithubWorkflow } from '../commands/setup';
import { applyGovernanceWorkflow, describeRefresh } from '../commands/github-workflow';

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

  it('rejects --min=<n> with exit 2, rather than ignoring it and using 60', async () => {
    await expect(run(['score', '--ci', '--min=0'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2, message: expect.stringContaining('after a space') });
    await expect(run(['score', '--min=0'])).rejects.toMatchObject({ name: 'CLIError', exitCode: 2 });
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
    expect(out.join('\n')).toContain('[skip] GEMINI.md is not on disk and not recorded in VENDORS; not checked');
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

  /** Set up .ai/ without vendor files, as adf init does. */
  async function adfInit(): Promise<void> {
    expect(await run(['adf', 'init', '--yes'])).toBe(0);
    out = [];
  }

  async function checkJson(): Promise<{ code: number; json: { missing: string[]; skipped: string[]; nextActions: string[]; targets: Array<{ file: string; status: string }> } }> {
    out = [];
    const code = await run(['adf', 'compile', '--target', 'all', '--check', '--format', 'json']);
    return { code, json: JSON.parse(out.join('\n')) };
  }

  function recordedThenDeleted(entry: string): void {
    const manifest = fs.readFileSync('.ai/manifest.adf', 'utf-8');
    expect(manifest).toContain('CLAUDE.md: compiled');
    fs.writeFileSync('.ai/manifest.adf', manifest.replace('CLAUDE.md: compiled', entry));
    fs.rmSync('CLAUDE.md');
  }

  // An entry for no known file might be any of them, so every absent file reads missing.
  it.each([
    ['a misspelt mode', '- CLAUDE.md: compild', 'a VENDORS entry Charter cannot read: "CLAUDE.md: compild"', ['CLAUDE.md']],
    ['an entry for no known file', '- CLAUDE.mdx: compiled', 'a VENDORS entry Charter cannot read: "CLAUDE.mdx: compiled"', ['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']],
  ])('a deleted file whose VENDORS entry has %s reads missing, not skipped', async (_name, entry, problem, missing) => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    recordedThenDeleted(entry.replace(/^- /, ''));
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.missing).toEqual(missing);
    out = [];
    expect(await run(['adf', 'compile', '--target', 'all', '--check'])).toBe(1);
    expect(out.join('\n')).toContain(`[missing] CLAUDE.md — not found on disk, and ${path.join('.ai', 'manifest.adf')} has ${problem}`);
  });

  it('a VENDORS section that is not a list makes every absent file read missing', async () => {
    await adfInit();
    const manifest = fs.readFileSync('.ai/manifest.adf', 'utf-8');
    fs.writeFileSync('.ai/manifest.adf', `${manifest.trimEnd()}\n\nVENDORS:\n  CLAUDE.md is compiled\n`);
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.missing).toEqual(['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']);
  });

  it('a duplicate entry for another file does not stop an absent file being skipped', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    const manifest = fs.readFileSync('.ai/manifest.adf', 'utf-8');
    fs.writeFileSync('.ai/manifest.adf', manifest.replace('  - CLAUDE.md: compiled', '  - CLAUDE.md: compiled\n  - CLAUDE.md: compiled'));
    const r = await checkJson();
    expect(r.json.targets.find(row => row.file === 'GEMINI.md')?.status).toBe('skipped-absent');
  });

  it('does not suggest --target all --write when it would create a skipped file', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.nextActions).toEqual(['charter adf compile --target claude --write']);
  });

  function oldWorkflow(commit: string, pm: 'npm' | 'pnpm'): void {
    const history = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'charter-governance-history.json'), 'utf-8')) as Array<{ commit: string; packageManager: string; text: string }>;
    const old = history.find(h => h.commit === commit && h.packageManager === pm);
    expect(old).toBeDefined();
    fs.mkdirSync('.github/workflows', { recursive: true });
    fs.writeFileSync('.github/workflows/charter-governance.yml', old!.text);
  }
  const WF = path.join('.github', 'workflows', 'charter-governance.yml');
  const WARNING = 'Warning: The workflow\'s new step "Vendor Files Match .ai" (adf compile --target all --check) would fail now: CLAUDE.md (stale). ' +
    'Run: charter adf compile --target claude --write, then commit the result before you push. A newer Charter can also make compiled files stale.';

  it('setup names the step a refresh adds, in text and JSON, and warns when it would fail now', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync', '--format', 'json'])).toBe(0);
    const json = JSON.parse(out.join('\n')) as { workflow: { updated: boolean; addedSteps?: string[]; warning?: string } };
    expect(json.workflow).toMatchObject({ updated: true, addedSteps: ['Vendor Files Match .ai'] });
    expect(json.workflow.warning).toBeUndefined();

    oldWorkflow('#409', 'npm');
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(out).toContain(`  CI policy gate: updated (adds step(s): Vendor Files Match .ai) (${WF})`);
    expect(out).toContain(`  ${WARNING}`);
  });

  it('bootstrap warns, after its last phase, when the step it added would fail now', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['bootstrap', '--yes', '--ci', 'github', '--preset', 'worker', '--skip-install', '--skip-doctor'])).toBe(0);
    expect(out).toContain(`  Updated ${WF} (adds step(s): Vendor Files Match .ai)`);
    // Bootstrap writes pointers for the other files, so --target all --write is safe here.
    const at = out.indexOf(`  ${WARNING.replace('--target claude', '--target all')}`);
    expect(at).toBeGreaterThan(out.findIndex(l => l.includes('Running health check')));
  });

  it('names a package-manager switch and the added steps together', () => {
    expect(describeRefresh({ from: 'npm', to: 'pnpm', detail: 'adds pnpm/action-setup@v4' }, ['Vendor Files Match .ai']))
      .toBe(' (package manager npm → pnpm; adds pnpm/action-setup@v4; adds step(s): Vendor Files Match .ai)');
    expect(describeRefresh(undefined, [])).toBe('');
  });
});
