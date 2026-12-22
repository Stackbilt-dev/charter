/**
 * #529: a paragraph of several lines in a vendor file made the CONTEXT section
 * adf migrate and adf tidy write read back as one block of text, not a list.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf } from '@stackbilt/adf';
import { adfMigrateCommand } from '../commands/adf-migrate';
import { adfTidyCommand } from '../commands/adf-tidy';
import { POINTER_CLAUDE_MD } from '../commands/adf';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: true };
const MANIFEST = 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n';
const CORE = 'ADF: 0.1\n\nCONTEXT:\n  - already here\n';
const NOTES = [
  '## Notes', '', 'Some paragraph line one', 'line two of it.', '', 'A second paragraph.', '',
  '### Deploy', 'Run the thing', 'and wait.', '', '* star one', '* star two', '  wrapped', '',
].join('\n');
const ITEMS = ['Some paragraph line one line two of it.', 'A second paragraph.', 'Deploy', 'Run the thing and wait.', 'star one', 'star two wrapped']
  .map(t => (t.startsWith('star') ? `* ${t}` : t));

let tmp: string;
let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-prose-items-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.writeFileSync('.ai/manifest.adf', MANIFEST);
  fs.writeFileSync('.ai/core.adf', CORE);
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const context = () => parseAdf(fs.readFileSync('.ai/core.adf', 'utf-8')).sections.find(s => s.key === 'CONTEXT')!.content;

const COMMANDS = {
  migrate: async (body: string) => {
    fs.writeFileSync('CLAUDE.md', `# Project\n\n${body}`);
    expect(await adfMigrateCommand(options, ['--source', 'CLAUDE.md', '--yes'])).toBe(0);
  },
  tidy: async (body: string) => {
    fs.writeFileSync('CLAUDE.md', `${POINTER_CLAUDE_MD}\n${body}`);
    expect(await adfTidyCommand(options, ['--source', 'CLAUDE.md'])).toBe(0);
  },
};

describe('counts match what is written (#529)', () => {
  const paragraphs = (n: number): string => Array.from({ length: n }, (_, i) => `Paragraph ${i}.`).join('\n\n');
  const json = (): { moduleWarnings?: unknown } => JSON.parse(vi.mocked(console.log).mock.calls.at(-1)!.join(' '));

  it('adf tidy --dry-run gives the size warning the real run gives', async () => {
    fs.writeFileSync('CLAUDE.md', `${POINTER_CLAUDE_MD}\n## Notes\n\n${paragraphs(25)}\n`);
    await adfTidyCommand(options, ['--source', 'CLAUDE.md', '--dry-run']);
    const planned = json().moduleWarnings;
    expect(planned).toEqual([{ module: 'core.adf', section: 'CONTEXT', itemCount: 26 }]);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(CORE);
    await adfTidyCommand(options, ['--source', 'CLAUDE.md']);
    expect(json().moduleWarnings).toEqual(planned);
  });

  it('adf migrate --dry-run counts the items it would write', async () => {
    fs.writeFileSync('CLAUDE.md', `# Project\n\n${NOTES}`);
    await adfMigrateCommand(options, ['--source', 'CLAUDE.md', '--dry-run']);
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('+6 CONTEXT');
  });
});

describe.each(Object.entries(COMMANDS))('adf %s writes prose as one-line items (#529)', (_name, run) => {
  it('keeps CONTEXT a list, one item for each heading, paragraph and * item', async () => {
    await run(NOTES);
    expect(context()).toEqual({ type: 'list', items: ['already here', ...ITEMS] });
  });

  it('adds nothing when the same text comes in again', async () => {
    await run(NOTES);
    const once = fs.readFileSync('.ai/core.adf', 'utf-8');
    await run(NOTES);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(once);
  });

  it('adds nothing when .ai/ has the text as earlier versions wrote it', async () => {
    const old = `${CORE}  - Some paragraph line one\n  line two of it.\n  A second paragraph.\n`;
    fs.writeFileSync('.ai/core.adf', old);
    await run('## Notes\n\nSome paragraph line one\nline two of it.\n\nA second paragraph.\n');
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(old);
  });

  it('keeps a heading or line that repeats with other text under it', async () => {
    await run('## A\n\n### Examples\nfirst one\n\n## B\n\n### Examples\nsecond one\n');
    expect(context()).toEqual({ type: 'list', items: ['already here', 'Examples', 'first one', 'Examples', 'second one'] });
  });

  it('keeps the layout of indented code, which one line cannot hold', async () => {
    const body = '## Notes\n\nIntro\nwrapped.\n\n    services:\n      web: x\n\n    volumes:\n      db: y\n';
    await run(body);
    const text = fs.readFileSync('.ai/core.adf', 'utf-8');
    expect(text.replace(/ +$/gm, '')).toContain('  - Intro wrapped.\n  - services:\n      web: x\n\n    volumes:\n      db: y\n');
    await run(body);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(text);
  });

  const RULE = 'NEVER push to main';
  it.each([
    ['a heading with text', `### ${RULE}\nIt breaks the deploy.\n`],
    ['a heading over code', `### ${RULE}\n\n\`\`\`sh\nmake\n\`\`\`\n`],
    ['a paragraph', `${RULE}\n\nSee the runbook.\n`],
  ])('keeps a rule that repeats %s, in one run or two', async (_what, prose) => {
    const rules = () => parseAdf(fs.readFileSync('.ai/core.adf', 'utf-8')).sections.find(s => s.key === 'CONSTRAINTS')?.content;
    await run(`## Rules\n\n${prose}\n- ${RULE}\n`);
    expect(rules()).toEqual({ type: 'list', items: [RULE] });
    fs.writeFileSync('.ai/core.adf', CORE);
    await run(`## Rules\n\n${prose}`);
    await run(`## Rules\n\n- ${RULE}\n`);
    expect(rules()).toEqual({ type: 'list', items: [RULE] });
    await run(`## Rules\n\n- ${RULE}\n`);
    expect(rules()).toEqual({ type: 'list', items: [RULE] });
  });

  it('keeps a heading over code that repeats one with text', async () => {
    await run('## A\n\n### Examples\nRun these first.\n\n## B\n\n### Examples\n\n```sh\nmake demo\n```\n');
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toContain('  - Examples\n  - Run these first.\n  - Examples\n  - ```sh\n');
  });
});
