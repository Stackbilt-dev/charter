import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { buildPreflight, fileLabels, formatPreflight } from '../commands/adf-preflight';
import { parseManifest, parseAdf } from '@stackbilt/adf';
import { compileGlob, mentionNames, pathMentions, quotedSpacedPaths, repoFileIndex } from '../commands/adf-path-rules';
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

describe('pathMentions: what stands around a path', () => {
  it('keeps a path followed by a colon, and a map entry\'s key', () => {
    expect(pathMentions('Do not edit src/d.ts: it is generated')).toEqual(['src/d.ts']);
    expect(pathMentions('src/m.ts: the sync job')).toEqual(['src/m.ts']);
  });

  it('reads both parts of a Markdown link, and paths in quotes and brackets', () => {
    expect(pathMentions('See [src/f.ts](docs/x.md), "src/c.ts", (src/b.ts) and <src/e.ts>')).toEqual(['src/f.ts', 'docs/x.md', 'src/c.ts', 'src/b.ts', 'src/e.ts']);
    expect(pathMentions('Routes are in app/[id]/page.tsx')).toEqual(['app/[id]/page.tsx']);
  });

  it('does not take a piece of a longer word for a path', () => {
    // `packages/` is not what the rule names: that would bind every file below packages/.
    expect(pathMentions('Tests in packages/<pkg>/test only')).toEqual([]);
    expect(pathMentions('Write to $OUT/dist/x.js, ~/notes.md or foo.bar() and a=b/c.ts')).toEqual([]);
    expect(pathMentions('https://example.com/lib/only.ts and D:/work/x.ts and file:///c/x.ts')).toEqual([]);
  });
});

describe('pathMentions: Markdown, quotes and lists', () => {
  it('takes emphasis, curly quotes, a dash and one bracket off a path', () => {
    for (const text of ['Keep **src/a.ts** stable', '*src/a.ts*', '_src/a.ts_', '__src/a.ts__', '\u201Csrc/a.ts\u201D', 'src/a.ts\u2014generated', 'src/a.ts \u2013 generated', '[see src/a.ts]', '[src/a.ts and more]']) {
      expect(pathMentions(text), text).toEqual(['src/a.ts']);
    }
    // A glob keeps its stars.
    expect(pathMentions('All of src/**/*.ts and *.md')).toEqual(['src/**/*.ts', '*.md']);
  });

  it('reads a comma or a semicolon without a space as a separator', () => {
    expect(pathMentions('src/a.ts,src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pathMentions('src/a.ts;src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pathMentions('src/*.{ts,tsx}')).toEqual(['src/*.{ts,tsx}']);
  });

  it('keeps a quoted path with a space whole, and takes no piece of it', () => {
    for (const text of ['Never edit `my pkg/s.ts`', 'See "my pkg/s.ts".', 'See \u201Cmy pkg/s.ts\u201D']) {
      expect(pathMentions(text), text).toEqual([]);
      expect(quotedSpacedPaths(text), text).toEqual(['my pkg/s.ts']);
    }
    expect(quotedSpacedPaths('Run `pnpm test` and "be careful"')).toEqual([]);
    expect(quotedSpacedPaths('`src/a.ts`')).toEqual([]);
  });
});

describe('glob work has a limit for one answer', () => {
  it('stops counting when the work runs out, and names the glob it did not finish', () => {
    const files = Array.from({ length: 200 }, (_, i) => `src/gen/file${i}.ts`).concat(Array.from({ length: 2000 }, (_, i) => `other/${i}.md`));
    const enough = repoFileIndex(files);
    expect(mentionNames('src/gen/*.ts', files[0], enough)).toBe('glob');
    expect(enough.unchecked).toEqual([]);
    const short = repoFileIndex(files, { left: 500 });
    expect(mentionNames('src/gen/*.ts', files[0], short)).toBeNull();
    expect(short.unchecked).toEqual(['src/gen/*.ts']);
    // A file by its own path needs no counting.
    expect(mentionNames('src/gen/file1.ts', 'src/gen/file1.ts', short)).toBe('file');
  });
});

describe('compileGlob', () => {
  const matches = (glob: string, rel: string) => compileGlob(glob)?.matches(rel);

  it('keeps * inside one folder and lets ** cross folders', () => {
    expect(matches('locales/*.json', 'locales/de.json')).toBe(true);
    expect(matches('locales/*.json', 'locales/x/de.json')).toBe(false);
    expect(matches('src/**/*.ts', 'src/a.ts')).toBe(true);
    expect(matches('src/**/*.ts', 'src/a/b/c.ts')).toBe(true);
    expect(matches('src/**', 'src/a/b/c.ts')).toBe(true);
    expect(matches('src/*', 'src/a/b.ts')).toBe(false);
    expect(matches('src/*.{ts,tsx}', 'src/a.tsx')).toBe(true);
    expect(matches('src/*.{ts,tsx}', 'src/a.js')).toBe(false);
    expect(matches('{src,lib}/{a,b}.ts', 'lib/b.ts')).toBe(true);
    expect(matches('src/a?.ts', 'src/ab.ts')).toBe(true);
    expect(matches('src/a?.ts', 'src/a/.ts')).toBe(false);
    expect(matches('src/a*b*c.ts', 'src/a-b-b-c.ts')).toBe(true);
    expect(matches('src/x[1].ts', 'src/x[1].ts')).toBe(true);
    expect(matches('src/(a|b).ts', 'src/a.ts')).toBe(false);
  });

  it('does not read a glob with unbalanced braces, or one that expands past the limit', () => {
    expect(compileGlob('src/{a,b')).toBeNull();
    expect(compileGlob('src/a}{b')).toBeNull();
    expect(compileGlob(`src/${'{a,b}'.repeat(7)}`)).toBeNull();
    expect(compileGlob(`src/${'{a,b}'.repeat(6)}`)).not.toBeNull();
    expect(compileGlob(`src/${'a'.repeat(300)}*`)).toBeNull();
  });

  it('says whether a glob names a place, and whether it only says where', () => {
    expect(compileGlob('**/*.ts')).toMatchObject({ rooted: false });
    expect(compileGlob('*/x.ts')).toMatchObject({ rooted: false });
    expect(compileGlob('src/**')).toMatchObject({ rooted: true, folderLike: true });
    expect(compileGlob('docs/*')).toMatchObject({ rooted: true, folderLike: true });
    expect(compileGlob('locales/*.json')).toMatchObject({ rooted: true, folderLike: false });
  });

  // Patterns come from repository text: each of these stalled a RegExp built from the glob.
  it.each([
    ['many stars', `a/${'*a'.repeat(40)}b`, `a/${'a'.repeat(200)}`],
    ['many ** segments', `a/${'**/'.repeat(60)}b`, `a/${'x/'.repeat(100)}c`],
    ['stars in braces', `a/${'{*,*}'.repeat(20)}b`, `a/${'a'.repeat(30)}`],
    ['nested braces', `a/${'{'.repeat(40)}*${'}'.repeat(40)}b`, `a/${'a'.repeat(30)}`],
    ['** and stars', `a/**${'**a'.repeat(30)}b`, `a/${'a'.repeat(200)}`],
  ])('answers at once for %s', (_name, glob, rel) => {
    const repo = repoFileIndex(Array.from({ length: 2000 }, (_v, i) => `a/${'a'.repeat(i % 60)}${i}`));
    const start = process.hrtime.bigint();
    expect(mentionNames(glob, rel, repo)).toBeNull();
    expect(pathMentions(`see ${glob} here`).length).toBeLessThanOrEqual(1);
    expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(500);
  }, 2000);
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

  it('gives a glob a folder\'s limits', () => {
    // A kind of file, not a place.
    expect(mentionNames('**/*.ts', 'src/parser.ts', repo)).toBeNull();
    expect(mentionNames('*/parser.ts', 'src/parser.ts', repo)).toBeNull();
    // Only says where: a folder by another spelling, so it needs a load-bearing section.
    expect(mentionNames('docs/**', 'docs/a.md', repo, false)).toBeNull();
    expect(mentionNames('docs/*', 'docs/a.md', repo, false)).toBeNull();
    expect(mentionNames('docs/**', 'docs/a.md', repo, true)).toBe('glob');
    // More than a quarter of the repository, whatever the section.
    expect(mentionNames('big/*.ts', 'big/1.ts', repo, true)).toBeNull();
    expect(mentionNames('big/**', 'big/1.ts', repo, true)).toBeNull();
    // A glob that says what, in a place, binds from any section (the locale rule).
    expect(mentionNames('locales/*.json', 'locales/de.json', repo, false)).toBe('glob');
  });

  it('compares names as git stores them, case and all', () => {
    expect(mentionNames('SRC/Parser.ts', 'src/parser.ts', repo)).toBeNull();
    expect(mentionNames('Parser.ts', 'src/parser.ts', repo)).toBeNull();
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

describe('adf context --files: where a rule is, and all of it', () => {
  function setupWrapped(): void {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-path-rules-wrap-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'));
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), 'ADF: 0.1\nDEFAULT_LOAD:\n  - core.adf\n');
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), [
      'ADF: 0.1',
      'CONSTRAINTS [load-bearing]: Never hand-edit src/h.ts',
      '  - First long rule about src/run.ts that wraps',
      '    onto a second line',
      '  - Do not edit src/d.ts: it is generated',
      '',
      'OWNERS:',
      '  src/m.ts: the sync job',
      '  - See [src/f.ts](docs/x.md)',
      '',
      'NOTES: The header names src/n.ts',
      '  - A plain item',
      '',
    ].join('\n'));
    for (const f of ['h', 'run', 'd', 'm', 'f', 'n']) fs.writeFileSync(path.join(tmp, 'src', `${f}.ts`), '');
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(tmp, `pad${i}.md`), '');
  }
  const rulesFor = (file: string) => (runJson(['--files', file]).pathRules as PathRule[]).map(r => [r.rule, r.line, r.names]);

  it('quotes a wrapped rule whole, on the line it starts', () => {
    setupWrapped();
    expect(rulesFor('src/run.ts')).toEqual([['First long rule about src/run.ts that wraps onto a second line', 3, 'src/run.ts']]);
  });

  it('binds a path followed by a colon, a map entry\'s key and a Markdown link', () => {
    setupWrapped();
    expect(rulesFor('src/d.ts')).toEqual([['Do not edit src/d.ts: it is generated', 5, 'src/d.ts']]);
    expect(rulesFor('src/m.ts')).toEqual([['src/m.ts: the sync job', 8, 'src/m.ts']]);
    expect(rulesFor('src/f.ts')).toEqual([['See [src/f.ts](docs/x.md)', 9, 'src/f.ts']]);
  });

  it('binds a rule written on the section\'s header line', () => {
    setupWrapped();
    expect(rulesFor('src/h.ts')).toEqual([['Never hand-edit src/h.ts', 2, 'src/h.ts']]);
    expect(rulesFor('src/n.ts')).toEqual([['The header names src/n.ts', 11, 'src/n.ts']]);
  });
});

describe('adf context --files: no rule is hidden by another', () => {
  function setupCmd(header: string, lines: string[]): void {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-path-rules-cmd-'));
    tempDirs.push(tmp);
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, '.ai'));
    fs.mkdirSync(path.join(tmp, 'src', 'cmd'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'my pkg'));
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), 'ADF: 0.1\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - cmd.adf (Triggers on: cmd, pkg)\n');
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), 'ADF: 0.1\nCONTEXT:\n  - A project\n');
    fs.writeFileSync(path.join(tmp, '.ai', 'cmd.adf'), ['ADF: 0.1', header, ...lines, ''].join('\n'));
    fs.writeFileSync(path.join(tmp, 'src', 'cmd', 'run.ts'), '');
    fs.writeFileSync(path.join(tmp, 'my pkg', 's.ts'), '');
    fs.mkdirSync(path.join(tmp, 'pkg'));
    fs.writeFileSync(path.join(tmp, 'pkg', 's.ts'), '');
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(tmp, `pad${i}.md`), '');
  }

  it('prints a module\'s other rules next to the one on the header line that names the file', () => {
    setupCmd('CONSTRAINTS [load-bearing]: Never hand-edit src/cmd/run.ts', ['  - Keep exit', '    codes stable', '  - Never log secrets']);
    const text = runText(['--files', 'src/cmd/run.ts']).join('\n');
    expect(text).toContain('Never hand-edit src/cmd/run.ts');
    expect(text).toMatch(/Keep exit\s+codes stable/);
    expect(text).toContain('Never log secrets');
    const out = runJson(['--files', 'src/cmd/run.ts']);
    expect((out.pathRules as PathRule[]).map(r => r.rule)).toEqual(['Never hand-edit src/cmd/run.ts']);
  });

  it('prints every rule of a section that is kept as one block of text', () => {
    setupCmd('CONSTRAINTS [load-bearing]:', ['  Never hand-edit src/cmd/run.ts', '  Keep exit codes stable', '  Never log secrets']);
    const text = runText(['--files', 'src/cmd/run.ts']).join('\n');
    for (const rule of ['Never hand-edit src/cmd/run.ts', 'Keep exit codes stable', 'Never log secrets']) expect(text, rule).toContain(rule);
  });

  it('prints a rule once when it both names the file and is the module\'s rule', () => {
    setupCmd('CONSTRAINTS [load-bearing]:', ['  - Never hand-edit src/cmd/run.ts', '  - Never log secrets']);
    const text = runText(['--files', 'src/cmd/run.ts']);
    expect(text.filter(l => l.includes('Never hand-edit src/cmd/run.ts'))).toHaveLength(1);
    expect(text.join('\n')).toContain('Never log secrets');
  });

  it('binds a quoted path with a space to that file only', () => {
    setupCmd('CONSTRAINTS [load-bearing]:', ['  - Never hand-edit `my pkg/s.ts`', '  - See "my pkg/s.ts" too']);
    const names = (file: string) => (runJson(['--files', file]).pathRules as PathRule[]).map(r => [r.rule, r.names, r.kind]);
    expect(names('my pkg/s.ts')).toEqual([['Never hand-edit `my pkg/s.ts`', 'my pkg/s.ts', 'file'], ['See "my pkg/s.ts" too', 'my pkg/s.ts', 'file']]);
    expect(names('pkg/s.ts')).toEqual([]);
  });
});

describe('adf context --files: when glob work runs out', () => {
  it('says that it does not know, and does not say "Nothing binds"', () => {
    const root = setupRepo();
    const manifest = parseManifest(parseAdf(fs.readFileSync(path.join(root, '.ai', 'manifest.adf'), 'utf-8')));
    const p = buildPreflight('.ai', manifest, ['core.adf'], ['docs/1.md'], root, root);
    expect(p.pathRulesUnchecked).toBeUndefined();
    expect(formatPreflight(manifest, ['core.adf'], p, ['docs/1.md'])[0]).toMatch(/^Nothing binds docs\/1\.md/);
    const text = formatPreflight(manifest, ['core.adf'], { ...p, pathRulesUnchecked: ['docs/*a*.md'] }, ['docs/1.md']);
    expect(text[0]).toMatch(/^Unknown whether a rule binds docs\/1\.md: 1 glob in \.ai\/ rules matches but was not checked to the end \(first: docs\/\*a\*\.md\)/);
    expect(text.join('\n')).not.toContain('Nothing binds');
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
      '           (has the same name as util.ts; calls util (3); Charter knows no command for this test)',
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
