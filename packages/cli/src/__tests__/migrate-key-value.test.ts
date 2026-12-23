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
