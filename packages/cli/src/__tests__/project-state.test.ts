import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseAdf, parseManifest } from '@stackbilt/adf';
import { computeProjectState, formatProjectState } from '../commands/project-state';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function lines(n: number): string {
  return Array.from({ length: n }, (_, i) => `line_${i}`).join('\n') + '\n';
}

/**
 * The #441 reproduction: core.adf declares `bundler_loc: 129 / 144` (a stale,
 * in-ceiling static value) while the METRICS source actually has `srcLines`
 * lines (+1 for the trailing newline, the gate's convention).
 */
function setupRepo(srcLines: number): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-project-state-test-'));
  tempDirs.push(tmp);
  fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), `ADF: 0.1
DEFAULT_LOAD:
  - core.adf

ON_DEMAND:
  - api.adf (Triggers on: api)

METRICS:
  BUNDLER_LOC: src/bundler.ts
  GONE_LOC: src/gone.ts
`);
  fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), `ADF: 0.1
METRICS:
  bundler_loc: 129 / 144 [lines]
  gone_loc: 3 / 50 [lines]
  coverage_gap: 2 / 10 [pct]
`);
  fs.writeFileSync(path.join(tmp, '.ai', 'api.adf'), 'ADF: 0.1\nSTATE:\n  CURRENT: testing\n');
  fs.writeFileSync(path.join(tmp, 'src', 'bundler.ts'), lines(srcLines));
  return tmp;
}

function stateFor(tmp: string) {
  const aiDir = path.join(tmp, '.ai');
  const manifest = parseManifest(parseAdf(fs.readFileSync(path.join(aiDir, 'manifest.adf'), 'utf-8')));
  return computeProjectState(aiDir, manifest);
}

describe('computeProjectState (#441)', () => {
  it('an unreadable METRICS source keeps its own error, not the evidence command wording (#448)', () => {
    const tmp = setupRepo(10);
    fs.rmSync(path.join(tmp, 'src', 'bundler.ts'));
    fs.mkdirSync(path.join(tmp, 'src', 'bundler.ts'));
    let message = '';
    try {
      stateFor(tmp);
    } catch (err) {
      message = (err as Error).message;
    }
    // This caller passes absolute paths, so that wording would print one.
    expect(message).toMatch(/^EISDIR/);
    expect(message).not.toContain(tmp);
  });

  it('reports a METRICS source over its ceiling as failing with the measured value', () => {
    const state = stateFor(setupRepo(148)); // 149 counted lines > 144

    expect(state.allPassing).toBe(false);
    expect(state.failCount).toBe(1);
    const bundler = state.metrics.find((m) => m.metric === 'bundler_loc');
    expect(bundler).toMatchObject({
      module: 'core.adf', value: 149, ceiling: 144, status: 'fail', measured: true, source: 'src/bundler.ts',
    });

    const text = formatProjectState(state);
    expect(text).not.toContain('All constraints pass');
    expect(text).toContain('### core.adf — 1 issue(s)');
    expect(text).toContain('- [FAIL] bundler_loc: 149 / 144 [lines] -- FAIL (measured)');
  });

  it('still passes when the measured source is within its ceiling', () => {
    const state = stateFor(setupRepo(99)); // 100 counted lines

    expect(state.allPassing).toBe(true);
    expect(state.modules).toEqual([]);
    expect(state.metrics.find((m) => m.metric === 'bundler_loc')).toMatchObject({
      value: 100, ceiling: 144, status: 'pass', measured: true,
    });
    const text = formatProjectState(state);
    expect(text.startsWith('## Project State\n\nAll constraints pass — no violations detected.')).toBe(true);
    expect(text).toContain('- bundler_loc: 100 / 144 measured from src/bundler.ts [PASS]');
  });

  it('labels values it cannot measure as static and sets measured: false', () => {
    const state = stateFor(setupRepo(10));

    expect(state.measured).toBe(false);
    expect(state.metrics.find((m) => m.metric === 'gone_loc')).toMatchObject({
      value: 3, measured: false, source: 'src/gone.ts',
      note: 'static value, not measured (src/gone.ts: file not found)',
    });
    expect(state.metrics.find((m) => m.metric === 'coverage_gap')).toMatchObject({
      value: 2, measured: false, note: 'static value, not measured (no METRICS source in manifest)',
    });
    const text = formatProjectState(state);
    expect(text).toContain('measured: false');
    expect(text).toContain('- coverage_gap: 2 / 10 static value, not measured (no METRICS source in manifest) [PASS]');
  });

  it('sets measured: true when every metric value is measured live', () => {
    const tmp = setupRepo(10);
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), 'ADF: 0.1\nMETRICS:\n  bundler_loc: 129 / 144 [lines]\n');
    const state = stateFor(tmp);
    expect(state.measured).toBe(true);
    expect(formatProjectState(state)).toContain('measured: true');
  });

  it('getProjectState over MCP reports the failing measured constraint', { timeout: 30000 }, async () => {
    const tmp = setupRepo(148);
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-project-state-cwd-'));
    tempDirs.push(elsewhere);
    const client = new Client({ name: 'charter-project-state-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(__dirname, '../../dist/bin.js'), 'serve', '--ai-dir', path.join(tmp, '.ai'), '--format', 'json'],
      cwd: elsewhere, // METRICS paths resolve against the .ai/ parent, not the server cwd
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: 'getProjectState', arguments: {} });
      expect(result.isError).not.toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain('- [FAIL] bundler_loc: 149 / 144 [lines] -- FAIL (measured)');
      expect(content[0].text).not.toContain('All constraints pass');
      expect(result.structuredContent).toMatchObject({ allPassing: false, failCount: 1, measured: false });
    } finally {
      await client.close();
    }
  });
});
