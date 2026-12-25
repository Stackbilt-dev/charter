import * as fs from 'node:fs';
import fsModule from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectStack, getGithubWorkflow, loadPackageContexts, pnpmWorkspaceListItem, setupCommand, syncPackageManifest, workflowCharterCommand } from '../commands/setup';
import { checkGateEnforcement } from '../commands/doctor-gate-enforcement';
import { StackPresetSchema, VALID_PRESETS } from '../commands/setup.contract';

const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('pnpm workflow version selection (#398)', () => {
  it.each(['pnpm@10.34.6', 'pnpm@10.34.6+sha512.abc123', 'pnpm@11.0.0-rc.1'])('lets action-setup read %s from package.json', (declaration) => {
    const workflow = getGithubWorkflow('pnpm', declaration);
    expect(workflow).toContain('      - uses: pnpm/action-setup@v4\n\n      - uses: actions/setup-node@v4');
    expect(workflow).not.toContain('version: 9');
    expect(workflow).toContain('run: pnpm install --frozen-lockfile');
  });

  it.each([undefined, '', 'npm@10.9.2', 'pnpm@', 'pnpm@latest'])('retains the fallback when no valid pnpm pin exists: %s', (declaration) => {
    expect(getGithubWorkflow('pnpm', declaration)).toContain('      - uses: pnpm/action-setup@v4\n        with:\n          version: 9');
  });

  it('does not change npm workflows when a packageManager declaration is provided', () => {
    expect(getGithubWorkflow('npm', 'npm@10.9.2')).toBe(getGithubWorkflow('npm'));
    expect(getGithubWorkflow('npm', 'pnpm@10.34.6')).not.toContain('pnpm/action-setup');
  });

  it.each(['pnpm@10.34.6', 'pnpm@10.34.6+sha512.abc123', undefined])('setup writes a workflow using the root declaration %s', async (declaration) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-pnpm-workflow-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.writeFileSync('package.json', JSON.stringify({ name: 'app', version: '1.0.0', packageManager: declaration }));
    fs.writeFileSync('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await setupCommand(
      { configPath: '.charter', format: 'json', ciMode: false, yes: true },
      ['--preset', 'fullstack', '--ci', 'github', '--yes', '--no-dependency-sync'],
    );
    expect(code).toBe(0);
    expect(fs.readFileSync(path.join('.github', 'workflows', 'charter-governance.yml'), 'utf8'))
      .toBe(getGithubWorkflow('pnpm', declaration));
  });
});

describe('loadPackageContexts + detectStack (npm workspaces)', () => {
  it.each(['package.json', 'pnpm-workspace.yaml'])('never looks up an absolute or network path from %s', (source) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-absolute-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-outside-'));
    tempDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ name: 'outside' }));
    fs.mkdirSync(path.join(tmp, 'libs', 'a'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'libs', 'a', 'package.json'), JSON.stringify({ name: 'a' }));
    const globs = [
      '//host.invalid/s/x', '//host.invalid/s/*', '//host.invalid/s/**', '\\\\host.invalid\\s\\*',
      outside, `${path.dirname(outside)}/*`, 'libs/*',
    ];
    fs.writeFileSync('package.json', JSON.stringify({ name: 'root', ...(source === 'package.json' ? { workspaces: globs } : {}) }));
    if (source === 'pnpm-workspace.yaml') {
      fs.writeFileSync(source, `packages:\n${globs.map((g) => `  - '${g}'\n`).join('')}`);
    }

    // Stubbed so that a regression fails here without contacting anything.
    const exists = fsModule.existsSync;
    const looked: string[] = [];
    fsModule.existsSync = (p) => {
      looked.push(String(p));
      return String(p).includes('host.invalid') ? false : exists(p);
    };
    syncBuiltinESMExports();
    let sources: string[];
    try {
      sources = loadPackageContexts().map((c) => c.source);
    } finally {
      fsModule.existsSync = exists;
      syncBuiltinESMExports();
    }
    expect(sources).toEqual(['package.json', 'libs/a/package.json']);
    expect(looked.length).toBeGreaterThan(0);
    expect(looked.filter((p) => p.includes('host.invalid') || p.startsWith(outside))).toEqual([]);
  });

  it('reads each directory once however many workspace entries name it', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-repeat-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    let deep = 'a';
    for (let i = 0; i < 20; i++) deep = path.join(deep, 'b');
    fs.mkdirSync(deep, { recursive: true });
    fs.mkdirSync(path.join('libs', 'x'), { recursive: true });
    fs.writeFileSync(path.join(deep, 'package.json'), JSON.stringify({ name: 'deep' }));
    fs.writeFileSync(path.join('libs', 'x', 'package.json'), JSON.stringify({ name: 'x' }));
    fs.writeFileSync('package.json', JSON.stringify({ name: 'root' }));
    const load = (entries: string[]): { sources: string[]; reads: number } => {
      fs.writeFileSync('pnpm-workspace.yaml', `packages:\n${entries.map((e) => `  - '${e}'\n`).join('')}`);
      const readdir = fsModule.readdirSync;
      let reads = 0;
      fsModule.readdirSync = ((...args: Parameters<typeof readdir>) => { reads++; return readdir(...args); }) as typeof readdir;
      syncBuiltinESMExports();
      try {
        return { sources: loadPackageContexts().map((c) => c.source).sort(), reads };
      } finally {
        fsModule.readdirSync = readdir;
        syncBuiltinESMExports();
      }
    };
    const once = load(['./**', 'libs/*']);
    // The same directories spelled many ways, and every directory of a deep chain as its own root.
    const spellings = ['./**', '././**', './/**', '**/x/..', './**/y', 'libs/*', './libs/*', 'libs//*'];
    let chain = 'a';
    const nested = [];
    for (let i = 0; i < 20; i++) { nested.push(`${chain}/**`); chain += '/b'; }
    const many = load([...Array(50).fill(spellings).flat(), ...nested]);
    expect(many.sources).toEqual(once.sources);
    expect(once.sources).toContain('libs/x/package.json');
    expect(many.reads).toBeLessThanOrEqual(once.reads + 1);
  });

  it('reads each directory once however its letter case is spelled', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-case-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    for (let i = 0; i < 5; i++) {
      fs.mkdirSync(path.join('packages', `p${i}`, 'src'), { recursive: true });
      fs.writeFileSync(path.join('packages', `p${i}`, 'package.json'), JSON.stringify({ name: `p${i}` }));
    }
    fs.writeFileSync('package.json', JSON.stringify({ name: 'root' }));
    // Every upper/lower-case spelling of `packages`: on Windows and macOS they all name one directory.
    const variants = Array.from({ length: 256 }, (_, n) =>
      [...'packages'].map((ch, i) => ((n >> i) & 1 ? ch.toUpperCase() : ch)).join(''));
    const load = (entries: string[]): number => {
      fs.writeFileSync('pnpm-workspace.yaml', `packages:\n${entries.map((e) => `  - '${e}'\n`).join('')}`);
      const readdir = fsModule.readdirSync;
      let reads = 0;
      fsModule.readdirSync = ((...args: Parameters<typeof readdir>) => { reads++; return readdir(...args); }) as typeof readdir;
      syncBuiltinESMExports();
      try {
        expect(loadPackageContexts().map((c) => c.source)).toContain('packages/p0/package.json');
        return reads;
      } finally {
        fsModule.readdirSync = readdir;
        syncBuiltinESMExports();
      }
    };
    const once = load(['packages/**', 'packages/*']);
    const many = load([...variants.map((v) => `${v}/**`), ...variants.map((v) => `${v}/*`)]);
    expect(many).toBeLessThanOrEqual(once + 1);
  });

  it('stays fast on a pnpm-workspace.yaml item with a long run of spaces before a quote', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-pnpm-spaces-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.writeFileSync('package.json', JSON.stringify({ name: 'x' }));
    fs.writeFileSync('pnpm-workspace.yaml', `packages:\n  -${' '.repeat(6_000)}''x\n`);
    const start = performance.now();
    expect(loadPackageContexts().map((c) => c.source)).toEqual(['package.json']);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it.each([
    ['  - packages/*', 'packages/*'],
    ["  - 'apps/*'", 'apps/*'],
    ['  -  "libs/*"  ', 'libs/*'],
    ["- 'half", 'half'],
    ["  - a'b", null],
    ["  - ''", null],
    ['  -   ', null],
    ['  packages/*', null],
  ])('reads the pnpm-workspace.yaml list item %j as %j', (line, glob) => {
    expect(pnpmWorkspaceListItem(line)).toBe(glob);
  });

  it('stays fast on a workspaces entry with a long run of slashes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-slashes-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.writeFileSync('package.json', JSON.stringify({ name: 'x', workspaces: [`a${'/'.repeat(200_000)}b`] }));
    const start = performance.now();
    expect(loadPackageContexts().map((c) => c.source)).toEqual(['package.json']);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('discovers packages listed via npm workspaces array glob', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync(
      'package.json',
      JSON.stringify({ name: 'my-monorepo', version: '0.1.0', private: true, workspaces: ['packages/*'] }, null, 2),
    );
    fs.mkdirSync(path.join(tmp, 'packages', 'alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'packages', 'alpha', 'package.json'),
      JSON.stringify({ name: '@mono/alpha', version: '1.0.0', dependencies: { hono: '^4.0.0' } }, null, 2),
    );
    fs.mkdirSync(path.join(tmp, 'packages', 'beta'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'packages', 'beta', 'package.json'),
      JSON.stringify({ name: '@mono/beta', version: '1.0.0' }, null, 2),
    );

    const contexts = loadPackageContexts();
    const sources = contexts.map((c) => c.source);
    expect(sources).toContain('packages/alpha/package.json');
    expect(sources).toContain('packages/beta/package.json');
  });

  it('discovers packages via npm workspaces object form { packages: [...] }', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-obj-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync(
      'package.json',
      JSON.stringify({
        name: 'obj-monorepo',
        version: '0.1.0',
        private: true,
        workspaces: { packages: ['apps/*'], nohoist: ['**/react'] },
      }, null, 2),
    );
    fs.mkdirSync(path.join(tmp, 'apps', 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'apps', 'web', 'package.json'),
      JSON.stringify({ name: 'web', version: '0.0.1', dependencies: { react: '^18.0.0' } }, null, 2),
    );

    const contexts = loadPackageContexts();
    const sources = contexts.map((c) => c.source);
    expect(sources).toContain('apps/web/package.json');
  });

  it('sets monorepo=true and detects correct preset for npm workspace repo', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-ws-detect-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync(
      'package.json',
      JSON.stringify({ name: 'hono-mono', version: '0.1.0', private: true, workspaces: ['packages/*'] }, null, 2),
    );
    fs.mkdirSync(path.join(tmp, 'packages', 'api'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'packages', 'api', 'package.json'),
      JSON.stringify({
        name: '@mono/api',
        version: '1.0.0',
        dependencies: { hono: '^4.0.0', wrangler: '^3.0.0' },
      }, null, 2),
    );

    const contexts = loadPackageContexts();
    const result = detectStack(contexts);
    expect(result.monorepo).toBe(true);
    expect(result.suggestedPreset).toBe('worker');
  });
});

describe('syncPackageManifest', () => {
  it('adds ongoing governance scripts during setup sync', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-test-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync('package.json', JSON.stringify({ name: 'tmp', version: '1.0.0' }, null, 2));

    syncPackageManifest('worker', true, true);

    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8')) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.['charter:detect']).toBe('charter setup --detect-only --format json');
    expect(pkg.scripts?.['charter:setup']).toBe('charter setup --preset worker --ci github --yes');
    expect(pkg.scripts?.['verify:adf']).toBe('charter doctor --adf-only --ci --format json && charter adf evidence --auto-measure --ci --format text');
    expect(pkg.scripts?.['charter:doctor']).toBe('charter doctor --format json');
    expect(pkg.scripts?.['charter:adf:bundle']).toBe('charter adf bundle --task "describe task" --format json');
  });

  it('github workflow template enforces ADF routing checks', () => {
    const workflow = getGithubWorkflow('pnpm');
    expect(workflow).toContain('ADF Wiring & Pointer Integrity');
    expect(workflow).toContain('pnpm exec charter doctor --adf-only --ci --format text');
    expect(workflow).toContain('ADF Evidence');
    expect(workflow).toContain('pnpm exec charter adf evidence --auto-measure --ci --format text');
  });

  it('github workflow runs Charter through the package manager, never a bare npx charter (#380)', () => {
    expect(workflowCharterCommand('pnpm')).toBe('pnpm exec charter');
    expect(workflowCharterCommand('npm')).toBe('npm exec --no --package=@stackbilt/cli -- charter');
    for (const pm of ['npm', 'pnpm'] as const) {
      const workflow = getGithubWorkflow(pm);
      expect(workflow).not.toContain('npx');
      const runs = workflow.split('\n').filter(l => /^\s+run: /.test(l) && /\bcharter\b/.test(l)).map(l => l.trim());
      expect(runs).toHaveLength(7); // #497 added adf compile --check
      for (const run of runs) expect(run.startsWith(`run: ${workflowCharterCommand(pm)} `)).toBe(true);
    }
  });

  it('doctor recognizes the generated workflow as the CI validate gate for npm and pnpm (#380)', () => {
    for (const pm of ['npm', 'pnpm'] as const) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-setup-gate-'));
      tempDirs.push(dir);
      fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.github', 'workflows', 'charter-governance.yml'), getGithubWorkflow(pm));
      process.chdir(dir);
      expect(checkGateEnforcement()).toMatchObject({ status: 'PASS' });
      process.chdir(originalCwd);
    }
  });

  it('github workflow template refreshes the score badge on push', () => {
    const workflow = getGithubWorkflow('pnpm');
    expect(workflow).toContain('push:');
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain('Refresh Score Badge');
    expect(workflow).toContain('pnpm exec charter score --badge --write');
    expect(workflow).toContain('Commit Score Badge');
    expect(workflow).toContain('git status --porcelain -- .charter/badge.json');
    expect(workflow).toContain('Governed-By: charter-score-badge');
  });
});

// ─── Pure Rust / rust-wasm detection (charter#230) ───────────────────────────

describe('detectStack — pure Rust repo with no package.json', () => {
  it('returns HIGH confidence and rust-wasm preset when Cargo.toml has wasm-bindgen', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-rust-wasm-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync(
      'Cargo.toml',
      `[package]
name = "my-wasm-lib"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
wasm-bindgen = "0.2"
`,
    );

    const contexts = loadPackageContexts();
    expect(contexts).toHaveLength(0);

    const result = detectStack(contexts);
    expect(result.confidence).toBe('HIGH');
    expect(result.suggestedPreset).toBe('rust-wasm');
    expect(result.runtime).toContain('rust');
    expect(result.sources).toContain('Cargo.toml');
  });

  it('returns HIGH confidence and the neutral minimal preset for plain Rust (no wasm signals)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-rust-plain-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    fs.writeFileSync(
      'Cargo.toml',
      `[package]
name = "my-cli"
version = "0.1.0"
edition = "2021"

[dependencies]
clap = "4"
`,
    );

    const contexts = loadPackageContexts();
    const result = detectStack(contexts);
    expect(result.confidence).toBe('HIGH');
    // Not 'backend': a Rust CLI has no API, Node or DB module to trigger.
    expect(result.suggestedPreset).toBe('minimal');
    expect(result.runtime).toContain('rust');
  });

  it('returns LOW confidence and the neutral minimal preset when no package.json and no Cargo.toml', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-empty-'));
    tempDirs.push(tmp);
    process.chdir(tmp);

    const contexts = loadPackageContexts();
    const result = detectStack(contexts);
    expect(result.confidence).toBe('LOW');
    expect(result.suggestedPreset).toBe('minimal');
    expect(result.runtime).toEqual([]);
  });
});

describe('isValidPreset', () => {
  it('accepts all standard presets', () => {
    for (const preset of ['worker', 'frontend', 'backend', 'fullstack', 'docs', 'rust-wasm', 'minimal']) {
      expect(StackPresetSchema.safeParse(preset).success).toBe(true);
    }
    expect(VALID_PRESETS).toContain('rust-wasm');
  });

  it('rejects unknown presets', () => {
    expect(StackPresetSchema.safeParse('nope').success).toBe(false);
  });

  it('getGithubWorkflow contains badge refresh and push trigger', () => {
    const wf = getGithubWorkflow('npm');
    expect(wf).toContain('push:');
    expect(wf).toContain('charter score --badge --write');
    expect(wf).toContain('Governed-By: charter-score-badge');
  });
});

// ─── vite as vitest's bundler is not a frontend (charter#449) ────────────────

describe('detectStack — vite next to vitest', () => {
  function repoWithViteAndVitest(prefix: string): string {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.writeFileSync('package.json', JSON.stringify({ name: 'tool', devDependencies: { vite: '7.0.0', vitest: '5.0.0', typescript: '5.8.0' } }));
    fs.mkdirSync(path.join('packages', 'cli'), { recursive: true });
    fs.writeFileSync(path.join('packages', 'cli', 'package.json'), JSON.stringify({ name: 'tool-cli', bin: { tool: 'dist/bin.js' } }));
    return tmp;
  }

  it('does not call a repo frontend when vite only serves vitest', () => {
    repoWithViteAndVitest('charter-vitest-only-');
    const contexts = loadPackageContexts();
    const result = detectStack(contexts);
    expect(result.signals.hasFrontend).toBe(false);
    expect(result.signals.hasVite).toBe(true);
    expect(result.suggestedPreset).not.toBe('frontend');
    expect(result.frameworks).not.toContain('vite');
    expect(contexts.find((c) => c.source === 'packages/cli/package.json')?.bin).toEqual({ tool: 'dist/bin.js' });
  });

  it('still calls it frontend when the repo has a vite app (index.html or vite.config.*)', () => {
    repoWithViteAndVitest('charter-vite-app-');
    fs.writeFileSync('index.html', '<!doctype html><div id="app"></div>');
    expect(detectStack(loadPackageContexts()).suggestedPreset).toBe('frontend');
    fs.rmSync('index.html');
    fs.writeFileSync('vite.config.ts', 'export default {};');
    expect(detectStack(loadPackageContexts()).suggestedPreset).toBe('frontend');
  });

  it('still calls a vite repo without vitest frontend', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-vite-no-vitest-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.writeFileSync('package.json', JSON.stringify({ name: 'site', devDependencies: { vite: '7.0.0' } }));
    expect(detectStack(loadPackageContexts()).suggestedPreset).toBe('frontend');
  });
});
