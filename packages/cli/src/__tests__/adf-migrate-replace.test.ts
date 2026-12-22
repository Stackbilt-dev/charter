/**
 * #538: adf migrate --merge-strategy replace wrote nothing to a section that was
 * a list already, and still turned the vendor file into a pointer.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf } from '@stackbilt/adf';
import { adfMigrateCommand } from '../commands/adf-migrate';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: true };
const OLD_RULES = '\nCONSTRAINTS [load-bearing]:\n  - NEVER delete the vault\n';
const SOURCE = '# P\n\n## Notes\n\nRemember the blue key.\n';

let tmp: string;
let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-replace-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const core = (context: string) => fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\nCONTEXT:\n${context}${OLD_RULES}`);
const section = (key: string) => parseAdf(fs.readFileSync('.ai/core.adf', 'utf-8')).sections.find(s => s.key === key);

async function migrate(...args: string[]): Promise<string[][]> {
  vi.mocked(console.log).mockClear();
  expect(await adfMigrateCommand(options, ['--yes', '--merge-strategy', 'replace', ...args])).toBe(0);
  const { sources } = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)!.join(' '));
  return (sources as Array<{ actions: Array<{ type: string; detail: string }> }>)
    .map(s => s.actions.filter(a => a.type === 'MERGE').map(a => a.detail));
}

describe('adf migrate --merge-strategy replace (#538)', () => {
  it.each([
    ['list', '  - old one\n  - old two\n', 2],
    ['text', '  Some old text\n  on two lines\n', 1],
    ['list with code, which reads as text', '  - old one\n  - ```sh\n    make\n    ```\n', 2],
    ['map', '  OWNER: ann\n  TEAM: core\n', 2],
  ])('puts the migrated text in place of a %s section', async (_what, context, removed) => {
    core(context);
    fs.writeFileSync('CLAUDE.md', SOURCE);
    const detail = [[`+1 CONTEXT (in place of ${removed}, ${removed} of them not in the new text)`]];
    expect(await migrate('--dry-run')).toEqual(detail);
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
    expect(await migrate('--no-backup')).toEqual(detail);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).not.toContain('blue key');
  });

  it('leaves a section alone that the vendor file has nothing for', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate();
    expect(section('CONSTRAINTS')).toMatchObject({ weight: 'load-bearing', content: { type: 'list', items: ['NEVER delete the vault'] } });
  });

  it('keeps the weight of the section it replaces, and says which items the new text has too', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- NEVER delete the vault\n- NEVER push to main\n');
    expect(await migrate()).toEqual([['+2 CONSTRAINTS (in place of 1)']]);
    expect(section('CONSTRAINTS')).toMatchObject({ weight: 'load-bearing', content: { items: ['NEVER delete the vault', 'NEVER push to main'] } });
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['old one'] });
  });

  it('replaces a section once a run: a later vendor file adds to what an earlier one wrote', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nRemember the blue key.\n\n### More\nThe red door.\n\n## Rules\n\n- NEVER push to main\n');
    const details = [
      ['+1 CONTEXT (in place of 1, 1 of them not in the new text)'],
      ['+2 CONTEXT, +1 CONSTRAINTS (in place of 1, 1 of them not in the new text)'],
    ];
    expect(await migrate('--dry-run')).toEqual(details);
    expect(await migrate()).toEqual(details);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.', 'More', 'The red door.'] });
    expect(section('CONSTRAINTS')!.content).toEqual({ type: 'list', items: ['NEVER push to main'] });
  });

  it('adds the same text from two vendor files once', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', SOURCE);
    expect(await migrate()).toEqual([['+1 CONTEXT (in place of 1, 1 of them not in the new text)'], []]);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
  });

  it('adds a section the module does not have', async () => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n${OLD_RULES}`);
    fs.writeFileSync('CLAUDE.md', SOURCE);
    expect(await migrate()).toEqual([['+1 CONTEXT']]);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
  });

  it('leaves the vendor file as it is when the module cannot be read', async () => {
    fs.writeFileSync('.ai/core.adf', 'ADF: 9.9\n\nCONTEXT:\n  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await expect(adfMigrateCommand(options, ['--yes', '--no-backup', '--merge-strategy', 'replace'])).rejects.toThrow();
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
  });
});
