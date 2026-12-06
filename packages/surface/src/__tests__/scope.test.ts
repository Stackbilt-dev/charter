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

  it('gives routes the scope of a root- or package-level fixtures, examples or templates directory', () => {
    const src = "app.get('/demo', h);";
    expect(extractRoutes(src, 'examples/basic/src/index.ts')[0].scope).toBe('example');
    expect(extractRoutes(src, 'test/fixtures/app.ts')[0].scope).toBe('fixture');
    expect(extractRoutes(src, 'templates/worker.ts')[0].scope).toBe('template');
    expect(extractRoutes(src, 'packages/api/examples/app.ts')[0].scope).toBe('example');
    expect(extractRoutes(src, 'src/server.example.ts')[0].scope).toBe('example');
  });

  it('keeps routes implemented when templates, fixtures or demo are resource names in the source tree', () => {
    const src = "app.get('/api/templates', h);";
    expect(extractRoutes(src, 'src/templates/worker.ts')[0].scope).toBe('implemented');
    expect(extractRoutes(src, 'src/routes/templates/index.ts')[0].scope).toBe('implemented');
    expect(extractRoutes(src, 'src/fixtures/routes.ts')[0].scope).toBe('implemented');
    expect(extractRoutes(src, 'packages/api/src/demo/routes.ts')[0].scope).toBe('implemented');
    expect(extractRoutes(src, 'app/samples/route.ts')[0].scope).toBe('implemented');
  });
});

// A real route must never be called "generated" because the lexer lost track of
// strings earlier in the file (#449 review). These are Hono JSX shapes.
describe('extractRoutes keeps real routes implemented after JSX and regex edge cases', () => {
  const after = (lines: string[], file = 'src/index.tsx') =>
    extractRoutes(lines.join('\n'), file).map((r) => `${r.method} ${r.path} ${r.scope}`);

  it('JSX closing tags and a template attribute', () => {
    expect(
      after([
        "app.get('/profile/:id', (c) => {",
        "  const id = c.req.param('id')",
        '  return c.html(<nav><span>Home</span><a href={`/users/${id}`}>Profile</a></nav>)',
        '})',
        "app.post('/api/users', async (c) => c.json({ ok: true }))",
        "app.delete('/api/users/:id', async (c) => c.json({ ok: true }))",
      ])
    ).toEqual(['GET /profile/:id implemented', 'POST /api/users implemented', 'DELETE /api/users/:id implemented']);
  });

  it('a self-closing JSX tag before a template attribute', () => {
    expect(
      after([
        'const nav = <div><img src={logo} /><a href={`/docs/${v}`}>Docs</a></div>',
        "app.get('/docs', h)",
        "app.get('/docs/:v', h)",
      ])
    ).toEqual(['GET /docs implemented', 'GET /docs/:v implemented']);
  });

  it('a regex holding a backtick after `)`, await, yield, void and else', () => {
    for (const lead of ['if (x) /`/.test(s)', 'await /`/.test(s)', 'yield /`/', 'void /`/', 'if (a) b(); else /`/.test(s)']) {
      expect(after([`${lead};`, "app.get('/one', h)", "app.get('/two', h)"], 'src/index.ts')).toEqual([
        'GET /one implemented',
        'GET /two implemented',
      ]);
    }
  });

  it('JSX text with a single backtick', () => {
    expect(after(['const hint = <p>Press ` to open the console</p>', "app.get('/a', h)", "app.get('/b', h)"])).toEqual([
      'GET /a implemented',
      'GET /b implemented',
    ]);
  });

  it('a template literal the file never closes', () => {
    expect(after(['const broken = `', "app.get('/a', h)"], 'src/index.ts')).toEqual(['GET /a implemented']);
  });

  it('a multi-line "template" that would hold more than one registration', () => {
    // Real generators can do this too; listing their routes is the safer mistake.
    expect(after(['const page = `', "app.get('/a', h)", "app.get('/b', h)", '`'], 'src/gen.ts')).toEqual([
      'GET /a implemented',
      'GET /b implemented',
    ]);
  });
});

describe('extractRoutes recognizes generator templates', () => {
  it('a multi-line template that holds one registration and a nested template in ${}', () => {
    // Only `${...}` handling sees the nested backticks as part of one template;
    // counting backticks alone would split it and lose the registration.
    const src = ['const page = `', '  ${header(`x`)}', "  app.get('/emitted', h)", '`;', "app.get('/real', h);"].join('\n');
    expect(extractRoutes(src, 'src/gen.ts').map((r) => `${r.path} ${r.scope}`)).toEqual([
      '/emitted generated',
      '/real implemented',
    ]);
  });

  it('after JSX closing tags, `=>` regexes and keyword regexes, which are not regex starts or are', () => {
    // `</b>` and `/>` are tags, not regexes; `=> /re/` and `await /re/` are
    // regexes. Misreading any of them swallows or invents a backtick and loses
    // the generator template below.
    const src = [
      'const el = <b>Hi</b>; const re = `a/b`;',
      'const img = <img src={x} />; const u = `/x`;',
      'const f = (s) => /`/.test(s); const g = async (s) => await /`/.test(s);',
      'const page = `',
      "  app.get('/emitted', h)",
      '`;',
    ].join('\n');
    expect(extractRoutes(src, 'src/gen.tsx').map((r) => `${r.path} ${r.scope}`)).toEqual(['/emitted generated']);
  });
});

describe('classifyPathScope', () => {
  it('reads anchored directory segments and file-name infixes, never the file stem alone', () => {
    expect(classifyPathScope('src/index.ts')).toBe('implemented');
    expect(classifyPathScope('src/examples.ts')).toBe('implemented');
    expect(classifyPathScope('templates\\a.ts')).toBe('template');
    expect(classifyPathScope('src\\templates\\a.ts')).toBe('implemented');
    expect(classifyPathScope('demo/server.ts')).toBe('example');
    expect(classifyPathScope('testdata/schema.sql')).toBe('fixture');
    expect(classifyPathScope('tests/fixtures/app.ts')).toBe('fixture');
    expect(classifyPathScope('packages/web/templates/page.ts')).toBe('template');
    expect(classifyPathScope('db/schema.template.sql')).toBe('template');
  });

  it('never reads directories outside the scan root, only the file name', () => {
    expect(classifyPathScope('../examples/schema.sql')).toBe('implemented');
    expect(classifyPathScope('../../fixtures/db/schema.sql')).toBe('implemented');
    expect(classifyPathScope('/home/me/examples/app/schema.sql')).toBe('implemented');
    expect(classifyPathScope('C:\\work\\examples\\schema.sql')).toBe('implemented');
    expect(classifyPathScope('../db/schema.example.sql')).toBe('example');
  });
});

describe('explicit schema paths outside the root', () => {
  it('are judged by file name, not by the directories above the root', () => {
    write('app/src/index.ts', "app.get('/a', h);\n");
    write('examples/schema.sql', 'CREATE TABLE outside (id TEXT PRIMARY KEY);');
    const surface = extractSurface({
      root: path.join(tmpRoot, 'app'),
      schemaPaths: [path.join(tmpRoot, 'examples', 'schema.sql')],
    });
    expect(surface.schemas.map((t) => `${t.name} ${t.scope}`)).toEqual(['outside implemented']);
  });
});

describe('ground truth on this repo (#449)', () => {
  it('finds no implemented route in packages/scaffold-core, which only emits route code', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const scaffold = path.join(repoRoot, 'packages', 'scaffold-core');
    const surface = extractSurface({ root: scaffold });
    expect(surface.routes.length).toBeGreaterThanOrEqual(17);
    expect(surface.routes.filter((r) => r.scope === 'implemented').map((r) => `${r.file}:${r.line}`)).toEqual([]);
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
    expect(md).toContain('**Implemented routes:** 1 (likely not served: 3 generated)');
    expect(md).toMatch(/`POST \/auth\/login` — src[\\/]codegen[\\/]routes\.ts:3 \(generated\)/);
    expect(md).toMatch(/`GET \/health` — src[\\/]index\.ts:1\n/);
    expect(md).toContain('### demo (example)');
  });
});
