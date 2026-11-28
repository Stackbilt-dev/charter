import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTRACT_GUIDANCE,
  commandWordsFor,
  detectContractPins,
  detectSurfaces,
  extractImports,
  invokesCliCommand,
  isContractTestPath,
  summarizeContractPins,
} from '../commands/contract-pins';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const tempDirs: string[] = [];

function makeRepo(files: Record<string, string>): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-contract-pins-'));
  tempDirs.push(tmp);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return tmp;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('detectContractPins on this repo', () => {
  it('pins adf-evidence.ts by evidence-contracts.test.ts with exit-code and JSON surfaces', () => {
    const [pin] = detectContractPins(REPO_ROOT, ['packages/cli/src/commands/adf-evidence.ts']);
    expect(pin.pinned).toBe(true);
    expect(pin.by).toContain('packages/cli/src/__tests__/integration/evidence-contracts.test.ts');
    expect(pin.surfaces).toEqual(expect.arrayContaining(['exit codes', '--format json']));
    expect(pin.guidance).toBe('breaking = major + migration note; additive = minor');
    expect(pin.evidence).toContainEqual({
      test: 'packages/cli/src/__tests__/integration/evidence-contracts.test.ts',
      kind: 'import',
      detail: '../../commands/adf-evidence',
    });
  });

  it('accepts an absolute path and reports it repo-relative', () => {
    const abs = path.join(REPO_ROOT, 'packages', 'cli', 'src', 'commands', 'adf-evidence.ts');
    const [pin] = detectContractPins(REPO_ROOT, [abs]);
    expect(pin.file).toBe('packages/cli/src/commands/adf-evidence.ts');
    expect(pin.pinned).toBe(true);
  });

  it('does not pin a command only mentioned in an expected hint string', () => {
    const [metrics, adf] = detectContractPins(REPO_ROOT, [
      'packages/cli/src/commands/adf-metrics.ts',
      'packages/cli/src/commands/adf.ts',
    ]);
    expect(metrics.pinned).toBe(false);
    expect(adf.pinned).toBe(false);
  });

  it('reports a command no contract test exercises as not pinned', () => {
    const [pin] = detectContractPins(REPO_ROOT, ['packages/cli/src/commands/why.ts']);
    expect(pin.pinned).toBe(false);
    expect(pin.by).toEqual([]);
    expect(pin.surfaces).toEqual([]);
    expect(pin.guidance).toBe(CONTRACT_GUIDANCE.notPinned);
  });
});

describe('detectContractPins on fixtures', () => {
  it('returns unknown, never a guess, in a repo with no contract-test convention', () => {
    const root = makeRepo({
      'src/commands/run.ts': 'export function run() { return 0; }\n',
      'src/__tests__/run.test.ts': "import { run } from '../commands/run';\nexpect(run()).toBe(0);\n",
    });
    const [pin] = detectContractPins(root, ['src/commands/run.ts']);
    expect(pin.pinned).toBe('unknown');
    expect(pin.by).toEqual([]);
    expect(pin.guidance).toBe(CONTRACT_GUIDANCE.unknown);
  });

  it('pins a command invoked through the CLI binary and reads surfaces from assertions', () => {
    const root = makeRepo({
      'src/commands/foo-bar.ts': 'export const x = 1;\n',
      'src/commands/other.ts': 'export const y = 1;\n',
      'test/cli.contract.test.ts': [
        "const CLI_BIN = path.resolve(__dirname, '../dist/bin.js');",
        "const r = spawnSync('node', [CLI_BIN, 'foo', 'bar', '--format', 'json'], { encoding: 'utf-8' });",
        'expect(r.status).toBe(1);',
        'const out = JSON.parse(r.stdout);',
      ].join('\n'),
    });
    const [pinned, other] = detectContractPins(root, ['src/commands/foo-bar.ts', 'src/commands/other.ts']);
    expect(pinned.pinned).toBe(true);
    expect(pinned.by).toEqual(['test/cli.contract.test.ts']);
    expect(pinned.evidence).toEqual([{ test: 'test/cli.contract.test.ts', kind: 'cli', detail: 'foo bar' }]);
    expect(pinned.surfaces).toEqual(['exit codes', '--format json']);
    expect(other.pinned).toBe(false);
  });

  it('counts tests under a contracts/ directory and ignores type-only imports', () => {
    const root = makeRepo({
      'src/lib/types.ts': 'export interface T { a: number }\n',
      'src/lib/impl.ts': 'export function impl() {}\n',
      'tests/contracts/api.spec.ts': [
        "import type { T } from '../../src/lib/types';",
        "import { impl } from '../../src/lib/impl.js';",
        'impl();',
      ].join('\n'),
    });
    const [types, impl] = detectContractPins(root, ['src/lib/types.ts', 'src/lib/impl.ts']);
    expect(types.pinned).toBe(false);
    expect(impl.pinned).toBe(true);
    expect(impl.by).toEqual(['tests/contracts/api.spec.ts']);
    expect(impl.surfaces).toEqual([]);
  });

  it('does not treat non-test *.contract.ts files as a convention', () => {
    const root = makeRepo({
      'src/commands/setup.contract.ts': 'export const schema = {};\n',
      'src/commands/setup.ts': "import { schema } from './setup.contract';\n",
    });
    const [pin] = detectContractPins(root, ['src/commands/setup.ts']);
    expect(pin.pinned).toBe('unknown');
  });

  it('returns unknown for a file outside the root', () => {
    const root = makeRepo({ 'a.contract.test.ts': '' });
    const [pin] = detectContractPins(root, [path.join(os.tmpdir(), 'elsewhere.ts')]);
    expect(pin.pinned).toBe('unknown');
    expect(pin.guidance).toBe(CONTRACT_GUIDANCE.outsideRoot);
  });
});

describe('contract-pins helpers', () => {
  it('recognises the *contract* test convention', () => {
    expect(isContractTestPath('packages/cli/src/__tests__/integration/evidence-contracts.test.ts')).toBe(true);
    expect(isContractTestPath('tests/contracts/a.spec.js')).toBe(true);
    expect(isContractTestPath('packages/cli/src/commands/setup.contract.ts')).toBe(false);
    expect(isContractTestPath('packages/cli/src/__tests__/doctor.test.ts')).toBe(false);
    expect(isContractTestPath('node_modules/x/contract.test.js')).toBe(false);
  });

  it('derives command words only for files under commands/', () => {
    expect(commandWordsFor('packages/cli/src/commands/adf-evidence.ts')).toEqual(['adf', 'evidence']);
    expect(commandWordsFor('packages/cli/src/commands/doctor.ts')).toEqual(['doctor']);
    expect(commandWordsFor('packages/cli/src/index.ts')).toBeNull();
  });

  it('matches CLI invocations by whole command words', () => {
    expect(invokesCliCommand("[CLI_BIN, 'adf', 'evidence', '--ci']", ['adf', 'evidence'])).toBe(true);
    expect(invokesCliCommand("execSync('charter adf evidence --ci')", ['adf', 'evidence'])).toBe(true);
    expect(invokesCliCommand("[CLI_BIN, 'adf', 'evidence-x']", ['adf', 'evidence'])).toBe(false);
    expect(invokesCliCommand("const args = ['adf', 'evidence'];", ['adf', 'evidence'])).toBe(false);
    // An expected hint string mentions the command but does not run it.
    expect(invokesCliCommand("toContain('charter adf metrics recalibrate --dry-run')", ['adf', 'metrics'])).toBe(false);
  });

  it('separates value and type-only imports', () => {
    const refs = extractImports("import type { A } from './a';\nimport { B } from './b';\nconst c = require('./c');\n");
    expect(refs).toEqual([
      { specifier: './a', typeOnly: true },
      { specifier: './b', typeOnly: false },
      { specifier: './c', typeOnly: false },
    ]);
  });

  it('does not let a semicolon-free `export type` swallow a later value import (#467)', () => {
    expect(extractImports("export type Foo = {\n  a: number\n}\nimport { x } from './x'\n"))
      .toEqual([{ specifier: './x', typeOnly: false }]);
    expect(extractImports("export type { A }\nimport { x } from './x'\n"))
      .toEqual([{ specifier: './x', typeOnly: false }]);
    expect(extractImports("import type Foo from './foo'\nexport * from './all'\nimport D, { e as f } from './d'\nexport type { T } from './t'\n"))
      .toEqual([
        { specifier: './foo', typeOnly: true },
        { specifier: './all', typeOnly: false },
        { specifier: './d', typeOnly: false },
        { specifier: './t', typeOnly: true },
      ]);
  });

  it('pins a file whose only value import follows a semicolon-free export type (#467)', () => {
    const root = makeRepo({
      'src/x.ts': 'export const x = 1\n',
      'src/__tests__/x.contract.test.ts': "export type Foo = {\n  a: number\n}\nimport { x } from '../x'\nexpect(x).toBe(1)\n",
    });
    const [pin] = detectContractPins(root, ['src/x.ts']);
    expect(pin.pinned).toBe(true);
    expect(pin.by).toEqual(['src/__tests__/x.contract.test.ts']);
  });

  it('needs JSON.parse before claiming a --format json surface', () => {
    expect(detectSurfaces("const o = { format: 'json' };")).toEqual([]);
    expect(detectSurfaces("const o = { format: 'json' }; JSON.parse(raw); expect(exitCode).toBe(0);"))
      .toEqual(['exit codes', '--format json']);
  });

  it('summarizes several files into one answer', () => {
    const base = { by: [], surfaces: [], guidance: '', evidence: [] };
    const pinned = { ...base, file: 'a', pinned: true as const, by: ['t'], surfaces: ['exit codes'] };
    const notPinned = { ...base, file: 'b', pinned: false as const };
    const unknown = { ...base, file: 'c', pinned: 'unknown' as const, guidance: CONTRACT_GUIDANCE.unknown };
    expect(summarizeContractPins([pinned, notPinned]).pinned).toBe(true);
    expect(summarizeContractPins([pinned, notPinned]).by).toEqual(['t']);
    expect(summarizeContractPins([notPinned]).pinned).toBe(false);
    expect(summarizeContractPins([notPinned, unknown]).pinned).toBe('unknown');
    expect(summarizeContractPins([]).pinned).toBe('unknown');
  });
});
