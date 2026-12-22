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
    // A paragraph that comes twice is written once, from one file or two
    vi.mocked(console.log).mockClear();
    fs.writeFileSync('CLAUDE.md', '# Project\n\n## A\n\nOne\ntwo.\n\n- NEVER push\n\nOne\ntwo.\n');
    fs.writeFileSync('GEMINI.md', '# Project\n\n## A\n\nOne\ntwo.\n\nMore.\n\nText.\n');
    await adfMigrateCommand(options, ['--dry-run']);
    const details = () => vi.mocked(console.log).mock.calls.flat().join('\n').match(/\+\d+ C\w+(?:, \+\d+ C\w+)*/g);
    const planned = details();
    expect(planned).toEqual(['+1 CONTEXT, +1 CONSTRAINTS', '+3 CONTEXT']);
    vi.mocked(console.log).mockClear();
    await adfMigrateCommand(options, ['--yes']);
    expect(details()).toEqual(planned);
    expect(context()).toEqual({ type: 'list', items: ['already here', 'One two.', 'One two.', 'More.', 'Text.'] });
  });
});

/** What two vendor files hold, taken in by one run, or by one run each. */
const TWO = {
  'migrate, two runs': async (a: string, b: string) => { await COMMANDS.migrate(a); await COMMANDS.migrate(b); },
  'tidy, two runs': async (a: string, b: string) => { await COMMANDS.tidy(a); await COMMANDS.tidy(b); },
  'migrate, two files': async (a: string, b: string) => {
    fs.writeFileSync('CLAUDE.md', `# Project\n\n${a}`);
    fs.writeFileSync('GEMINI.md', `# Project\n\n${b}`);
    expect(await adfMigrateCommand(options, ['--yes'])).toBe(0);
  },
  'tidy, two files': async (a: string, b: string) => {
    fs.writeFileSync('CLAUDE.md', `${POINTER_CLAUDE_MD}\n${a}`);
    fs.writeFileSync('GEMINI.md', `${POINTER_CLAUDE_MD}\n${b}`);
    expect(await adfTidyCommand(options, ['--source', 'CLAUDE.md', '--source', 'GEMINI.md'])).toBe(0);
  },
};
const sh = (body: string): string => `\n\`\`\`sh\n${body}\n\`\`\`\n`;

it('the adf migrate plan leaves out a merge that adds nothing (#529)', async () => {
  const body = '# Project\n\n## Notes\n\nOne\ntwo.\n';
  fs.writeFileSync('CLAUDE.md', body);
  fs.writeFileSync('GEMINI.md', body);
  await adfMigrateCommand(options, ['--dry-run']);
  const { sources } = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)!.join(' '));
  const merges = (sources as Array<{ actions: Array<{ type: string; detail: string }> }>)
    .map(r => r.actions.filter(a => a.type === 'MERGE').map(a => a.detail));
  expect(merges).toEqual([['+1 CONTEXT'], []]);
});

describe.each(Object.entries(TWO))('a heading is compared with what follows it: %s (#529)', (_name, take) => {
  it.each([
    ['text that is elsewhere', '## Notes\n\n### Staging\nUse port 9090.\n\n## B\n\n### Production\nUse port 8080.\n', '## Notes\n\n### Staging\nUse port 8080.\n', '  - Staging\n  - Use port 8080.\n'],
    ['new code', '## A\n\n### Examples\nRun these first.\n', `## B\n\n### Examples\n${sh('make demo')}`, '  - Examples\n  - ```sh\n    make demo\n'],
    ['code that is elsewhere', `## A\n\n### Staging\nBy hand.\n\n### Production\n${sh('make b')}`, `## A\n\n### Staging\n${sh('make b')}`, '  - Staging\n  - ```sh\n    make b\n'],
    ['new code after a line of text', '## A\n\n### Setup\nRun this:\n', `## B\n\nRun this:\n${sh('make b')}`, '  - Run this:\n  - ```sh\n    make b\n'],
  ])('keeps a heading or line over %s', async (_what, first, second, expected) => {
    await take(first, second);
    const text = fs.readFileSync('.ai/core.adf', 'utf-8');
    expect(text).toContain(expected);
    await COMMANDS.migrate(second);
    await COMMANDS.tidy(first);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(text);
  });

  // The ADF spec, 4.3: every source rule appears in exactly one module
  it('keeps a heading over a new list item, but never writes a list item twice', async () => {
    const text = () => fs.readFileSync('.ai/core.adf', 'utf-8');
    const first = '## Overview\n\n### Staging\nBy hand.\n\n### Production\n- NEVER use port 8080\n';
    await take(first, '## Overview\n\n### Staging\n- NEVER use port 9090\n');
    expect(text()).toContain('  - Staging\n  - NEVER use port 9090\n');
    const once = text();
    await COMMANDS.migrate('## Overview\n\n### Staging\n- NEVER use port 8080\n');
    await COMMANDS.tidy(first);
    expect(text()).toBe(once);
    await COMMANDS.tidy('## Overview\n\n### Backup\n- NEVER use port 8080\n');
    expect(text()).toBe(`${once.trimEnd()}\n  - Backup\n`);
  });

  const entry = (name: string): string => `### ${name}\n- NEVER break ${name}\n`;
  const wrapped = (name: string): string => `- NEVER break ${name} in any\n  way that hurts ${name}.\n`;
  it.each([
    ['headings over rules', (names: string[]) => names.map(entry).join('\n'), (name: string) => [name]],
    ['headings with nothing under them', (names: string[]) => names.map(n => `### ${n}\n`).join(''), (name: string) => [name]],
    ['wrapped rules', (names: string[]) => names.map(wrapped).join(''), (name: string) => [`way that hurts ${name}.`]],
    ['lines of text over headings', (names: string[]) => names.map(n => `${n} text.\n\n${entry(n)}`).join('\n'), (name: string) => [`${name} text.`, name]],
  ])('adds only the new entry to %s', async (_what, body, lines) => {
    const names = ['git', 'tests', 'docs'];
    await take(`## Rules\n\n${body(names)}`, `## Rules\n\n${body(['git', 'new', 'tests', 'docs'])}`);
    expect(context()).toEqual({ type: 'list', items: ['already here', ...[...names, 'new'].flatMap(lines)] });
  });

  it('does not repeat the wrapped end of a rule in CONTEXT over a new one', async () => {
    const body = (last: string): string => `## Overview\n\n- NEVER use foo\n  without care.\n- NEVER use ${last}\n`;
    await take(body('bar'), body('baz'));
    expect(context()).toEqual({ type: 'list', items: ['already here', 'NEVER use foo', 'without care.', 'NEVER use bar', 'NEVER use baz'] });
  });

  it('does not repeat text of several lines over a new list item', async () => {
    const body = (port: number): string => `## Overview\n\n### Staging\nKeep in mind:\n- NEVER use port ${port}\n`;
    await take(body(1), body(9));
    expect(context()).toEqual({ type: 'list', items: ['already here', 'Staging', 'Keep in mind:', 'NEVER use port 1', 'NEVER use port 9'] });
  });

  it('keeps a heading over a sub-heading that comes again', async () => {
    await take('## Notes\n\n### Staging\nBy hand.\n\n### Production\n#### Ports\nUse 1.\n', '## Notes\n\n### Staging\n#### Ports\nUse 1.\n');
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toContain('  - Staging\n  - Ports\n  - Use 1.\n');
  });

  it('adds a heading with the same code once', async () => {
    const body = `## A\n\n### Examples\n${sh('make demo')}`;
    await take(body, body);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8').match(/make demo|- Examples/g)).toEqual(['- Examples', 'make demo']);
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

  it('adds indented code with nothing around it once', async () => {
    const body = '## Notes\n\n    services:\n      web: x\n';
    await run(body);
    const text = fs.readFileSync('.ai/core.adf', 'utf-8');
    expect(text).toContain('  - services:\n      web: x\n');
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
