/**
 * #541: adf migrate and adf tidy added text to a section of KEY: value rows as
 * if it were rows too, which broke the text and the section.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf } from '@stackbilt/adf';
import { adfCommand } from '../commands/adf';
import { bootstrapCommand } from '../commands/bootstrap';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: true };
const NOTES = '## Notes\n\nThe door is red.\n\nSee https://example.com for more.\n';
const CODE = '```sh\nmake\nmake test\n```\n';
const MAP = '  OWNER: ann\n  TEAM: core\n';
const METRIC = '  entry_loc: 1 / 500 [lines]\n';

let tmp: string;
let cwd: string;
let pointer: string;
beforeEach(async () => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-key-value-'));
  process.chdir(tmp);
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  fs.mkdirSync('.ai');
  fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
  fs.writeFileSync('CLAUDE.md', '# P\n');
  await adfCommand(options, ['migrate', '--no-backup']);
  pointer = fs.readFileSync('CLAUDE.md', 'utf-8');
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const core = (section: string) => fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\n${section}`);
const context = () => parseAdf(fs.readFileSync('.ai/core.adf', 'utf-8')).sections.find(s => s.key === 'CONTEXT')!;
/** The vendor file as each command takes text from it: tidy only from a pointer. */
const vendor = (command: string, text: string) => fs.writeFileSync('CLAUDE.md', command === 'tidy' ? `${pointer}\n${text}` : `# P\n\n${text}`);

describe.each([['migrate'], ['migrate', '--merge-strategy', 'append'], ['tidy']])('adf %s %s %s (#541)', (command, ...args) => {
  const run = (...more: string[]) => adfCommand(options, [command, ...args, ...more]);

  it('makes the rows list items, with the text after them as it was', async () => {
    core(`CONTEXT [advisory]: Who does what\n${MAP}`);
    vendor(command, NOTES);
    expect(await run()).toBe(0);
    expect(context()).toMatchObject({
      weight: 'advisory',
      inline: 'Who does what',
      content: { type: 'list', items: ['OWNER: ann', 'TEAM: core', 'The door is red.', 'See https://example.com for more.'] },
    });
  });

  it('keeps a code block whole', async () => {
    core(`CONTEXT:\n${MAP}`);
    vendor(command, `## Notes\n\nBuild it.\n\n${CODE}`);
    await run();
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toContain('  - OWNER: ann\n  - TEAM: core\n  - Build it.\n  - ```sh\n    make\n    make test\n    ```\n');
  });

  it('leaves a section of rows alone when the text goes to another one', async () => {
    core(`CONTEXT:\n${MAP}`);
    vendor(command, '## Rules\n\n- NEVER push to main\n');
    await run();
    expect(context().content.type).toBe('map');
  });

  it('writes nothing when the section holds metrics, in a dry run too', async () => {
    core(`CONTEXT:\n${METRIC}`);
    vendor(command, `${NOTES}\n## API Backend\n\n- NEVER expose x\n`);
    const files = () => fs.readdirSync('.ai').sort().map(f => fs.readFileSync(path.join('.ai', f), 'utf-8')).concat(fs.readFileSync('CLAUDE.md', 'utf-8'));
    const before = files();
    for (const more of [['--dry-run'], []]) {
      await expect(run(...more)).rejects.toThrow(/CONTEXT in core\.adf.*metric.*METRICS/s);
      expect(files()).toEqual(before);
    }
  });
});

it.each(['migrate', 'tidy'])('adf %s does not add a row that is there already', async (command) => {
  core(`CONTEXT:\n${MAP}`);
  vendor(command, '## Notes\n\n- OWNER: ann\n\nThe door is red.\n');
  await adfCommand(options, [command]);
  expect(context().content).toEqual({ type: 'list', items: ['OWNER: ann', 'TEAM: core', 'The door is red.'] });
});

it('replace still takes the place of a metric section', async () => {
  core(`CONTEXT:\n${METRIC}`);
  vendor('migrate', NOTES);
  expect(await adfCommand(options, ['migrate', '--merge-strategy', 'replace'])).toBe(0);
  expect(context().content.type).toBe('list');
});

it('replace counts a row that the new text has as kept', async () => {
  core(`CONTEXT:\n${MAP}`);
  vendor('migrate', '## Notes\n\nOWNER: ann\n\nThe door is red.\n');
  vi.mocked(console.log).mockClear();
  await adfCommand(options, ['migrate', '--merge-strategy', 'replace', '--dry-run']);
  expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('in place of 2, 1 of them not in the new text');
});

it.each(['append', 'dedupe'])('migrate --merge-strategy %s writes nothing when a later vendor file meets a metric section', async (strategy) => {
  core(`CONTEXT:\n  - old\n\nCONSTRAINTS:\n${METRIC}`);
  vendor('migrate', NOTES);
  fs.writeFileSync('GEMINI.md', '# P\n\n## Rules\n\n- NEVER push to main\n');
  const before = fs.readFileSync('.ai/core.adf', 'utf-8');
  await expect(adfCommand(options, ['migrate', '--merge-strategy', strategy])).rejects.toThrow(/CONSTRAINTS in core\.adf/);
  expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
  expect(fs.existsSync('CLAUDE.md.pre-adf-migrate.bak')).toBe(false);
});

it('prints a warning of a real migrate run once', async () => {
  fs.rmSync('.ai/manifest.adf');
  vendor('migrate', NOTES);
  await adfCommand(options, ['migrate']);
  const warnings = vi.mocked(console.warn).mock.calls.flat().map(String);
  expect(warnings.length).toBeGreaterThan(0);
  expect(new Set(warnings).size).toBe(warnings.length);
});

describe('adf tidy with two names for one module (#541)', () => {
  const RULES = '## API Backend\n\n- NEVER expose stack traces\n\n## Notes\n\n- The widget holds a gadget\n';
  const OLD = 'ADF: 0.1\n\nCONTEXT:\n  - Old line\n';
  const names = process.platform === 'win32' ? ['./backend.adf', 'Backend.adf'] : ['./backend.adf'];

  it.each(names.flatMap(name => [[name, true], [name, false]] as const))('%s, there already: %s', async (name, there) => {
    fs.writeFileSync('.ai/manifest.adf', `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - ${name} (Triggers on: widget, gadget)\n`);
    if (there) fs.writeFileSync('.ai/backend.adf', OLD);
    vendor('tidy', RULES);
    await adfCommand(options, ['tidy']);
    const text = fs.readFileSync('.ai/backend.adf', 'utf-8');
    for (const line of ['NEVER expose stack traces', 'The widget holds a gadget', ...(there ? ['Old line'] : [])]) expect(text).toContain(line);
  });

  it('a hard link', async () => {
    fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - gizmo.adf (Triggers on: widget, gadget)\n');
    fs.writeFileSync('.ai/backend.adf', OLD);
    fs.linkSync('.ai/backend.adf', '.ai/gizmo.adf');
    vendor('tidy', RULES);
    await adfCommand(options, ['tidy']);
    const text = fs.readFileSync('.ai/backend.adf', 'utf-8');
    for (const line of ['Old line', 'NEVER expose stack traces', 'The widget holds a gadget']) expect(text).toContain(line);
  });
});

it('adf tidy stops on a module that does not parse, in a dry run too, before it writes another', async () => {
  core('CONTEXT:\n  - old\n');
  fs.writeFileSync('.ai/backend.adf', 'ADF: 9.9\n');
  vendor('tidy', `${NOTES}\n## API Backend\n\n- NEVER expose x\n`);
  const before = fs.readFileSync('.ai/core.adf', 'utf-8');
  for (const more of [['--dry-run'], []]) await expect(adfCommand(options, ['tidy', ...more])).rejects.toThrow(/9\.9/);
  expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
});

it('bootstrap moves no text when a later vendor file meets a metric section', async () => {
  core(`CONTEXT:\n  - old\n\nCONSTRAINTS:\n${METRIC}`);
  fs.writeFileSync('package.json', '{"name":"x"}');
  vendor('migrate', NOTES);
  fs.writeFileSync('GEMINI.md', '# P\n\n## Rules\n\n- NEVER push to main\n');
  await bootstrapCommand(options, ['--yes', '--skip-install', '--skip-doctor']).catch(() => undefined);
  expect(fs.readFileSync('.ai/core.adf', 'utf-8')).not.toContain('The door is red');
  expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toContain('The door is red.');
  expect(fs.readFileSync('GEMINI.md', 'utf-8')).toContain('NEVER push to main');
});

it.each([['--dry-run'], []])('replace takes the place of a metric section reached under two module names (%s)', async (...more) => {
  fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - ./backend.adf (Triggers on: widget, gadget)\n');
  fs.writeFileSync('.ai/backend.adf', `ADF: 0.1\n\nCONTEXT:\n${METRIC}`);
  vendor('migrate', '## API Backend\n\nStack traces stay private.\n\n## Notes\n\nThe widget holds a gadget.\n');
  expect(await adfCommand(options, ['migrate', '--merge-strategy', 'replace', ...more])).toBe(0);
  if (more.length > 0) return;
  const text = fs.readFileSync('.ai/backend.adf', 'utf-8');
  for (const line of ['Stack traces stay private.', 'The widget holds a gadget.']) expect(text).toContain(line);
  expect(text).not.toContain('entry_loc');
});

it.each(['append', 'dedupe'])('migrate --merge-strategy %s writes nothing when a later module does not parse, in a dry run too', async (strategy) => {
  core('CONTEXT:\n  - old\n');
  fs.writeFileSync('.ai/backend.adf', 'ADF: 9.9\n');
  vendor('migrate', NOTES);
  fs.writeFileSync('GEMINI.md', '# P\n\n## API Backend\n\n- NEVER expose x\n');
  const before = fs.readFileSync('.ai/core.adf', 'utf-8');
  for (const more of [['--dry-run'], [], []]) {
    await expect(adfCommand(options, ['migrate', '--merge-strategy', strategy, ...more])).rejects.toThrow(/9\.9/);
  }
  expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
  expect(fs.existsSync('CLAUDE.md.pre-adf-migrate.bak')).toBe(false);
});
