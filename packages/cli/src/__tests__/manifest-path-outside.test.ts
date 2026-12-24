/** A manifest comes with the repository, so a module path in it must not lead out of the .ai/ folder. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adfCommand } from '../commands/adf';
import { bootstrapCommand } from '../commands/bootstrap';
import { resolveProjectContext } from '../commands/project-context';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'text', ciMode: false, yes: true };
const VICTIM = 'SECRET: OUTSIDE\n\nMETRICS:\n  a_loc: 1 / 5 [lines]\n';
let tmp: string;
let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-outside-'));
  fs.mkdirSync(path.join(tmp, 'repo', '.ai'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'victim'), VICTIM);
  process.chdir(path.join(tmp, 'repo'));
  fs.writeFileSync('package.json', '{"name":"x"}');
  fs.writeFileSync('.ai/core.adf', 'ADF: 0.1\n\nCONTEXT:\n  - ok\n');
  fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\n- The widget holds a gadget\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const manifests = {
  DEFAULT_LOAD: (p: string) => `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n  - ${p}\n\nMETRICS:\n  A_LOC: CLAUDE.md\n`,
  ON_DEMAND: (p: string) => `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - ${p} (Triggers on: widget, gadget)\n`,
  SYNC: (p: string) => `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nSYNC:\n  - ${p} -> a.ts\n`,
};
const commands: string[][] = [
  ['migrate'], ['migrate', '--merge-strategy', 'append'], ['migrate', '--merge-strategy', 'replace'], ['tidy'],
  ['bundle', '--task', 'widget'], ['context', '--keywords', 'widget', '--bundle'], ['context', '--files', 'widget.ts'],
  ['compile', '--target', 'agents', '--write'], ['evidence'], ['sync', '--write'],
  ['metrics', 'recalibrate', '--reason', 'x', '--headroom', '50'],
];

describe.each(Object.keys(manifests) as Array<keyof typeof manifests>)('a path in %s that leads outside', (section) => {
  it.each([...commands.map(c => ['adf', ...c]), ['bootstrap', '--yes', '--skip-install']])('is not read or written by %s %s %s %s', async (command, ...args) => {
    fs.writeFileSync('.ai/manifest.adf', manifests[section]('../../victim'));
    const out: unknown[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { out.push(...a); });
    const run = command === 'adf' ? adfCommand(options, args) : bootstrapCommand(options, args);
    const error = await run.then(() => undefined, (err: Error) => err);
    expect(fs.readFileSync('../victim', 'utf-8')).toBe(VICTIM);
    expect(fs.existsSync('AGENTS.md') ? fs.readFileSync('AGENTS.md', 'utf-8') : '').not.toContain('OUTSIDE');
    expect(out.join('\n')).not.toContain('OUTSIDE');
    if (command === 'adf') expect(error?.message).toMatch(/outside its own folder.*\.\.\/\.\.\/victim/);
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toContain('The widget holds a gadget');
  });
});

it('is not read for the MCP project context', () => {
  fs.writeFileSync('.ai/manifest.adf', manifests.ON_DEMAND('../../victim'));
  expect(() => resolveProjectContext('.ai', 'widget')).toThrow(/outside its own folder/);
});
