/**
 * On Windows, touching `\\host\share` or `//host/share` contacts that host. A network path in the
 * committed files below must not make Charter do that (a committed symlink to a share is not covered).
 * Lookups are stubbed, so a regression fails here without contacting anything. CI runs on Linux, where
 * only the `//` form is a network path, so each guard is also tested with that form where it can be.
 */
import fsModule from 'node:fs';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf, parseManifest } from '@stackbilt/adf';
import { run } from '../index';
import { computeProjectState } from '../commands/project-state';
import { isNetworkPath } from '../untrusted-path';

const PATCHED = ['existsSync', 'statSync', 'lstatSync', 'readdirSync', 'readFileSync', 'realpathSync', 'openSync'] as const;
const originalCwd = process.cwd();
const originals = new Map<string, unknown>();
let tmp: string;
let contacted: string[];

/** The host as the first thing in a path, so `<repo>/.ai/host.invalid/x` does not count. */
const onHost = (p: unknown): boolean => /^[\\/]+host\.invalid/.test(String(p));

function stubLookups(): void {
  const target = fsModule as unknown as Record<string, any>;
  for (const name of PATCHED) {
    const original = target[name];
    originals.set(name, original);
    const guard = (real: (...args: unknown[]) => unknown) => (p: unknown, ...rest: unknown[]) => {
      if (!onHost(p)) return real(p, ...rest);
      contacted.push(`${name} ${String(p)}`);
      if (name === 'existsSync') return false;
      throw Object.assign(new Error('stubbed'), { code: 'ENOENT' });
    };
    target[name] = guard(original);
    if (original.native) target[name].native = guard(original.native);
  }
  syncBuiltinESMExports();
}

function restoreLookups(): void {
  for (const [name, original] of originals) (fsModule as unknown as Record<string, unknown>)[name] = original;
  originals.clear();
  syncBuiltinESMExports();
}

const git = (...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: tmp, stdio: 'ignore' });
};
const write = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
  fs.writeFileSync(path.join(tmp, file), text);
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-network-paths-')));
  process.chdir(tmp);
  contacted = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const ai = ['🎯 ROLE: x', '', '📋 RULES:', '  - [load-bearing] a rule', ''];
  write('.ai/core.adf', ['ADF: 0.1', ...ai, '📊 METRICS:', '  own_loc: 1 / 100 [lines]', '  net_loc: 1 / 100 [lines]', ''].join('\n'));
  write('.ai/manifest.adf', [
    'ADF: 0.1', '🎯 ROLE: x', '',
    '📦 DEFAULT_LOAD:', '  - core.adf', '  - //host.invalid/s/default.adf', '',
    '📂 ON_DEMAND:', '  - //host.invalid/s/demand.adf (Triggers on: own)', '',
    '📊 METRICS:', '  OWN_LOC: src/own.ts', '  NET_LOC: //host.invalid/s/net.ts', '',
  ].join('\n'));
  write('src/own.ts', "import a from '\\\\host.invalid\\s\\a';\nexport const own = a;\n");
  write('package.json', JSON.stringify({ name: 'x', type: 'module', devDependencies: { typescript: '5' }, workspaces: ['//host.invalid/s/*'] }));
  write('tsconfig.json', JSON.stringify({
    extends: '\\\\host.invalid\\s\\tsconfig.json',
    compilerOptions: { baseUrl: '\\\\host.invalid\\s', paths: { '@x/*': ['\\\\host.invalid\\s\\*'] } },
  }));
  write('.charter/config.json', JSON.stringify({ ontology: { registry: '//host.invalid/s/registry.yaml' } }));
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  stubLookups();
});

afterEach(() => {
  restoreLookups();
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('network paths in committed files', () => {
  it.each([
    [['score']],
    [['doctor']],
    [['setup', '--detect-only']],
    [['context']],
    [['blast', 'src/own.ts']],
    [['adf', 'evidence', '--auto-measure']],
    [['adf', 'bundle', '--task', 'own']],
    [['adf', 'context', '--files', 'src/own.ts']],
    [['adf', 'context', '--files', 'src/own.ts', '--bundle']],
    [['adf', 'metrics', 'recalibrate', '--headroom', '10', '--reason', 'x', '--dry-run']],
    [['adf', 'populate', '--dry-run']],
    [['validate', '--policy', 'typed-data-access']],
  ])('charter %j looks up none of them', async args => {
    // Some of these fail, as a missing module or registry should; only the lookups matter here.
    await run(args).catch(() => undefined);
    expect(contacted).toEqual([]);
  }, 30_000);

  it('the ontology check names the setting and says how to use a network registry anyway', async () => {
    await expect(run(['validate', '--policy', 'typed-data-access'])).rejects.toThrow(/ontology\.registry .* is a network path .*--registry/);
    await run(['validate', '--policy', 'typed-data-access', '--registry', '//host.invalid/s/mine.yaml']).catch(() => undefined);
    expect(contacted.some(c => c.includes('mine.yaml'))).toBe(true);
  }, 30_000);

  const stdoutJson = (): any => JSON.parse(String(vi.mocked(console.log).mock.calls[0][0]));
  const stderr = (): string => vi.mocked(console.error).mock.calls.flat().join('\n');

  it('adf evidence still measures local sources, and reports the network one as not read', async () => {
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  - //host.invalid/s/default.adf\n', ''));
    expect(await run(['adf', 'evidence', '--auto-measure', '--format', 'json'])).toBe(0);
    expect(stdoutJson().autoMeasured).toEqual([
      { metric: 'net_loc', path: '//host.invalid/s/net.ts', lines: null, error: 'network path, not read' },
      { metric: 'own_loc', path: 'src/own.ts', lines: 3 },
    ]);
    expect(stderr()).toContain('NET_LOC is a network path');
    expect(contacted).toEqual([]);
  }, 30_000);

  it('adf evidence --ci does not pass a gate it could not measure', async () => {
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  - //host.invalid/s/default.adf\n', ''));
    await expect(run(['adf', 'evidence', '--auto-measure', '--ci'])).rejects.toMatchObject({
      exitCode: 2,
      message: expect.stringMatching(/^Cannot measure net_loc: its METRICS source is a network path \(\/\/host\.invalid\/s\/net\.ts\)/),
    });
    expect(contacted).toEqual([]);
  }, 30_000);

  it('adf evidence --ci does not take an inherited property such as constructor as a measured value', async () => {
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8')
      .replace('  - //host.invalid/s/default.adf\n', '').replace('NET_LOC:', 'CONSTRUCTOR:'));
    write('.ai/core.adf', fs.readFileSync('.ai/core.adf', 'utf8').replace('net_loc:', 'constructor:'));
    await expect(run(['adf', 'evidence', '--auto-measure', '--ci'])).rejects.toMatchObject({
      exitCode: 2,
      message: expect.stringMatching(/^Cannot measure constructor:/),
    });
    expect(contacted).toEqual([]);
  }, 30_000);

  it('adf evidence --ci still passes when --context supplies the value, or no loaded constraint checks it', async () => {
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  - //host.invalid/s/default.adf\n', ''));
    expect(await run(['adf', 'evidence', '--auto-measure', '--ci', '--context', '{"net_loc": 5}'])).toBe(0);
    write('.ai/core.adf', fs.readFileSync('.ai/core.adf', 'utf8').replace('  net_loc: 1 / 100 [lines]\n', ''));
    expect(await run(['adf', 'evidence', '--auto-measure', '--ci'])).toBe(0);
    expect(contacted).toEqual([]);
  }, 30_000);

  it('the repair for a failing metric says its source is a network path', async () => {
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  - //host.invalid/s/default.adf\n', ''));
    write('.ai/core.adf', fs.readFileSync('.ai/core.adf', 'utf8').replace('net_loc: 1 / 100', 'net_loc: 500 / 100'));
    await run(['adf', 'evidence', '--auto-measure', '--format', 'json']);
    const item = stdoutJson().gateRepair.items.find((i: { metrics: Array<{ metric: string }> }) => i.metrics[0].metric === 'net_loc');
    expect(item).toMatchObject({ unmeasuredFile: '//host.invalid/s/net.ts', repair: expect.stringContaining('is a network path, which Charter does not read') });
    expect(contacted).toEqual([]);
  }, 30_000);

  it('adf metrics recalibrate warns about a network source, and says so when every source is one', async () => {
    await run(['adf', 'metrics', 'recalibrate', '--headroom', '10', '--reason', 'x', '--dry-run']);
    expect(stderr()).toContain('METRICS source NET_LOC is a network path');
    write('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  OWN_LOC: src/own.ts\n', ''));
    await expect(run(['adf', 'metrics', 'recalibrate', '--headroom', '10', '--reason', 'x', '--dry-run']))
      .rejects.toThrow('Every METRICS source in manifest.adf is a network path');
    expect(contacted).toEqual([]);
  }, 30_000);

  it('adf populate does not follow a // extends', async () => {
    write('tsconfig.json', JSON.stringify({ extends: '//host.invalid/s/tsconfig.json' }));
    await run(['adf', 'populate', '--dry-run']).catch(() => undefined);
    expect(contacted).toEqual([]);
  }, 30_000);
});

describe('computeProjectState', () => {
  it('says why a network METRICS source was not measured', () => {
    const manifest = parseManifest(parseAdf('ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nMETRICS:\n  NET_LOC: //host.invalid/s/net.ts\n'));
    const state = computeProjectState('.ai', manifest);
    expect(state.metrics.find(m => m.metric === 'net_loc')).toMatchObject({
      measured: false,
      note: 'static value, not measured (//host.invalid/s/net.ts: network path, not read)',
    });
    expect(contacted).toEqual([]);
  });
});

describe('isNetworkPath', () => {
  it.each(['\\\\host\\s', '//host/s', '\\/host/s', '/\\host\\s', '\\\\?\\UNC\\host\\s'])('%j is one', p => {
    expect(isNetworkPath(p)).toBe(true);
  });
  it.each(['src/a.ts', './a', '../a', '/abs/a', 'C:\\a', 'C:/a', '\\a', 'a//b', ''])('%j is not', p => {
    expect(isNetworkPath(p)).toBe(false);
  });
});
