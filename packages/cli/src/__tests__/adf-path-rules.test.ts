import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { fileLabels } from '../commands/adf-preflight';
import { globToRegExp, mentionNames, pathMentions, repoFileIndex } from '../commands/adf-path-rules';
import type { PathRule } from '../commands/adf-path-rules';
import { clearPathTokenRootCache } from '../commands/adf-path-tokens';
import { resolveProjectContext } from '../commands/project-context';

const jsonOptions: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: false };
const textOptions: CLIOptions = { ...jsonOptions, format: 'text' };
const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  clearPathTokenRootCache();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function capture(fn: () => number): string[] {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { logs.push(String(msg ?? '')); });
  const code = fn();
  vi.restoreAllMocks();
  expect(code).toBe(0);
  return logs;
}
const runJson = (args: string[]) => JSON.parse(capture(() => adfContextCommand(jsonOptions, args)).join('\n')) as Record<string, unknown>;
const runText = (args: string[]) => capture(() => adfContextCommand(textOptions, args));

describe('pathMentions', () => {
  it('takes backtick spans and bare tokens, without sentence punctuation', () => {
    expect(pathMentions('Crowdin owns `packages/app/locales/*.json` (except `en.json`); see docs/i18n.md.'))
      .toEqual(['packages/app/locales/*.json', 'en.json', 'docs/i18n.md']);
  });

  it('skips commands in backticks, URLs, drive paths and paths that leave the repo', () => {
    expect(pathMentions('Run `pnpm exec vitest run src/a.test.ts`, read https://example.com/docs/a.md, C:\\tmp\\x.ts or ../other/x.ts')).toEqual([]);
  });

  it('reads Windows separators and a leading ./ as the same path', () => {
    expect(pathMentions('Edit `.\\src\\a.ts` and ./src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
  });
});

describe('globToRegExp', () => {
  it('keeps * inside one folder and lets ** cross folders', () => {
    expect(globToRegExp('locales/*.json')?.test('locales/de.json')).toBe(true);
    expect(globToRegExp('locales/*.json')?.test('locales/x/de.json')).toBe(false);
    expect(globToRegExp('src/**/*.ts')?.test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/**/*.ts')?.test('src/a/b/c.ts')).toBe(true);
    expect(globToRegExp('src/*.{ts,tsx}')?.test('src/a.tsx')).toBe(true);
    expect(globToRegExp('src/*.{ts,tsx}')?.test('src/a.js')).toBe(false);
    expect(globToRegExp('src/a?.ts')?.test('src/ab.ts')).toBe(true);
    expect(globToRegExp('src/{a,b')).toBeNull();
  });
});

describe('mentionNames', () => {
  const files = ['src/parser.ts', 'src/index.ts', 'lib/index.ts', 'package.json', 'lib/package.json', 'docs/a.md', 'locales/de.json', 'locales/en.json',
    'big/1.ts', 'big/2.ts', 'big/3.ts', 'big/4.ts'];
  const repo = repoFileIndex(files);

  it('binds the file itself, a glob with a folder, and a folder it is in', () => {
    expect(mentionNames('src/parser.ts', 'src/parser.ts', repo)).toBe('file');
    expect(mentionNames('locales/*.json', 'locales/de.json', repo)).toBe('glob');
    expect(mentionNames('docs/', 'docs/a.md', repo)).toBe('folder');
    expect(mentionNames('locales', 'locales/de.json', repo)).toBeNull(); // a bare word is not a path
  });

  it('binds a bare file name only when one file has it', () => {
    expect(mentionNames('parser.ts', 'src/parser.ts', repo)).toBe('name');
    expect(mentionNames('index.ts', 'src/index.ts', repo)).toBeNull();
    expect(mentionNames('package.json', 'package.json', repo)).toBeNull();
    expect(mentionNames('src/index.ts', 'src/index.ts', repo)).toBe('file');
    expect(mentionNames('parser', 'src/parser.ts', repo)).toBeNull();
  });

  it('does not bind a glob without a folder, another file, or another folder', () => {
    expect(mentionNames('*.json', 'locales/de.json', repo)).toBeNull();
    expect(mentionNames('src/parser.ts', 'src/index.ts', repo)).toBeNull();
    expect(mentionNames('doc/', 'docs/a.md', repo)).toBeNull();
    expect(mentionNames('ocs/', 'docs/a.md', repo)).toBeNull();
  });

  it('does not bind a folder outside a load-bearing section, or one with more than a quarter of the repo', () => {
    expect(mentionNames('docs/', 'docs/a.md', repo, false)).toBeNull();
    expect(mentionNames('big/', 'big/1.ts', repo)).toBeNull();
  });
});

function setupRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-path-rules-'));
  tempDirs.push(tmp);
  process.chdir(tmp);
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), text);
  };
  write('.ai/manifest.adf', 'ADF: 0.1\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - i18n.adf (Triggers on: translation)\n');
  write('.ai/core.adf', [
    'ADF: 0.1',
    'CONTEXT:',
    '  - The sync is the source of truth for `packages/app/locales/*.json` (except `en.json`); edits there are overwritten.',
    '  - Handlers live in packages/app/src/',
    '',
    'CONSTRAINTS [load-bearing]:',
    '  - Never edit a shipped file in migrations/',
    '  - Keep `index.ts` small',
    '  - Prefer locales over hardcoded strings',
    '',
  ].join('\n'));
  write('.ai/i18n.adf', 'ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - Keep {{placeholders}} intact in packages/app/locales/de-DE.json\n');
  write('packages/app/locales/de-DE.json', '{}\n');
  write('packages/app/locales/en.json', '{}\n');
  write('packages/app/src/index.ts', 'export const a = 1;\n');
  write('packages/app/src/util.ts', 'export const util = () => 1;\n');
  write('packages/app/src/util.test.ts', "import { util } from './util';\nit('works', () => { util(); });\n");
  write('packages/lib/index.ts', 'export const b = 1;\n');
  write('migrations/001.sql', 'select 1;\n');
  for (let i = 0; i < 8; i++) write(`docs/${i}.md`, '# doc\n');
  return tmp;
}

describe('adf context --files: rules that name the file', () => {
  it('binds a file a default module names by a glob, with the rule\'s file and line', () => {
    setupRepo();
    const out = runJson(['--files', 'packages/app/locales/de-DE.json']);
    expect(out.binds).toBe(true);
    const rules = out.pathRules as PathRule[];
    expect(rules.map(r => [r.module, r.file, r.line, r.names, r.kind])).toEqual([
      // The on-demand module is not routed by the path, but its rule names the file.
      ['i18n.adf', '.ai/i18n.adf', 3, 'packages/app/locales/de-DE.json', 'file'],
      ['core.adf', '.ai/core.adf', 3, 'packages/app/locales/*.json', 'glob'],
    ]);
    expect(rules[1]).toMatchObject({ section: 'CONTEXT', weight: null, for: ['packages/app/locales/de-DE.json'] });
    expect(out.nextActions).toContain('Follow the rule in core.adf that names packages/app/locales/*.json (.ai/core.adf:3)');
    // `rules` stays what it was: the load-bearing rules of the modules the path routes to.
    expect(out.rules).toEqual([]);

    const text = runText(['--files', 'packages/app/locales/de-DE.json']);
    expect(text[0]).toBe('Binds:     i18n.adf → "Keep {{placeholders}} intact in packages/app/locales/de-DE.json"  (.ai/i18n.adf:3, names packages/app/locales/de-DE.json)');
    expect(text[1]).toMatch(/^ {11}core\.adf → "The sync is the source of truth .*"  \(\.ai\/core\.adf:3, names packages\/app\/locales\/\*\.json, no weight\)$/);
    expect(text.some(l => l.startsWith('Nothing binds'))).toBe(false);
  });

  it('binds a folder only from a load-bearing section', () => {
    setupRepo();
    const sql = runJson(['--files', 'migrations/001.sql']).pathRules as PathRule[];
    expect(sql.map(r => [r.names, r.kind, r.weight, r.line])).toEqual([['migrations/', 'folder', 'load-bearing', 7]]);
    // "Handlers live in packages/app/src/" is context, not a rule about the folder.
    const util = runJson(['--files', 'packages/app/src/util.ts']);
    expect(util.pathRules).toEqual([]);
    expect(util.binds).toBe(false);
  });

  it('does not bind a file name several files share, or a bare word', () => {
    setupRepo();
    const out = runJson(['--files', 'packages/app/src/index.ts']);
    expect(out.pathRules).toEqual([]);
    expect(out.binds).toBe(false);
  });

  it('names the files a rule is for when several are asked about, and MCP gives the same rules', () => {
    const root = setupRepo();
    const text = runText(['--files', 'packages/app/locales/en.json,migrations/001.sql']);
    expect(text).toContain('           core.adf → "Never edit a shipped file in migrations/"  (.ai/core.adf:7, names migrations/) for migrations/001.sql');
    const cli = runJson(['--files', 'packages/app/locales/en.json,migrations/001.sql']);
    const mcp = resolveProjectContext(path.join(root, '.ai'), undefined, ['packages/app/locales/en.json', 'migrations/001.sql']);
    expect(mcp.preflight?.pathRules).toEqual(cli.pathRules);
    expect(mcp.binds).toBe(true);
  });
});

describe('"Nothing binds" is about rules only', () => {
  it('still prints the first test that direct evidence names', () => {
    setupRepo();
    const text = runText(['--files', 'packages/app/src/util.ts']);
    expect(text).toEqual([
      'Nothing binds packages/app/src/util.ts: no on-demand module or ceiling applies. Default modules only.',
      // No command: this fixture has no package.json, so nothing names its test runner (#437).
      'Run first: no command; the first test is "packages/app/src/util.test.ts"',
      '           (has the same name as util.ts; calls util (3); no runner is named in the repository)',
    ]);
    // The JSON is as before: the test was always there.
    const out = runJson(['--files', 'packages/app/src/util.ts']);
    expect(out.binds).toBe(false);
    expect((out.tests as Array<{ file: string }>)[0].file).toBe('packages/app/src/util.test.ts');
  });

  it('stays one line when no test is known', () => {
    setupRepo();
    expect(runText(['--files', 'docs/1.md'])).toEqual(['Nothing binds docs/1.md: no on-demand module or ceiling applies. Default modules only.']);
    expect(runText(['--files', 'packages/lib/index.ts'])).toEqual(['Nothing binds packages/lib/index.ts: no on-demand module or ceiling applies. Default modules only.']);
  });
});

describe('paths in the answer use /', () => {
  it.runIf(process.platform === 'win32')('shows a path outside the repo with / too', () => {
    const root = setupRepo();
    expect(fileLabels('.ai', ['packages\\app\\src\\util.ts', 'C:\\Windows\\win.ini'], root, root)).toEqual(['packages/app/src/util.ts', 'C:/Windows/win.ini']);
    const text = runText(['--files', 'packages\\app\\src\\util.ts']).join('\n');
    expect(text).not.toContain('\\');
  });
});
