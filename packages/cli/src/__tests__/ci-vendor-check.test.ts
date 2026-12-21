/**
 * #497: the generated governance workflow runs `adf compile --target all --check`
 * when .ai/manifest.adf exists. That check skips a vendor file the repo never set
 * up; a workflow that brings the step in names it, and setup and bootstrap warn
 * when it would fail now.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import { getGithubWorkflow } from '../commands/setup';
import { applyGovernanceWorkflow, describeRefresh } from '../commands/github-workflow';

// Per-test write failure for chosen targets (a .backup/.gitignore that cannot be written).
let failWrite: ((target: string) => boolean) | null = null;
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const writeFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (failWrite && failWrite(String(target))) throw new Error('simulated write failure');
    return (actual.writeFileSync as (...a: unknown[]) => void)(target, ...rest);
  }) as typeof actual.writeFileSync;
  return { ...actual, writeFileSync, default: { ...actual, writeFileSync } };
});
const isBackupGitignore = (t: string): boolean => t.split(path.sep).join('/').endsWith('.backup/.gitignore');

const originalCwd = process.cwd();
let tmp: string;
let out: string[];
let err: string[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-vendor-check-'));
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
  failWrite = null;
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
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

  // A malformed entry that names no file might be any of them, so every absent file reads missing.
  it.each([
    ['a misspelt mode', '- CLAUDE.md: compild', 'a VENDORS entry Charter cannot use: "CLAUDE.md: compild"', ['CLAUDE.md']],
    ['no file name', '- compiled', 'a VENDORS entry Charter cannot use: "compiled"', ['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']],
  ])('a deleted file whose VENDORS entry has %s reads missing, not skipped', async (_name, entry, problem, missing) => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    recordedThenDeleted(entry.replace(/^- /, ''));
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.missing).toEqual(missing);
    out = [];
    expect(await run(['adf', 'compile', '--target', 'all', '--check'])).toBe(1);
    expect(out.join('\n')).toContain(`[missing] CLAUDE.md — not found on disk, and ${path.join('.ai', 'manifest.adf')} has ${problem}, so Charter cannot tell whether CLAUDE.md is recorded.\n          Fix that entry. To see what Charter reads: charter adf vendor status`);
    // No compile --write: it would create files the repo never had.
    expect(r.json.nextActions).toEqual(['charter adf vendor status']);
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
  const WARNING = 'Warning: The workflow\'s step "Vendor Files Match .ai" (adf compile --target all --check) would fail now: CLAUDE.md (stale). ' +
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

  it('a well-formed entry for a file Charter does not know is ignored, as adf vendor status ignores it', async () => {
    await adfInit();
    fs.appendFileSync('.ai/manifest.adf', '\nVENDORS:\n  - README.md: pointer\n');
    const r = await checkJson();
    expect(r.code).toBe(0);
    expect(r.json.skipped).toEqual(['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']);
  });

  it('a manifest that cannot be parsed makes absent files read missing, and says to fix the manifest', async () => {
    await adfInit();
    fs.writeFileSync('.ai/manifest.adf', 'ADF: 9.9\nx\n');
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.missing).toEqual(['CLAUDE.md', 'AGENTS.md', '.cursorrules', 'GEMINI.md']);
    expect(r.json.nextActions).toEqual(['charter adf vendor status']);
    out = [];
    await run(['adf', 'compile', '--target', 'all', '--check']);
    const manifest = path.join('.ai', 'manifest.adf');
    expect(out.join('\n')).toContain(`and ${manifest} cannot be parsed, so Charter cannot tell whether CLAUDE.md is recorded.\n          Fix ${manifest}.`);
  });

  it('a missing AGENTS.md recorded under the legacy spelling agents.md still fails', async () => {
    await adfInit();
    fs.appendFileSync('.ai/manifest.adf', '\nVENDORS:\n  - agents.md: pointer\n');
    const r = await checkJson();
    expect(r.code).toBe(1);
    expect(r.json.targets.find(row => row.file === 'AGENTS.md')?.status).toBe('missing');
    expect(r.json.nextActions).toContain('charter adf vendor restore AGENTS.md');
  });

  it('setup warns, and finishes, when the check cannot run', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.writeFileSync('.ai/core.adf', 'ADF: 9.9\nx\n');
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes'])).toBe(0);
    expect(out.some(l => l.startsWith('  Warning: Could not run the workflow\'s step "Vendor Files Match .ai" (adf compile --target all --check) here: ') && l.endsWith('Run it yourself before you push.'))).toBe(true);
    expect(out.some(l => l.startsWith('  Package scripts synced:'))).toBe(true);
  });

  it('bootstrap warns, and finishes, when the check cannot run', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.writeFileSync('.ai/core.adf', 'ADF: 9.9\nx\n');
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['bootstrap', '--yes', '--ci', 'github', '--preset', 'worker', '--skip-install', '--skip-doctor'])).toBe(0);
    expect(out.some(l => l.startsWith('  Warning: Could not run the workflow\'s step'))).toBe(true);
    expect(out.some(l => l.startsWith('Bootstrap complete.'))).toBe(true);
  });

  it('bootstrap --format json puts the warning in the doctor step', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['bootstrap', '--yes', '--ci', 'github', '--preset', 'worker', '--skip-install', '--skip-doctor', '--format', 'json'])).toBe(0);
    const json = JSON.parse(out.join('\n')) as { steps: Array<{ name: string; warnings: string[] }> };
    const last = json.steps[json.steps.length - 1];
    expect(last.warnings).toContain(WARNING.replace('Warning: ', '').replace('--target claude', '--target all'));
  });

  it('a CRLF checkout of a fresh compiled file does not warn: CI checks out LF', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.writeFileSync('CLAUDE.md', fs.readFileSync('CLAUDE.md', 'utf-8').replace(/\n/g, '\r\n'));
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(out).toContain(`  CI policy gate: updated (adds step(s): Vendor Files Match .ai) (${WF})`);
    expect(out.some(l => l.includes('Warning'))).toBe(false);
    // The plain check still compares bytes, as documented.
    expect(await run(['adf', 'compile', '--target', 'all', '--check'])).toBe(1);
  });

  it('setup warns when it creates the workflow, and when --force replaces an older one', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(out).toContain(`  CI policy gate: enabled (${WF})`);
    expect(out).toContain(`  ${WARNING}`);

    oldWorkflow('0fdea60', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    expect(out.some(l => l.includes('older Charter template') || l.includes('Kept'))).toBe(true);
    expect(out.join('\n')).toContain('adds the adf compile --target all --check step, which can fail CI (#497)');
    expect(out).not.toContain(`  ${WARNING}`);
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--force', '--no-dependency-sync'])).toBe(0);
    expect(out.some(l => l.startsWith('  CI policy gate: replaced, backup: '))).toBe(true);
    expect(out).toContain(`  ${WARNING}`);
  });

  it('setup --force keeps the workflow backup warning beside the vendor-check one, in text and JSON', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    fs.appendFileSync('.ai/core.adf', '\n- one more rule\n');
    failWrite = isBackupGitignore;
    const vendor = WARNING.replace('Warning: ', '');
    oldWorkflow('0fdea60', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--force', '--no-dependency-sync'])).toBe(0);
    expect(out.some(l => l.startsWith('  Warning: Could not write ') && l.includes('.backup/.gitignore (simulated write failure)') && l.includes(vendor))).toBe(true);

    oldWorkflow('0fdea60', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--force', '--no-dependency-sync', '--format', 'json'])).toBe(0);
    const json = JSON.parse(out.join('\n')) as { workflow: { backup?: string; warning?: string } };
    expect(json.workflow.backup).toBeDefined();
    expect(json.workflow.warning).toContain('.backup/.gitignore (simulated write failure)');
    expect(json.workflow.warning).toContain(vendor);
  });

  it('setup does not say to commit after charter adf vendor status, which changes nothing', async () => {
    await adfInit();
    expect(await run(['adf', 'compile', '--target', 'claude', '--write'])).toBe(0);
    recordedThenDeleted('CLAUDE.md: compild');
    oldWorkflow('#409', 'npm');
    out = [];
    expect(await run(['setup', '--ci', 'github', '--yes', '--no-dependency-sync'])).toBe(0);
    const warning = out.find(l => l.startsWith('  Warning: The workflow\'s step "Vendor Files Match .ai"'));
    expect(warning).toContain('would fail now: CLAUDE.md (missing)');
    expect(warning).not.toContain('vendor status');
    // The check itself prints the fix for the entry (Fix that entry).
    expect(warning).toContain('To see why and what to run: charter adf compile --target all --check');
  });
});
