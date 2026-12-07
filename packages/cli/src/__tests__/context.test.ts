import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { generateBrief, contextCommand, describeAnalysisError } from '../commands/context';
import cliPkg from '../../package.json';

const options: CLIOptions = {
  configPath: '.charter',
  format: 'text',
  ciMode: false,
  yes: false,
};

// Track original cwd and temp dirs for cleanup
const originalCwd = process.cwd();
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-context-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('generateBrief on minimal repo returns all 5 sections', () => {
  it('generates a brief with all required sections', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    // Set up package.json
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({
        name: 'test-worker',
        version: '1.0.0',
        description: 'A test worker',
      }),
      'utf8'
    );

    // Set up .charter/config.json
    fs.mkdirSync(path.join(tmp, '.charter'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.charter', 'config.json'),
      JSON.stringify({ stack: 'worker', preset: 'worker' }),
      'utf8'
    );

    // Set up src/index.ts with a Hono route
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.ts'),
      `import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/api/hello', (c) => c.json({ ok: true }));\nexport default app;\n`,
      'utf8'
    );

    // Set up .ai/manifest.adf with core.adf in DEFAULT_LOAD
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.ai', 'manifest.adf'),
      `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - backend.adf (Triggers on: backend, api)\n`,
      'utf8'
    );

    const result = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(result.markdown).toContain('## Identity');
    expect(result.markdown).toContain('## Surface');
    expect(result.markdown).toContain('## Hotspots');
    expect(result.markdown).toContain('## Sensitivity');
    expect(result.markdown).toContain('## Governance');
  });
});

describe('generateBrief respects token ceiling', () => {
  it('truncates when surface has many routes and keeps tokenCount <= 2000', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'large-surface', version: '1.0.0' }),
      'utf8'
    );
    fs.mkdirSync(path.join(tmp, '.charter'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.charter', 'config.json'),
      JSON.stringify({ stack: 'backend', preset: 'backend' }),
      'utf8'
    );

    // Create many routes with very long paths to guarantee > 8000 chars in surface section
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    const routeLines: string[] = [`import { Hono } from 'hono';`, `const app = new Hono();`];
    // Generate 50 routes with very long paths (each route line ~100 chars in markdown table)
    for (let i = 0; i < 50; i++) {
      const pad = 'a'.repeat(60); // long path padding
      routeLines.push(
        `app.get('/api/${pad}-endpoint-number-${i}/very/deep/nesting/path', (c) => c.json({ id: ${i} }));`
      );
    }
    routeLines.push('export default app;');
    fs.writeFileSync(path.join(tmp, 'src', 'index.ts'), routeLines.join('\n'), 'utf8');

    // Create a large manifest to push Governance section over budget
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    const manifestLines = ['ADF: 0.1', '', 'DEFAULT_LOAD:', '  - core.adf', '', 'ON_DEMAND:'];
    for (let i = 0; i < 30; i++) {
      // Long trigger lists to add bulk to the ON_DEMAND section
      const triggers = Array.from({ length: 10 }, (_, j) => `feature-${i}-trigger-${j}-keyword`).join(', ');
      manifestLines.push(`  - module-${i}.adf (Triggers on: ${triggers})`);
    }
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), manifestLines.join('\n'), 'utf8');

    const result = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(result.tokenCount).toBeLessThanOrEqual(2000);
    expect(result.truncated).toBe(true);
  });
});

describe('generateBrief reads ADF-driven preset and sensitivity', () => {
  it('uses PRESET from manifest.adf and SENSITIVITY from referenced modules', async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'adf-brief', version: '1.0.0' }),
      'utf8'
    );

    fs.mkdirSync(path.join(tmp, '.charter'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.charter', 'config.json'), JSON.stringify({}), 'utf8');

    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.ai', 'manifest.adf'),
      `ADF: 0.1
PRESET: worker

DEFAULT_LOAD:
  - core.adf

ON_DEMAND:
  - backend.adf (Triggers on: api, worker)
`,
      'utf8'
    );

    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), `ADF: 0.1\n`, 'utf8');
    fs.writeFileSync(
      path.join(tmp, '.ai', 'backend.adf'),
      `ADF: 0.1
🔒 SENSITIVITY:
  - SECRETS: .env, wrangler.toml
  - EGRESS: src/routes/**
`,
      'utf8'
    );

    const result = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(result.markdown).toContain('- **Preset**: worker');
    expect(result.markdown).toContain('- **Stack**: worker');
    expect(result.markdown).toContain('- SECRETS: .env, wrangler.toml');
    expect(result.markdown).toContain('- EGRESS: src/routes/**');
  });
});

describe('contextCommand writes .charter/context.md', () => {
  it('writes context.md when --write flag is passed', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'write-test', version: '0.1.0' }),
      'utf8'
    );

    // Silence stdout for the write-only test
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const exitCode = await contextCommand(
      { ...options, configPath: path.join(tmp, '.charter') },
      ['--write']
    );

    expect(exitCode).toBe(0);
    const outPath = path.join(tmp, '.charter', 'context.md');
    expect(fs.existsSync(outPath)).toBe(true);
    const content = fs.readFileSync(outPath, 'utf8');
    expect(content).toContain('## Identity');
  });
});

describe('generateBrief version resolution', () => {
  it('uses CLI package version when repo package.json is a private workspace root', async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    // Monorepo workspace root: private: true AND workspaces field present
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'my-monorepo', version: '0.1.0', private: true, workspaces: ['packages/*'] }),
      'utf8'
    );

    const result = await generateBrief({ configPath: '.charter' });

    // Should NOT show the stale workspace version
    expect(result.markdown).not.toContain('v0.1.0');
    // Should show the actual installed CLI version
    expect(result.markdown).toContain(`v${cliPkg.version}`);
  });

  it('keeps the repo version for a private package that is not a workspace root', async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    // Internal app: private: true but NO workspaces field — must preserve its own version
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'internal-app', version: '2.4.1', private: true }),
      'utf8'
    );

    const result = await generateBrief({ configPath: '.charter' });

    expect(result.markdown).toContain('v2.4.1');
  });

  it('uses the repo package.json version for normal non-private packages', async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);

    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'my-app', version: '3.7.2' }),
      'utf8'
    );

    const result = await generateBrief({ configPath: '.charter' });

    expect(result.markdown).toContain('v3.7.2');
  });
});

// ─── #449: scaffold routes, source paths, hotspots and stack on a monorepo ───

function writeFile(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

describe('generateBrief lists only implemented routes, each with its source (#449)', () => {
  it('excludes generator strings and example code, and names where they came from', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);
    writeFile(tmp, 'package.json', JSON.stringify({ name: 'svc', version: '1.0.0' }));
    writeFile(tmp, '.charter/config.json', JSON.stringify({ stack: 'worker', preset: 'worker' }));
    writeFile(
      tmp,
      'src/index.ts',
      "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/api/hello', (c) => c.json({ ok: true }));\nexport default app;\n"
    );
    // A scaffold generator: the login route is a string it emits, not an endpoint.
    writeFile(
      tmp,
      'src/codegen/routes.ts',
      "export const lines = [\n  'import { Hono } from \"hono\";',\n  '  app.post(\"/auth/login\", async (c) => {',\n];\n"
    );
    writeFile(tmp, 'examples/demo/app.ts', "app.get('/demo-only', h);\n");
    writeFile(tmp, 'examples/demo/schema.sql', 'CREATE TABLE demo_rows (id TEXT PRIMARY KEY);');
    writeFile(tmp, 'schema.sql', 'CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT);');

    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(markdown).toContain('1 implemented route across 1 framework · 1 D1 table\n');
    expect(markdown).toContain('| Method | Path | Framework | Source |');
    expect(markdown).toContain('| GET | /api/hello | hono | src/index.ts:3 |');
    expect(markdown).not.toContain('/auth/login');
    expect(markdown).not.toContain('/demo-only');
    expect(markdown).toMatch(
      /Excluded as likely not served \(`charter surface` lists them\): 1 generated, 1 example routes in .*src\/codegen\/routes\.ts/
    );
    expect(markdown).toMatch(/routes in .*examples\/demo\/app\.ts/);
    expect(markdown).toContain('- `users` (schema.sql:1): id (pk), name');
    expect(markdown).not.toContain('`demo_rows` (');
    expect(markdown).toContain(
      "Excluded as likely not this project's schema (`charter surface` lists them): 1 example D1 table in examples/demo/schema.sql"
    );
  });

  it('lists real routes whose source tree uses templates, fixtures or demo as resource names', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);
    writeFile(tmp, 'package.json', JSON.stringify({ name: 'league', version: '1.0.0' }));
    writeFile(tmp, '.charter/config.json', JSON.stringify({ stack: 'worker', preset: 'worker' }));
    writeFile(tmp, 'src/routes/templates/index.ts', "import { Hono } from 'hono';\napp.get('/api/templates', h);\n");
    writeFile(tmp, 'src/fixtures/routes.ts', "import { Hono } from 'hono';\napp.get('/api/fixtures/:season', h);\n");
    writeFile(tmp, 'src/demo/routes.ts', "import { Hono } from 'hono';\napp.post('/api/demo', h);\n");

    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(markdown).toContain('3 implemented routes across 1 framework');
    expect(markdown).toContain('| GET | /api/templates | hono | src/routes/templates/index.ts:2 |');
    expect(markdown).toContain('| GET | /api/fixtures/:season | hono | src/fixtures/routes.ts:2 |');
    expect(markdown).toContain('| POST | /api/demo | hono | src/demo/routes.ts:2 |');
    expect(markdown).not.toContain('Excluded as likely not served');
  });

  it('says so when every route is scaffold output', { timeout: 30000 }, async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);
    writeFile(tmp, 'package.json', JSON.stringify({ name: 'gen', version: '1.0.0' }));
    writeFile(tmp, '.charter/config.json', JSON.stringify({ stack: 'cli', preset: 'cli' }));
    writeFile(tmp, 'src/gen.ts', 'export const body = `app.get("/", (c) => c.text("${name}"));`;\n');

    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });

    expect(markdown).toContain('0 implemented routes across 0 frameworks · 0 D1 tables');
    expect(markdown).toContain('Excluded as likely not served (`charter surface` lists them): 1 generated route in src/gen.ts');
    expect(markdown).toContain('_No implemented routes or D1 tables detected._');
    expect(markdown).not.toContain('| GET |');
  });
});

describe('generateBrief hotspots and stack on a CLI monorepo (#449)', () => {
  function cliMonorepo(): string {
    const tmp = makeTempDir();
    process.chdir(tmp);
    // vite is here only because vitest runs on it; no root src/ and no preset.
    writeFile(
      tmp,
      'package.json',
      JSON.stringify({ name: 'mono', version: '0.1.0', private: true, workspaces: ['packages/*'], devDependencies: { vite: '7.0.0', vitest: '5.0.0' } })
    );
    writeFile(tmp, 'packages/core/package.json', JSON.stringify({ name: '@m/core' }));
    writeFile(tmp, 'packages/core/src/util.ts', 'export const x = 1;\n');
    writeFile(tmp, 'packages/cli/package.json', JSON.stringify({ name: '@m/cli', bin: { mono: 'dist/bin.js' } }));
    writeFile(tmp, 'packages/cli/src/a.ts', "import { x } from '../../core/src/util';\nexport const a = x;\n");
    writeFile(tmp, 'packages/cli/src/b.ts', "import { x } from '../../core/src/util';\nexport const b = x;\n");
    return tmp;
  }

  it('ranks hot files over the whole import graph instead of reporting analysis unavailable', { timeout: 30000 }, async () => {
    cliMonorepo();
    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });
    expect(markdown).not.toContain('analysis unavailable');
    expect(markdown).toContain('3 source files scanned');
    expect(markdown).toContain('| packages/core/src/util.ts | 2 |  |');
  });

  it('labels a CLI monorepo cli, with its evidence, and never frontend', { timeout: 30000 }, async () => {
    cliMonorepo();
    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });
    expect(markdown).toContain('- **Stack**: cli (detected: bin in packages/cli/package.json)');
    expect(markdown).toMatch(/- \*\*Preset\*\*: none configured \(setup would suggest \w+\)/);
    expect(markdown).not.toContain('frontend');
  });

  it('reports hotspots as unavailable, with the reason, when there is no source to scan', async () => {
    const tmp = makeTempDir();
    process.chdir(tmp);
    writeFile(tmp, 'package.json', JSON.stringify({ name: 'empty', version: '1.0.0' }));
    const { markdown } = await generateBrief({ configPath: '.charter', aiDir: '.ai' });
    expect(markdown).toContain('Hotspots: analysis unavailable (no JS/TS source files found)');
  });
});

describe('describeAnalysisError', () => {
  it('keeps one line and hides where the files live', () => {
    const root = path.join(os.tmpdir(), 'some-repo');
    const inside = path.join(root, 'src', 'a.ts');
    const err = Object.assign(new Error(`EACCES: permission denied, open '${inside}'\n    at readFileSync (node:fs:1:1)`), {
      code: 'EACCES',
    });
    const line = describeAnalysisError(err, root);
    expect(line).toBe("EACCES: permission denied, open './src/a.ts'");

    const elsewhere = describeAnalysisError(new Error('Cannot read /home/someone/secret/x.ts or C:\\Users\\someone\\y.ts'), root);
    expect(elsewhere).toBe('Cannot read <path> or <path>');
    expect(describeAnalysisError(new Error('a/b and ./c/d stay'), root)).toBe('a/b and ./c/d stay');

    // Spaces in a path, and a sibling of the root whose name starts with the root's.
    expect(describeAnalysisError(new Error("ENOENT: no such file or directory, open 'C:\\Users\\Jo Smith\\x.ts'"), root)).toBe(
      "ENOENT: no such file or directory, open '<path>'"
    );
    expect(describeAnalysisError(new Error('Cannot read /c/Users/Jo Smith/AppData/x.ts now'), root)).toBe('Cannot read <path> now');
    expect(describeAnalysisError(new Error(`Cannot read ${root}-secret${path.sep}a.ts`), root)).toBe('Cannot read <path>');
    expect(describeAnalysisError(new Error(`Cannot read ${root}${path.sep}a.ts: ${root}`), root)).toBe('Cannot read ./a.ts: .');
    // A sibling of the root whose name adds a space, and a quoted lone `/`.
    expect(describeAnalysisError(new Error(`open '${root} 2${path.sep}x.ts'`), root)).toBe("open '<path>'");
    expect(describeAnalysisError(new Error("Unexpected token '/'"), root)).toBe("Unexpected token '/'");
    expect(describeAnalysisError(new Error(`scan of ${root} failed`), root)).toBe('scan of . failed');
    expect(describeAnalysisError(Object.assign(new Error(''), { code: 'ELOOP' }), root)).toBe('ELOOP');
    expect(describeAnalysisError(new Error('x'.repeat(400)), root)).toHaveLength(160);
  });
});
