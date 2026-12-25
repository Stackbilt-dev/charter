/**
 * Review findings on the rules that name a file (#437): each test here failed
 * before its fix. The ordinary cases are in adf-path-rules.test.ts.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfContextCommand } from '../commands/adf-context';
import { buildPreflight, formatPreflight } from '../commands/adf-preflight';
import type { BindingRule } from '../commands/adf-preflight';
import { parseManifest, parseAdf } from '@stackbilt/adf';
import { mentionNames, pathMentions, quotedSpacedPaths, repoFileIndex } from '../commands/adf-path-rules';
import type { PathRule } from '../commands/adf-path-rules';
import { clearPathTokenRootCache } from '../commands/adf-path-tokens';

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
/** The `Binds:` lines of the text answer, without the label and the padding. */
const bindsLines = (file: string): string[] => {
  const text = runText(['--files', file]);
  const end = text.findIndex(l => l.startsWith('Headroom:'));
  return text.slice(0, end).join('\n').replace(/^Binds: {5}/, '').split(/\n {11}(?=\S+ → |unknown )/);
};

const MANIFEST = 'ADF: 0.1\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - cmd.adf (Triggers on: cmd)\n';
const CORE = 'ADF: 0.1\nCONTEXT:\n  - A project\n';

/** A temp project (no git) with `.ai/` and the given files, padded so that no folder is a quarter of it. */
function project(files: Record<string, string>): string {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-path-review-')));
  tempDirs.push(tmp);
  const all: Record<string, string> = { '.ai/manifest.adf': MANIFEST, '.ai/core.adf': CORE, ...files };
  for (let i = 0; i < 30; i++) all[`pad/${i}.md`] = 'x';
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), text);
  }
  process.chdir(tmp);
  return tmp;
}
const cmd = (...lines: string[]): string => ['ADF: 0.1', ...lines, ''].join('\n');
const coreRule = (rule: string): string => `ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - ${rule}\n`;

describe('a test with no command says the real reason', () => {
  const why = 'no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown';
  // Not `test/merge.ts`: a test with the file's name is placed by its name (#437), and this is about one known only by its folder.
  const files = {
    'package.json': '{"type":"module","scripts":{"test":"node --test"}}',
    'src/merge.ts': 'export function merge(a: number, b: number) { return a + b; }\n',
    'test/sums.ts': "import test from 'node:test';\nimport { merge } from '../src/merge.js';\ntest('m', () => { merge(1, 2); });\n",
  };

  it('gives the unknown runner as the reason in the text, the next action and commandNote alike', () => {
    project(files);
    expect(runText(['--files', 'src/merge.ts'])).toEqual([
      'Nothing binds src/merge.ts: no on-demand module or ceiling applies. Default modules only.',
      'Run first: no command; the first test is "test/sums.ts"',
      `           (calls merge (3); ${why})`,
    ]);
    const out = runJson(['--files', 'src/merge.ts']);
    expect((out.tests as Array<{ commandNote?: string }>)[0].commandNote).toBe(`Not shown as a command: ${why}.`);
    expect(out.nextActions).toEqual([`The first test is "test/sums.ts", with no command shown because ${why}: calls merge (3)`]);
  });

  it('says it on the full answer too, for the nearest transitive test as well', () => {
    project({ ...files, 'src/cmd/merge.ts': files['src/merge.ts'], 'test/sums.ts': files['test/sums.ts'].replace('../src/', '../src/cmd/'), '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', '  - R') });
    const text = runText(['--files', 'src/cmd/merge.ts']).join('\n');
    expect(text).toContain(`(calls merge (3); ${why})`);
    expect(text).not.toContain('read specially');
  });
});

describe('a name that one file has binds only that file', () => {
  const repo = repoFileIndex(['src/parser.ts', 'docs/README.md', 'web/package.json', 'a.md']);

  it('does not bind a file that is not there yet to the rule of the one that is', () => {
    expect(mentionNames('parser.ts', 'src/parser.ts', repo)).toBe('name');
    expect(mentionNames('parser.ts', 'lib/parser.ts', repo)).toBeNull();
    expect(mentionNames('src/parser.ts', 'lib/src/parser.ts', repo)).toBeNull();
  });

  it('reads a root file named without a folder the same way', () => {
    // `README.md` is docs/README.md here, not a root README.md that is still to be written.
    expect(mentionNames('README.md', 'README.md', repo)).toBeNull();
    expect(mentionNames('a.md', 'a.md', repo)).toBe('file');
    // No file has the name: the rule can only mean the file asked about.
    expect(mentionNames('NEW.md', 'NEW.md', repo)).toBe('file');
    // From the folder that holds `.ai/`, the file is known by its path from the repo root.
    expect(mentionNames('package.json', 'package.json', repo, true, 'web/package.json')).toBe('file');
  });

  it('answers "Nothing binds" for the new file', () => {
    project({ '.ai/core.adf': coreRule('`parser.ts` is generated, do not edit'), 'src/parser.ts': 'export const a = 1;\n' });
    expect(runText(['--files', 'lib/parser.ts'])[0]).toMatch(/^Nothing binds lib\/parser\.ts/);
    expect(runText(['--files', 'src/parser.ts'])[0]).toContain('names parser.ts');
  });
});

describe('underscores that belong to a name stay', () => {
  it('keeps them in backticks, and around a path that has more of them', () => {
    expect(pathMentions('Never edit `__tests__/__snapshots__`')).toEqual(['__tests__/__snapshots__']);
    // Outside backticks they may be emphasis too: both readings, the name as written first.
    expect(pathMentions('Never edit __tests__/__snapshots__')).toEqual(['__tests__/__snapshots__', 'tests__/__snapshots']);
    expect(pathMentions('Never edit "__mocks__/__data__/"')).toEqual(['__mocks__/__data__/']);
    expect(pathMentions('Never edit `_gen_/a.ts_`')).toEqual(['_gen_/a.ts_']);
    expect(pathMentions('Never edit `*src/a.ts*`')).toEqual(['*src/a.ts*']);
    // Emphasis outside backticks is still taken off.
    expect(pathMentions('Keep __src/a.ts__ and _src/b.ts_ and **`src/c.ts`**')).toEqual(['src/c.ts', 'src/a.ts', 'src/b.ts']);
  });

  it('still reads italics around a path with an underscore in it', () => {
    expect(pathMentions('Never edit _src/my_file.ts_')).toEqual(['_src/my_file.ts_', 'src/my_file.ts']);
    expect(pathMentions('Never edit __src/my__file.ts__')).toContain('src/my__file.ts');
    project({ '.ai/core.adf': coreRule('Never edit _src/my_file.ts_'), 'src/my_file.ts': '' });
    expect(runText(['--files', 'src/my_file.ts'])[0]).toBe('Binds:     core.adf → "Never edit _src/my_file.ts_"  (.ai/core.adf:3, names src/my_file.ts)');
  });

  it('binds a snapshot folder named in backticks', () => {
    project({ '.ai/core.adf': coreRule('Never edit `__tests__/__snapshots__`'), '__tests__/__snapshots__/x.snap': 's' });
    expect(runText(['--files', '__tests__/__snapshots__/x.snap'])[0]).toContain('names __tests__/__snapshots__)');
  });
});

describe('the file is read by its name on disk', () => {
  const foldsCase = fs.existsSync(__filename.toUpperCase()) && fs.existsSync(__filename.toLowerCase());

  it.runIf(foldsCase)('binds src/A.ts to the rule that names src/a.ts where the disk ignores case', () => {
    project({ '.ai/core.adf': coreRule('Never edit src/a.ts'), 'src/a.ts': '' });
    for (const asked of ['src/A.ts', 'SRC/a.ts']) {
      expect(runText(['--files', asked])[0], asked).toBe('Binds:     core.adf → "Never edit src/a.ts"  (.ai/core.adf:3, names src/a.ts)');
    }
  });

  it.runIf(!foldsCase)('keeps src/A.ts and src/a.ts apart where the disk does', () => {
    project({ '.ai/core.adf': coreRule('Never edit src/a.ts'), 'src/a.ts': '' });
    expect(runText(['--files', 'src/A.ts'])[0]).toMatch(/^Nothing binds src\/A\.ts/);
  });

  it.runIf(foldsCase)('keeps the name as asked too: after a case-only rename git and the rules still have it', () => {
    project({ '.ai/core.adf': `ADF: 0.1\nCONSTRAINTS [load-bearing]:\n  - Never edit src/a.ts\n  - Keep src/A.ts small\n`, 'src/A.ts': '' });
    const rules = runJson(['--files', 'src/a.ts']).pathRules as PathRule[];
    // Each rule once, and the file once in `for`, though it was read in two spellings.
    expect(rules.map(r => [r.rule, r.names, r.for])).toEqual([
      ['Never edit src/a.ts', 'src/a.ts', ['src/a.ts']],
      ['Keep src/A.ts small', 'src/A.ts', ['src/a.ts']],
    ]);
  });

  it('still binds a file that is not on disk by the path as asked', () => {
    project({ '.ai/core.adf': coreRule('Never add src/new.ts') });
    expect(runText(['--files', 'src/new.ts'])[0]).toContain('names src/new.ts)');
  });
});

describe('a rule on the header line above a list', () => {
  const header = 'CONSTRAINTS [load-bearing]: Header rule keep exit codes';

  it('is printed, once and with its line, whether or not another rule names the file', () => {
    project({ '.ai/cmd.adf': cmd(header, '  - Never edit src/cmd/run.ts', '  - Never log secrets'), 'src/cmd/run.ts': '', 'src/cmd/other.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual([
      'cmd.adf → "Never edit src/cmd/run.ts"  (.ai/cmd.adf:3, names src/cmd/run.ts)',
      'cmd.adf → "Header rule keep exit codes"  (.ai/cmd.adf:2)',
      'cmd.adf → "Never log secrets"  (.ai/cmd.adf:4)',
    ]);
    expect(bindsLines('src/cmd/other.ts')).toEqual([
      'cmd.adf → "Header rule keep exit codes"  (.ai/cmd.adf:2)',
      'cmd.adf → "Never edit src/cmd/run.ts"  (.ai/cmd.adf:3)',
      'cmd.adf → "Never log secrets"  (.ai/cmd.adf:4)',
    ]);
    const out = runJson(['--files', 'src/cmd/other.ts']);
    expect((out.rules as BindingRule[]).map(r => [r.rule, r.line])).toEqual([['Header rule keep exit codes', 2], ['Never edit src/cmd/run.ts', 3], ['Never log secrets', 4]]);
    expect(out.nextActions).toEqual(['Follow the 3 load-bearing rules in cmd.adf (.ai/cmd.adf)']);
  });

  it('is printed once when it names the file itself', () => {
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]: Never hand-edit src/cmd/run.ts', '  - Never log secrets'), 'src/cmd/run.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual([
      'cmd.adf → "Never hand-edit src/cmd/run.ts"  (.ai/cmd.adf:2, names src/cmd/run.ts)',
      'cmd.adf → "Never log secrets"  (.ai/cmd.adf:3)',
    ]);
  });

  it('leaves the rules of an advisory section out, as before', () => {
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS: Header note', '  - An item'), 'src/cmd/run.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual(['cmd.adf (no load-bearing rules)']);
  });
});

describe('a rule is printed once', () => {
  const wrapped = ['  - Never hand-edit src/cmd/run.ts because', '    the sync job owns it'];
  const named = 'cmd.adf → "Never hand-edit src/cmd/run.ts because the sync job owns it"  (.ai/cmd.adf:3, names src/cmd/run.ts)';

  it('also when it wraps, and the section\'s other rules stay', () => {
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', ...wrapped), 'src/cmd/run.ts': '', 'src/cmd/other.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual([named]);
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', ...wrapped, '  - Never log secrets'), 'src/cmd/run.ts': '', 'src/cmd/other.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual([named, 'cmd.adf → "Never log secrets"  (.ai/cmd.adf:2)']);
    // No rule names this file: the block is printed as it always was, whole.
    const other = bindsLines('src/cmd/other.ts');
    expect(other).toHaveLength(1);
    expect(other[0]).toMatch(/Never hand-edit src\/cmd\/run\.ts because\s+the sync job owns it\s+- Never log secrets/);
  });

  it('also a `path: note` row, and the other rows stay', () => {
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', '  src/cmd/run.ts:   generated file', '  a: b'), 'src/cmd/run.ts': '' });
    expect(bindsLines('src/cmd/run.ts')).toEqual([
      'cmd.adf → "src/cmd/run.ts:   generated file"  (.ai/cmd.adf:3, names src/cmd/run.ts)',
      'cmd.adf → "a: b"  (.ai/cmd.adf:2)',
    ]);
  });

  it('but a rule with other words is another rule, and is printed', () => {
    project({ '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', '  - Never edit src/cmd/run.ts', '  - Never edit src/cmd/run.ts by hand', '', 'RULES [load-bearing]:', '  - Never edit src/cmd/run.ts'), 'src/cmd/run.ts': '' });
    const lines = bindsLines('src/cmd/run.ts');
    expect(lines.filter(l => l.includes('"Never edit src/cmd/run.ts"'))).toHaveLength(2);
    expect(lines.filter(l => l.includes('"Never edit src/cmd/run.ts by hand"'))).toHaveLength(1);
    expect(lines).toHaveLength(3);
    expect((runJson(['--files', 'src/cmd/run.ts']).pathRules as PathRule[])).toHaveLength(3);
  });
});

describe('a rule that names one of several files', () => {
  const rule = 'Every command must be registered in src/cmd/run.ts';
  const files = { '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', `  - ${rule}`, '  - Never log'), 'src/cmd/run.ts': '', 'src/cmd/other.ts': '' };
  const binds = (asked: string): string[] => runText(['--files', asked]).filter(l => l.includes(' → "'));

  it('stays listed as the module\'s rule for the files it does not name', () => {
    project(files);
    expect(binds('src/cmd/other.ts,src/cmd/run.ts').map(l => l.slice(11))).toEqual([
      `cmd.adf → "${rule}"  (.ai/cmd.adf:3, names src/cmd/run.ts) for src/cmd/run.ts`,
      `cmd.adf → "${rule}"  (.ai/cmd.adf:3)`,
      'cmd.adf → "Never log"  (.ai/cmd.adf:4)',
    ]);
  });

  it('is printed once when it names every file the module is for', () => {
    project({ ...files, '.ai/cmd.adf': cmd('CONSTRAINTS [load-bearing]:', '  - Keep `src/cmd/` small', '  - Never log'), 'docs/a.md': '' });
    expect(binds('src/cmd/other.ts,src/cmd/run.ts').map(l => l.slice(11))).toEqual([
      'cmd.adf → "Keep `src/cmd/` small"  (.ai/cmd.adf:3, names src/cmd/)',
      'cmd.adf → "Never log"  (.ai/cmd.adf:4)',
    ]);
    // A file the module is not for does not bring the module's copy back.
    expect(binds('src/cmd/other.ts,src/cmd/run.ts,docs/a.md').filter(l => l.includes('Keep `src/cmd/` small'))).toHaveLength(1);
  });
});

describe('a block of text that is not a list stays whole', () => {
  const setup = (...lines: string[]): void => {
    project({ '.ai/cmd.adf': cmd(...lines), 'src/cmd/run.ts': '', 'src/cmd/other.ts': '' });
  };

  it('does not cut prose that wraps at the margin into rules', () => {
    setup('CONSTRAINTS [load-bearing]:', '  Never edit src/cmd/run.ts unless', '  the release manager agrees', '  Never log');
    expect(bindsLines('src/cmd/run.ts')).toEqual(['cmd.adf → "Never edit src/cmd/run.ts unless the release manager agrees Never log"  (.ai/cmd.adf:3, names src/cmd/run.ts)']);
    const other = bindsLines('src/cmd/other.ts');
    expect(other).toHaveLength(1);
    expect(other[0]).toMatch(/^cmd\.adf → "Never edit src\/cmd\/run\.ts unless\s+the release manager agrees\s+Never log"/);
  });

  it('does not print the marks of a code fence as rules', () => {
    setup('CONSTRAINTS [load-bearing]:', '  - Never edit src/cmd/run.ts', '  ```', '  pnpm x', '  ```', '  - Never log');
    expect(bindsLines('src/cmd/run.ts')).toEqual(['cmd.adf → "- Never edit src/cmd/run.ts ``` pnpm x ``` - Never log"  (.ai/cmd.adf:3, names src/cmd/run.ts)']);
  });

  it('keeps the header line\'s text with prose below it, and apart from bullets below it', () => {
    setup('CONSTRAINTS [load-bearing]: Header rule', '  Never edit src/cmd/run.ts', '  Never log');
    expect(bindsLines('src/cmd/run.ts')).toEqual(['cmd.adf → "Header rule Never edit src/cmd/run.ts Never log"  (.ai/cmd.adf:2, names src/cmd/run.ts)']);
    setup('CONSTRAINTS [load-bearing]: Header rule', '  - Never edit src/cmd/run.ts because', '    the sync owns it', '  - Never log');
    expect(bindsLines('src/cmd/run.ts')).toEqual([
      'cmd.adf → "Never edit src/cmd/run.ts because the sync owns it"  (.ai/cmd.adf:3, names src/cmd/run.ts)',
      'cmd.adf → "Header rule"  (.ai/cmd.adf:2)',
      'cmd.adf → "Never log"  (.ai/cmd.adf:2)',
    ]);
  });
});

describe('globs left unchecked are said next to the rules that bind', () => {
  it('adds a line under Binds, and keeps the JSON key', () => {
    const root = project({ '.ai/core.adf': coreRule('Never edit src/a.ts'), 'src/a.ts': '' });
    const manifest = parseManifest(parseAdf(MANIFEST));
    const p = buildPreflight('.ai', manifest, ['core.adf'], ['src/a.ts'], root, root);
    expect(formatPreflight(manifest, ['core.adf'], p, ['src/a.ts']).join('\n')).not.toContain('unknown whether');
    const text = formatPreflight(manifest, ['core.adf'], { ...p, pathRulesUnchecked: ['src/*a*.ts', 'src/*b*.ts'] }, ['src/a.ts']);
    expect(text.slice(0, 3)).toEqual([
      'Binds:     core.adf → "Never edit src/a.ts"  (.ai/core.adf:3, names src/a.ts)',
      '           unknown whether more rules bind: 2 globs in .ai/ rules match but were not checked to the end (first: src/*a*.ts), because Charter reached its limit for glob matching',
      'Headroom:  no ceiling tracks this file',
    ]);
  });
});

describe('one long line cannot stall the answer', () => {
  const N = 100_000;

  it('reads the text after a quote that nothing closes', () => {
    // Read once from each opening quote to the end of the line, the first one hid everything after it.
    expect(pathMentions('\u201Cnever closed, see src/a.ts and \u201Csrc/b.ts\u201D')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(quotedSpacedPaths('\u201Cnever closed and \u201Cmy dir/a.ts\u201D')).toEqual(['my dir/a.ts']);
    expect(pathMentions(`see src/a.ts${'.'.repeat(300)} and src/b.ts?!`)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('takes time in proportion to the line', () => {
    const hostile: Array<[string, string]> = [
      ['unclosed curly quotes', '\u201C'.repeat(N)],
      ['a quote, then text', `\u201C${'a b '.repeat(N / 4)}`],
      ['dots inside a word', `a${'.'.repeat(N)}x`],
      ['dots and colons', `src/a.ts${'.:'.repeat(N / 2)}x`],
      ['underscores', '_'.repeat(N)],
      ['stars', '*'.repeat(N)],
      ['backticks', '`'.repeat(N)],
      ['straight quotes', '"a'.repeat(N / 2)],
      ['brackets', '['.repeat(N)],
      ['commas', 'a,'.repeat(N / 2)],
    ];
    for (const [name, line] of hostile) {
      const start = Date.now();
      pathMentions(line);
      quotedSpacedPaths(line);
      // Milliseconds when linear; the two regular expressions this replaced took 6 to 8 seconds.
      expect(Date.now() - start, name).toBeLessThan(2000);
    }
  });
});
