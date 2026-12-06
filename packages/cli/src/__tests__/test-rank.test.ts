import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildGraph } from '@stackbilt/blast';
import type { FirstTestCandidate, FirstTestTier } from '../commands/test-rank';
import { extractExportedSymbols, firstTestCommand, isTestFile, rankFirstTests } from '../commands/test-rank';

const TIER_ORDER: Record<FirstTestTier, number> = { seed: 0, symbol: 1, import: 2, transitive: 3 };

function expectTierOrder(candidates: FirstTestCandidate[]): void {
  for (let i = 1; i < candidates.length; i++) {
    expect(TIER_ORDER[candidates[i].tier]).toBeGreaterThanOrEqual(TIER_ORDER[candidates[i - 1].tier]);
  }
}

describe('extractExportedSymbols', () => {
  it('collects declarations and named re-exports, not locals', () => {
    const src = `
      export function a() {}
      export async function b() {}
      export const c = 1;
      export class D {}
      export interface E {}
      export type F = string;
      export enum G { X }
      function local() {}
      export { local as h, type I };
      // export function commented() {}
    `;
    expect(extractExportedSymbols(src).sort()).toEqual(['D', 'E', 'F', 'G', 'I', 'a', 'b', 'c', 'h']);
  });
});

describe('isTestFile', () => {
  it('matches runnable test files only', () => {
    expect(isTestFile('src/__tests__/x.test.ts')).toBe(true);
    expect(isTestFile('src/x.spec.js')).toBe(true);
    expect(isTestFile('src/__tests__/fixtures/helper.ts')).toBe(false);
    expect(isTestFile('src/x.ts')).toBe(false);
  });
});

describe('rankFirstTests (fixture)', () => {
  let root: string;
  const write = (rel: string, content: string) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-test-rank-'));
    write('lib/package.json', JSON.stringify({ name: '@fx/lib' }));
    write('lib/src/core.ts', 'export function resolveThing(x: number) { return x; }\nexport const otherThing = 1;\n');
    write('lib/src/barrel.ts', "export { resolveThing, otherThing } from './core';\n");
    write('lib/src/index.ts', "export * from './barrel';\n");
    write('lib/src/consumer.ts', "import { resolveThing } from './core';\nexport const useIt = () => resolveThing(1);\n");
    write('lib/src/lonely.ts', 'export const lonely = 1;\n');
    write('lib/src/far.ts', 'export const far = 1;\n');
    write('lib/src/farUser.ts', "import { far } from './far';\nexport const farUser = far;\n");
    write('lib/src/other.ts', 'export function resolveThing() { return 0; }\n');

    // Symbol evidence through a re-export: must outrank the direct importer.
    write(
      'lib/src/__tests__/barrel.test.ts',
      "import { resolveThing } from '../barrel';\nresolveThing(1);\nresolveThing(2);\nresolveThing(3);\n",
    );
    // Direct importer that uses none of the exported symbols.
    write('lib/src/__tests__/core.test.ts', "import '../core';\nit('loads', () => {});\n");
    // Aliased and namespace imports.
    write('lib/src/__tests__/alias.test.ts', "import { resolveThing as rt } from '../core';\nrt(1);\n");
    write('lib/src/__tests__/ns.test.ts', "import * as core from '../core';\ncore.otherThing;\n");
    // Bare import of the seed's package.
    write('app/src/__tests__/pkg.test.ts', "import { resolveThing } from '@fx/lib';\nresolveThing(1);\nresolveThing(2);\n");
    // Same name, unrelated module: no evidence.
    write('lib/src/__tests__/collision.test.ts', "import { resolveThing } from '../other';\nresolveThing();\n");
    // Transitive-only tests (through consumer.ts).
    for (let i = 1; i <= 5; i++) {
      write(`lib/src/__tests__/t${i}.test.ts`, "import { useIt } from '../consumer';\nuseIt();\n");
    }
    write('lib/src/__tests__/far.test.ts', "import { farUser } from '../farUser';\nfarUser;\n");
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('ranks symbol evidence first, then direct imports, then capped transitive', () => {
    const r = rankFirstTests(root, ['lib/src/core.ts']);
    const files = r.candidates.map((c) => c.file);
    expect(files.slice(0, 4)).toEqual([
      'lib/src/__tests__/barrel.test.ts',
      'app/src/__tests__/pkg.test.ts',
      'lib/src/__tests__/alias.test.ts',
      'lib/src/__tests__/ns.test.ts',
    ]);
    expect(r.candidates[0]).toMatchObject({
      rank: 1,
      tier: 'symbol',
      reason: 'calls resolveThing (4)',
      refs: { resolveThing: 4 },
      depth: 2,
      command: 'pnpm exec vitest run lib/src/__tests__/barrel.test.ts',
    });
    expect(r.candidates[3].reason).toBe('references otherThing (1)');
    expect(r.candidates[4]).toMatchObject({ file: 'lib/src/__tests__/core.test.ts', tier: 'import', depth: 1 });
    expect(files).not.toContain('lib/src/__tests__/collision.test.ts');
    expect(files).not.toContain('lib/src/__tests__/far.test.ts');

    const transitive = r.candidates.filter((c) => c.tier === 'transitive');
    expect(transitive).toHaveLength(3);
    expect(transitive[0].reason).toBe('reaches core.ts only transitively (depth 2)');
    expect(r.collapsed).toEqual({ count: 2, maxDepth: 3, note: '2 more transitive candidates at depth <= 3; expand on request' });
    expect(r.unknown).toBeNull();
    expectTierOrder(r.candidates);
    expect(r.candidates.map((c) => c.rank)).toEqual(r.candidates.map((_, i) => i + 1));
  });

  it('restricts symbol evidence to requested symbols', () => {
    const r = rankFirstTests(root, ['lib/src/core.ts'], { symbols: ['otherThing'] });
    expect(r.symbols).toEqual(['otherThing']);
    expect(r.candidates[0]).toMatchObject({ file: 'lib/src/__tests__/ns.test.ts', tier: 'symbol' });
    // Without its symbol counted, the re-export test falls back to import distance.
    expect(r.candidates.find((c) => c.file === 'lib/src/__tests__/barrel.test.ts')?.tier).toBe('transitive');
    expect(r.candidates.find((c) => c.file === 'lib/src/__tests__/alias.test.ts')?.tier).toBe('import');
  });

  it('returns explicit unknown when evidence runs out', () => {
    const none = rankFirstTests(root, ['lib/src/lonely.ts']);
    expect(none.candidates).toEqual([]);
    expect(none.unknown).toBe('no test references or imports lonely.ts; evidence ran out');

    const onlyTransitive = rankFirstTests(root, ['lib/src/far.ts']);
    expect(onlyTransitive.candidates.map((c) => c.tier)).toEqual(['transitive']);
    expect(onlyTransitive.unknown).toBe('no test references or imports far.ts directly; only transitive candidates');

    expect(rankFirstTests(root, ['lib/src/missing.ts']).unknown).toBe('seed file not found');
  });

  it('puts a changed test file first', () => {
    const r = rankFirstTests(root, ['lib/src/__tests__/core.test.ts']);
    expect(r.candidates[0]).toMatchObject({ file: 'lib/src/__tests__/core.test.ts', tier: 'seed', rank: 1 });
  });

  it('accepts a prebuilt graph', () => {
    const graph = buildGraph(root);
    expect(rankFirstTests(root, ['lib/src/core.ts'], { graph }).candidates[0].file).toBe('lib/src/__tests__/barrel.test.ts');
  });
});

describe('firstTestCommand quoting (#448 review of PR #470)', () => {
  it('prints a path of safe characters as is', () => {
    expect(firstTestCommand('packages/adf/src/__tests__/bundler.test.ts')).toBe('pnpm exec vitest run packages/adf/src/__tests__/bundler.test.ts');
  });

  it('keeps a path with a space one argument, in quotes bash, PowerShell and cmd read alike', () => {
    expect(firstTestCommand('src/a b.test.ts')).toBe('pnpm exec vitest run "src/a b.test.ts"');
    expect(firstTestCommand('src/a,b @c.test.ts')).toBe('pnpm exec vitest run "src/a,b @c.test.ts"');
  });

  it('double-quotes brackets and braces, and leaves a - inside the path bare, which every shell reads alike', () => {
    for (const name of ['src/[id].test.ts', 'src/[...slug]/page.test.ts', 'src/x{a,b}.test.ts']) {
      expect(firstTestCommand(name), name).toBe(`pnpm exec vitest run "${name}"`);
    }
    expect(firstTestCommand('src/-x.y.test.ts')).toBe('pnpm exec vitest run src/-x.y.test.ts');
  });

  it('gives no command for a name some shell or the test runner would read specially', () => {
    const curly = (code: number) => String.fromCharCode(code);
    for (const name of [
      'src/a b;echo PWNED $(whoami).test.ts',
      `src/x${curly(0x201d)};echo PWNED;#.test.ts`, // PowerShell reads curly quotes as quotes
      `src/a$${curly(0x2018)};echo PWNED;${curly(0x2019)}.test.ts`,
      'src/x&whoami&.test.ts', // a .cmd shim started from PowerShell drops the quotes
      'src/%USERNAME%.test.ts', // cmd expands it even inside quotes
      "src/it's.test.ts",
      'src/a\nb.test.ts',
      'src/x(y).test.ts', // a .cmd shim's IF block reads the ) once PowerShell drops the quotes
      'src/a!b.test.ts',
      `src/a${curly(0x202e)}b.test.ts`, // bidi override: the line would not show the real name
      `src/x${curly(0x200b)}y.test.ts`, // zero-width space
      `src/x${curly(0x2028)}.test.ts`,
      '-x.test.ts', // vitest would read it as an option
      // Non-ASCII: a BOM-less .ps1 reads its bytes as cp1252, and cmd at 65001 misreads a UTF-8 .cmd file.
      `src/Jos${curly(0xe9)}.test.ts`,
      `src/${curly(0x414)}.test.ts`,
      `src/ echo PWNED x ${curly(0x65e5).repeat(13)}.test.ts`,
      `src/e${curly(0x301)}.test.ts`,
      `src/${curly(0xff21)}.test.ts`,
    ]) {
      expect(firstTestCommand(name), name).toBeNull();
    }
  });

  it('says on the candidate why it has no command, and only then', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-test-rank-quote-'));
    try {
      const evil = 'src/a b;echo PWNED $(whoami).test.ts';
      fs.mkdirSync(path.join(root, 'src'));
      fs.writeFileSync(path.join(root, 'src/app.ts'), 'export function greet() { return 1; }\n');
      fs.writeFileSync(path.join(root, evil), "import { greet } from './app';\ngreet();\n");
      fs.writeFileSync(path.join(root, 'src/a b.test.ts'), "import { greet } from './app';\ngreet();\n");
      const byFile = new Map(rankFirstTests(root, ['src/app.ts']).candidates.map(c => [c.file, c]));
      expect(byFile.get(evil)).toMatchObject({
        command: null,
        commandNote: 'Not shown as a command: the file name has characters some shells or the test runner read specially.',
      });
      expect(byFile.get('src/a b.test.ts')?.command).toBe('pnpm exec vitest run "src/a b.test.ts"');
      expect(byFile.get('src/a b.test.ts')).not.toHaveProperty('commandNote');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('shows a seed file name with shell syntax or a bidi override in a reason as plain ASCII, not raw', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-test-rank-seed-'));
    try {
      const seed = `x$(echo PWNED)${String.fromCharCode(0x202e)}y.ts`;
      const shown = '"x\\u0024\\u0028echo PWNED\\u0029\\u202ey.ts"';
      fs.mkdirSync(path.join(root, 'src'));
      fs.writeFileSync(path.join(root, 'src', seed), 'export const $odd = 1;\nexport const plain = 2;\n');
      fs.writeFileSync(path.join(root, 'src/lonely.test.ts'), 'export {};\n');
      expect(rankFirstTests(root, [`src/${seed}`]).unknown).toBe(`no test references or imports ${shown}; evidence ran out`);
      fs.writeFileSync(path.join(root, 'src/side.test.ts'), `import './${seed.replace('.ts', '')}';\n`);
      fs.writeFileSync(path.join(root, 'src/sym.test.ts'), `import { $odd, plain } from './${seed.replace('.ts', '')}';\n$odd; plain;\n`);
      const byFile = new Map(rankFirstTests(root, [`src/${seed}`]).candidates.map(c => [c.file, c]));
      expect(byFile.get('src/side.test.ts')?.reason).toBe(`imports ${shown} directly but none of its exported symbols`);
      // A symbol name with `$` is shown the same way; a plain one as is.
      expect(byFile.get('src/sym.test.ts')?.reason).toMatch(/^(calls|references) ("\\u0024odd" \(2\), plain \(2\)|plain \(2\), "\\u0024odd" \(2\))$/);
      for (const c of byFile.values()) expect(c.reason).toMatch(/^[ -~]*$/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('rankFirstTests (this repo)', () => {
  const repoRoot = path.resolve(__dirname, '../../../..');
  const graph = buildGraph(repoRoot);

  it('ranks bundler.test.ts first for packages/adf/src/manifest.ts (#444)', () => {
    const start = Date.now();
    const r = rankFirstTests(repoRoot, ['packages/adf/src/manifest.ts'], { graph });
    const elapsed = Date.now() - start;
    expect(r.candidates[0].file).toBe('packages/adf/src/__tests__/bundler.test.ts');
    expect(r.candidates[0].tier).toBe('symbol');
    expect(r.candidates[0].reason).toMatch(/resolveModules \(7\)/);
    expect(r.candidates[0].command).toBe('pnpm exec vitest run packages/adf/src/__tests__/bundler.test.ts');
    expect(r.unknown).toBeNull();
    expectTierOrder(r.candidates);
    // Ranking over a prebuilt graph is a file scan, not a rebuild.
    expect(elapsed).toBeLessThan(1000);
  });

  it.runIf(process.platform === 'win32')('finds the same tests for a lowercase drive letter seed (#467)', () => {
    const seed = path.join(repoRoot, 'packages', 'adf', 'src', 'manifest.ts');
    const lower = seed.charAt(0).toLowerCase() + seed.slice(1);
    const upper = seed.charAt(0).toUpperCase() + seed.slice(1);
    const forward = lower.replace(/\\/g, '/');
    const expected = rankFirstTests(repoRoot, ['packages/adf/src/manifest.ts'], { graph });
    for (const spelling of [lower, upper, forward]) {
      const r = rankFirstTests(repoRoot, [spelling], { graph });
      expect(r.unknown, spelling).toBeNull();
      expect(r.seeds, spelling).toEqual(['packages/adf/src/manifest.ts']);
      expect(r.candidates.map((c) => c.file), spelling).toEqual(expected.candidates.map((c) => c.file));
    }
  });

  it('gives "calls resolveModules (7)" when asked about that symbol', () => {
    const r = rankFirstTests(repoRoot, ['packages/adf/src/manifest.ts'], { graph, symbols: ['resolveModules'] });
    expect(r.candidates[0]).toMatchObject({
      file: 'packages/adf/src/__tests__/bundler.test.ts',
      reason: 'calls resolveModules (7)',
    });
    expectTierOrder(r.candidates);
  });
});
