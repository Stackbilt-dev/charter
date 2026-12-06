/**
 * Scan results carry their scope (#449): a route registration inside a string
 * literal is code a generator emits, and files under fixtures, examples or
 * templates directories are not what the project serves.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  extractRoutes,
  extractSchema,
  extractSurface,
  formatSurfaceMarkdown,
  analyze,
  SurfaceInputSchema,
  SurfaceOutputSchema,
  classifyPathScope,
} from '../index';

let tmpRoot: string;

function write(rel: string, contents: string): void {
  const full = path.join(tmpRoot, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents, 'utf8');
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'surface-scope-test-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// The shape of packages/scaffold-core/src/codegen/routes.ts: a generator that
// emits Hono route registrations as strings.
const GENERATOR_SOURCE = [
  "const lines = [",
  "  'import { Hono } from \"hono\";',",
  "  '  app.post(\"/auth/login\", async (c) => {',",
  "  `app.get(\"/\", (c) => c.json({ service: \"${projectName}\" }));`,",
  "];",
  "const body = `",
  "    // app.get('/api/v1/items', (c) => c.json({ items: [] }));",
  "`;",
].join('\n');

describe('extractRoutes scope', () => {
  it('scopes registrations inside string literals as generated', () => {
    const routes = extractRoutes(GENERATOR_SOURCE, 'src/codegen/routes.ts');
    expect(routes.map((r) => `${r.method} ${r.path} ${r.scope}`)).toEqual([
      'POST /auth/login generated',
      'GET / generated',
      'GET /api/v1/items generated',
    ]);
  });

  it('scopes real registrations as implemented', () => {
    const src = [
      "import { Hono } from 'hono';",
      'const app = new Hono();',
      "app.get('/users', (c) => c.json([]));",
      'app.post(`/users/${version}`, create);',
    ].join('\n');
    const routes = extractRoutes(src, 'src/index.ts');
    expect(routes.map((r) => `${r.path} ${r.scope}`)).toEqual(['/users implemented', '/users/${version} implemented']);
  });

  it('keeps a real route implemented after nested template literals', () => {
    const src = [
      'const label = `a ${flag ? `b ${x} c` : ""} d`;',
      // A backtick inside a quoted string inside an interpolation: counting
      // backticks alone would leave the rest of the file "in a string".
      "const tick = `${'`'}`;",
      "app.get('/after-template', h);",
    ].join('\n');
    const routes = extractRoutes(src, 'src/index.ts');
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ path: '/after-template', line: 3, scope: 'implemented' });
  });

  it('keeps a real route implemented after a regex literal holding a quote', () => {
    const src = ["const quote = /'/g;", 'const tick = /`/;', "app.get('/after-regex', h);"].join('\n');
    const routes = extractRoutes(src, 'src/app.ts');
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ path: '/after-regex', line: 3, scope: 'implemented' });
  });

  it('keeps a real route implemented after a JSX apostrophe (quoted strings end at the line)', () => {
    const src = ["const el = <p>Don't stop</p>;", "app.get('/after-jsx', h);"].join('\n');
    const routes = extractRoutes(src, 'src/app.tsx');
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ path: '/after-jsx', line: 2, scope: 'implemented' });
  });

  it('gives routes the scope of a fixtures, examples or templates directory', () => {
    const src = "app.get('/demo', h);";
    expect(extractRoutes(src, 'examples/basic/src/index.ts')[0].scope).toBe('example');
    expect(extractRoutes(src, 'test/fixtures/app.ts')[0].scope).toBe('fixture');
    expect(extractRoutes(src, 'src/templates/worker.ts')[0].scope).toBe('template');
    expect(extractRoutes(src, 'src/server.example.ts')[0].scope).toBe('example');
  });
});

describe('classifyPathScope', () => {
  it('reads directory segments and file-name infixes, never the file stem alone', () => {
    expect(classifyPathScope('src/index.ts')).toBe('implemented');
    expect(classifyPathScope('src/examples.ts')).toBe('implemented');
    expect(classifyPathScope('src\\templates\\a.ts')).toBe('template');
    expect(classifyPathScope('demo/server.ts')).toBe('example');
    expect(classifyPathScope('testdata/schema.sql')).toBe('fixture');
    expect(classifyPathScope('db/schema.template.sql')).toBe('template');
  });
});

describe('extractSchema scope', () => {
  it('scopes tables by the SQL file path', () => {
    const sql = 'CREATE TABLE t (id TEXT PRIMARY KEY);';
    expect(extractSchema(sql, 'schema.sql')[0].scope).toBe('implemented');
    expect(extractSchema(sql, 'examples/app/schema.sql')[0].scope).toBe('example');
  });
});

describe('extractSurface scope', () => {
  it('counts routes by scope and keeps every route with its source file', () => {
    write('src/index.ts', "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/health', h);\n");
    write('src/codegen/routes.ts', GENERATOR_SOURCE);
    write('examples/demo/app.ts', "app.post('/demo', h);\n");
    write('schema.sql', 'CREATE TABLE users (id TEXT PRIMARY KEY);');
    write('examples/demo/schema.sql', 'CREATE TABLE demo (id TEXT PRIMARY KEY);');

    const result = analyze(SurfaceInputSchema.parse({ root: tmpRoot }));
    const checked = SurfaceOutputSchema.parse(result);

    expect(checked.summary.routeCount).toBe(5);
    expect(checked.summary.routesByScope).toEqual({ implemented: 1, generated: 3, example: 1 });
    const implemented = checked.routes.filter((r) => r.scope === 'implemented');
    expect(implemented).toHaveLength(1);
    expect(implemented[0]).toMatchObject({ path: '/health', line: 3 });
    expect(implemented[0].file.replace(/\\/g, '/')).toBe('src/index.ts');
    const tables = Object.fromEntries(checked.schemas.map((t) => [t.name, t.scope]));
    expect(tables).toEqual({ users: 'implemented', demo: 'example' });
  });

  it('labels out-of-scope routes and tables in markdown', () => {
    write('src/index.ts', "app.get('/health', h);\n");
    write('src/codegen/routes.ts', GENERATOR_SOURCE);
    write('examples/demo/schema.sql', 'CREATE TABLE demo (id TEXT PRIMARY KEY);');

    const md = formatSurfaceMarkdown(extractSurface({ root: tmpRoot }));
    expect(md).toContain('**Implemented routes:** 1 (not served by this project: 3 generated)');
    expect(md).toMatch(/`POST \/auth\/login` — src[\\/]codegen[\\/]routes\.ts:3 \(generated\)/);
    expect(md).toMatch(/`GET \/health` — src[\\/]index\.ts:1\n/);
    expect(md).toContain('### demo (example)');
  });
});
