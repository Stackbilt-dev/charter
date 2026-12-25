/**
 * #507: the local telemetry log stored every task word and whole `--flag=value` arguments, so a password
 * or a token typed into a task or a flag ended up in `.charter/telemetry/events.ndjson`. It now stores only
 * names Charter defines (commands, subcommands, flags, formats) and the triggers a task matched; the words
 * themselves only when `.charter/config.json` sets `telemetry.keepUnmatchedKeywords`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../index';
import { extractFlagNames, inferCommandPath, recordedWords } from '../telemetry';
import { KNOWN_COMMANDS, KNOWN_FLAGS, KNOWN_SUBCOMMANDS } from '../known-args';
import { adfSuggestCommand } from '../commands/adf-suggest';
import { registerTools } from '../commands/serve';

const originalCwd = process.cwd();
let tmp: string;
const LOG = path.join('.charter', 'telemetry', 'events.ndjson');

const MANIFEST = `ADF: 0.1

📦 DEFAULT_LOAD:
  - core.adf

📂 ON_DEMAND:
  - security.adf (Triggers on: password, Rotate)
`;

const MODULE = `ADF: 0.1

📋 CONTEXT:
  - A rule
`;

function events(): Array<Record<string, unknown>> {
  return fs.readFileSync(LOG, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

function keepUnmatched(on: boolean): void {
  fs.writeFileSync(path.join('.charter', 'config.json'), JSON.stringify({ telemetry: { keepUnmatchedKeywords: on } }));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-telemetry-contents-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.mkdirSync('.charter');
  fs.writeFileSync(path.join('.ai', 'manifest.adf'), MANIFEST);
  fs.writeFileSync(path.join('.ai', 'core.adf'), MODULE);
  fs.writeFileSync(path.join('.ai', 'security.adf'), MODULE);
  vi.stubEnv('CHARTER_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const command = (): Record<string, unknown> | undefined => events().find((e) => e.eventType === 'command');
const resolution = (): Record<string, unknown> | undefined => events().find((e) => e.eventType === 'adf.resolution');
const rawLog = (): string => fs.readFileSync(LOG, 'utf-8').toLowerCase();

describe('the command line (#507)', () => {
  it('stores the flags Charter defines by name, and no other argument', () => {
    expect(extractFlagNames(['score', '--ai-dir=SECRET', '--format', 'json', '-h', '--task=a=b', '--ai-dir=other'])).toEqual(['--ai-dir', '--format', '-h', '--task']);
    expect(extractFlagNames(['score', '--token=SECRET123', '-Sup3rSecret', '--hunter2', '- rotate hunter2', '--', '-'])).toEqual([]);
    expect(extractFlagNames(['adf', '--Task', '--task hunter2', '--task\nhunter2'])).toEqual([]);
  });

  it.each([
    ['a value given with =', ['score', '--ai-dir=hunter2'], ['--ai-dir']],
    ['an unknown flag and its value', ['score', '--token', '-hunter2'], []],
    ['a task that starts with a dash', ['adf', 'bundle', '--task', '- fix the key hunter2'], ['--task']],
    ['keywords that start with a dash', ['adf', 'context', '--keywords', '--hunter2'], ['--keywords']],
  ])('keeps %s out of the log of a real run', async (_name, args, flags) => {
    await run(args);
    expect(rawLog()).not.toContain('hunter2');
    expect(command()?.flags).toEqual(flags);
  });

  it.each([
    ['an unknown command', ['hunter2'], { commandPath: 'unknown' }],
    ['an unknown adf subcommand', ['adf', 'hunter2'], { commandPath: 'adf.unknown' }],
    ['an unknown hook subcommand', ['hook', 'hunter2'], { commandPath: 'hook.unknown' }],
    ['an unknown telemetry subcommand', ['telemetry', 'hunter2'], { commandPath: 'telemetry.unknown' }],
    ['an unknown format', ['score', '--format', 'hunter2'], { commandPath: 'score', format: 'unknown' }],
    ['a positional argument', ['blast', 'hunter2.ts'], { commandPath: 'blast' }],
  ])('keeps %s out of the log of a failed run', async (_name, args, expected) => {
    await run(args).catch(() => undefined);
    expect(rawLog()).not.toContain('hunter2');
    expect(command()).toMatchObject(expected);
  });

  it('still names every command and subcommand Charter has', () => {
    expect(inferCommandPath([])).toBe('quickstart');
    expect(inferCommandPath(['--ci'])).toBe('quickstart');
    expect(inferCommandPath(['adf', '--help'])).toBe('adf');
    for (const name of KNOWN_COMMANDS) expect(inferCommandPath([name])).toBe(name);
    for (const [name, subs] of KNOWN_SUBCOMMANDS) for (const sub of subs) expect(inferCommandPath([name, sub])).toBe(`${name}.${sub}`);
  });
});

/** known-args.ts against the source, so a new flag or command is not dropped from the log unnoticed. */
describe('known-args.ts', () => {
  const src = path.join(__dirname, '..');
  const read = (file: string): string => fs.readFileSync(path.join(src, file), 'utf-8');
  const all = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))].sort();

  // Flags Charter passes to other programs (git, gh, npm, pnpm, sh), or names in a message.
  const FOREIGN_FLAGS = new Set([
    '--literal-pathspecs', '--abbrev-ref', '--bool', '--branch', '--cached', '--count', '--error-unmatch', '--exclude-standard', '--first-parent',
    '--get', '--git-dir', '--git-path', '--icase-pathspecs', '--is-inside-work-tree', '--json', '--limit', '--name-only',
    '--no', '--no-frozen-lockfile', '--no-index', '--no-merges', '--non-matching', '--oneline', '--others', '--short',
    '--show-cdup', '--show-prefix', '--show-toplevel', '--state', '--stdin', '--verify', '-n', '-q', '-z',
    // git log for a file's history (file-history.ts)
    '--full-diff', '--name-status', '--no-renames', '-c', '--no-ext-diff', '--no-pager', '--no-show-signature', '--no-textconv',
  ]);
  const sources = (dir: string): string[] => fs.readdirSync(path.join(src, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? (entry.name === '__tests__' ? [] : sources(`${dir}${entry.name}/`)) : entry.name.endsWith('.ts') ? [`${dir}${entry.name}`] : []);
  const code = (): string => sources('').filter((file) => file !== 'known-args.ts').map(read).join('\n');

  // Not seen: a flag in backticks, and one in FOREIGN_FLAGS that Charter starts to parse in a way the next test does
  // not look for (`a === '--json'`). Such a flag is only left out of the log.
  it('has every flag written in quotes in the source, unless it is listed as another program\'s, and no other', () => {
    const written = all(code(), /['"](--?[a-zA-Z][\w-]*)=?['"]/g);
    expect(written.length).toBeGreaterThan(100);
    // A flag listed as missing is new: add it to KNOWN_FLAGS if a user can give it to Charter, else to FOREIGN_FLAGS.
    expect(written.filter((flag) => !KNOWN_FLAGS.has(flag) && !FOREIGN_FLAGS.has(flag))).toEqual([]);
    expect([...KNOWN_FLAGS, ...FOREIGN_FLAGS].filter((flag) => !written.includes(flag))).toEqual([]);
  });

  it('does not count a flag read with getFlag or args.includes as another program\'s', () => {
    const parsed = all(code(), /(?:getFlag(?:Values)?\(\s*[\w.]+,\s*|\bargs\.(?:includes|indexOf)\(\s*)['"](--?[a-zA-Z][\w-]*)['"]/g);
    expect(parsed.length).toBeGreaterThan(70);
    expect(parsed.filter((flag) => FOREIGN_FLAGS.has(flag) || !KNOWN_FLAGS.has(flag))).toEqual([]);
  });

  it('has every flag the help text names', () => {
    const help = read('index.ts').split('const HELP = `')[1].split('`;')[0];
    expect(all(help, /(?<![\w-])(--?[a-z][\w-]*)/g).filter((flag) => flag.startsWith('--') && !KNOWN_FLAGS.has(flag))).toEqual([]);
  });

  it('has every command and subcommand that is dispatched, and no other', () => {
    const cases = (file: string, from: string): string[] => all(read(file).split(from)[1].split('default:')[0], /case '([a-z-]+)':/g);
    expect([...KNOWN_COMMANDS].sort()).toEqual(cases('index.ts', 'switch (command) {'));
    expect([...KNOWN_SUBCOMMANDS.get('adf')!].sort()).toEqual(cases('commands/adf.ts', 'switch (subcommand) {'));
    expect([...KNOWN_SUBCOMMANDS.get('telemetry')!].sort()).toEqual(cases('commands/telemetry.ts', 'switch (subcommand) {'));
    expect([...KNOWN_SUBCOMMANDS.get('hook')!].sort()).toEqual(all(read('commands/hook.ts'), /args\[0\] [!=]== '([a-z-]+)'/g));
  });
});

describe('task words (#507)', () => {
  it('stores the triggers that were matched, and how many other words were left out', async () => {
    await run(['adf', 'bundle', '--task', 'Rotate password hunter2 for AcmeCorp, acmecorp']);
    expect(rawLog()).not.toContain('hunter2');
    expect(rawLog()).not.toContain('acmecorp');
    expect(resolution()?.keywords).toEqual(['password', 'rotate']);
    expect(resolution()?.unmatchedKeywordsOmitted).toBe(2); // not "for", and AcmeCorp once
  });

  it('stores the trigger, not a longer word that matched it', async () => {
    await run(['adf', 'bundle', '--task', 'use Password123']);
    expect(rawLog()).not.toContain('password123');
    expect(resolution()?.keywords).toEqual(['password']);
    expect(resolution()?.unmatchedKeywordsOmitted).toBe(1); // "use"
    expect(resolution()?.triggerMatches).toEqual([
      { module: 'security.adf', trigger: 'password', matched: true, matchedKeywords: ['password'], loadReason: 'trigger' },
      { module: 'security.adf', trigger: 'Rotate', matched: false, matchedKeywords: [], loadReason: 'trigger' },
    ]);
  });

  it.each([[[]], [['--bundle']]])('does the same for adf context --keywords and --files %j', async (extra) => {
    await run(['adf', 'context', '--keywords', 'Password123 hunter2', '--files', 'src/AcmeCorp.ts', ...extra]);
    for (const word of ['hunter2', 'password123', 'acmecorp']) expect(rawLog()).not.toContain(word);
    expect(resolution()?.keywords).toEqual(['password']);
  });

  it('does the same for the MCP tool getProjectContext', async () => {
    const tools = new Map<string, (input: unknown) => Promise<{ isError?: boolean }>>();
    const server = { registerTool: (name: string, _config: unknown, handler: (input: unknown) => Promise<{ isError?: boolean }>) => tools.set(name, handler) };
    registerTools(server as never, path.resolve('.ai'), { configPath: '.charter', format: 'text', ciMode: false, yes: false }, 'session');
    const answer = await tools.get('getProjectContext')!({ task: 'Password123 hunter2', files: ['src/AcmeCorp.ts'] });
    expect(answer.isError).toBeUndefined();
    for (const word of ['hunter2', 'password123', 'acmecorp']) expect(rawLog()).not.toContain(word);
    expect(resolution()).toMatchObject({ source: 'mcp.getProjectContext', keywords: ['password'] });
  });

  it('stores every word as typed when the project keeps unmatched words', async () => {
    keepUnmatched(true);
    await run(['adf', 'bundle', '--task', 'Rotate Password123 hunter2']);
    expect(resolution()?.keywords).toEqual(['Rotate', 'Password123', 'hunter2']);
    expect(resolution()?.triggerMatches).toContainEqual(expect.objectContaining({ trigger: 'password', matchedKeywords: ['password123'] }));
    expect(resolution()).not.toHaveProperty('unmatchedKeywordsOmitted');
  });

  it('keeps only triggers unless the setting is exactly true, and stays silent on a bad config', () => {
    const matches = [{ module: 'security.adf', trigger: 'password', matched: true, matchedKeywords: ['password'], loadReason: 'trigger' as const }];
    keepUnmatched(false);
    expect(recordedWords('.charter', ['password', 'hunter2'], matches)).toEqual({ keywords: ['password'], unmatchedKeywordsOmitted: 1, triggerMatches: matches });
    fs.writeFileSync(path.join('.charter', 'config.json'), JSON.stringify({ telemetry: { keepUnmatchedKeywords: 'yes' } }));
    expect(recordedWords('.charter', ['password', 'hunter2'], matches).keywords).toEqual(['password']);
    fs.writeFileSync(path.join('.charter', 'config.json'), '{ not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(recordedWords('.charter', ['password', 'hunter2'], matches).keywords).toEqual(['password']);
    expect(recordedWords('.charter', ['password', 'the', ''], matches)).toEqual({ keywords: ['password'], triggerMatches: matches });
    expect(warn).not.toHaveBeenCalled();
  });
});

function suggest(format: 'json' | 'text'): string {
  const logs: string[] = [];
  vi.mocked(console.log).mockImplementation((msg: string) => { logs.push(msg); });
  expect(adfSuggestCommand({ configPath: '.charter', format, ciMode: false, yes: false }, ['--min-occurrences', '3'])).toBe(0);
  return logs.join('\n');
}

describe('adf suggest (#507)', () => {
  it('says how many words were not recorded and how to record them', async () => {
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'rotate widget']);
    const report = JSON.parse(suggest('json')) as { unmatchedKeywordsOmitted: number; nearMissKeywords: unknown[] };
    expect(report.unmatchedKeywordsOmitted).toBe(3);
    expect(report.nearMissKeywords).toEqual([]);
    const text = suggest('text');
    expect(text).toContain('Not counted here: 3 uses of a word that matched no trigger');
    expect(text).toContain('"keepUnmatchedKeywords": true');
  });

  it('does not count a word that a capitalized trigger matched as unmatched', async () => {
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'rotate']);
    expect(resolution()?.keywords).toEqual(['rotate']);
    expect(JSON.parse(suggest('json'))).toMatchObject({ nearMissKeywords: [], unmatchedKeywordsOmitted: 0 });
  });

  it('does not report an old unmatched word that a trigger added since matches', async () => {
    keepUnmatched(true);
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'password invoices widget']);
    expect((JSON.parse(suggest('json')) as { nearMissKeywords: Array<{ keyword: string }> }).nearMissKeywords.map((f) => f.keyword)).toEqual(['invoices', 'widget']);
    keepUnmatched(false);
    fs.writeFileSync(path.join('.ai', 'manifest.adf'), MANIFEST.replace('password,', 'password, Invoice,'));
    await run(['adf', 'bundle', '--task', 'password invoices widget']);
    const report = JSON.parse(suggest('json')) as { nearMissKeywords: Array<{ keyword: string }>; coOccurrenceCandidates: Array<{ keyword: string }> };
    expect(report.nearMissKeywords.map((f) => f.keyword)).toEqual(['widget']);
    expect(report.coOccurrenceCandidates.map((c) => c.keyword)).toEqual(['widget']);
  });

  // The steps of #515, with the real commands.
  describe('compares words with the triggers in the manifest now (#515)', () => {
    const setTriggers = (billing: string, audit = 'ledger'): void => fs.writeFileSync(path.join('.ai', 'manifest.adf'),
      MANIFEST.replace('security.adf (Triggers on: password, Rotate)', `billing.adf (Triggers on: ${billing})\n  - audit.adf (Triggers on: ${audit})`));
    const bundle = async (task: string, times: number): Promise<void> => {
      for (let i = 0; i < times; i++) expect(await run(['adf', 'bundle', '--task', task])).toBe(0);
    };
    const reported = (): { words: string[]; candidates: string[] } => {
      const report = JSON.parse(suggest('json')) as { nearMissKeywords: Array<{ keyword: string; occurrences: number }>; coOccurrenceCandidates: Array<{ keyword: string; module: string }> };
      return { words: report.nearMissKeywords.map((f) => `${f.keyword} ${f.occurrences}x`), candidates: report.coOccurrenceCandidates.map((c) => `${c.keyword} -> ${c.module}`) };
    };
    beforeEach(() => {
      for (const name of ['billing.adf', 'audit.adf']) fs.writeFileSync(path.join('.ai', name), MODULE);
      keepUnmatched(true);
    });

    it('reports a word that only a removed trigger would match', async () => {
      setTriggers('payment, Invoice');
      await bundle('invoice', 1);
      setTriggers('payment');
      await bundle('invoices ledger', 3);
      expect(reported()).toEqual({ words: ['invoices 3x'], candidates: ['invoices -> audit.adf'] });
    });

    it('does not report a word that a trigger matches which has not fired yet', async () => {
      setTriggers('payment');
      await bundle('invoices ledger', 3);
      setTriggers('payment, Invoice');
      expect(reported()).toEqual({ words: [], candidates: [] });
    });

    it('does not report a word that a trigger of another module than the first matches', async () => {
      setTriggers('payment');
      await bundle('invoices payment', 3);
      setTriggers('payment', 'ledger, invoice');
      expect(reported()).toEqual({ words: [], candidates: [] });
    });

    it.each([
      ['the module a trigger was moved to', 'ledger, invoice', ['widget -> audit.adf']],
      ['no module when the trigger was removed', 'ledger', []],
    ])('proposes a word for %s', async (_name, audit, candidates) => {
      setTriggers('payment, invoice');
      await bundle('invoice widget', 3);
      setTriggers('payment', audit);
      expect(reported()).toEqual({ words: ['widget 3x'], candidates });
      expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('Warning: '));
    });

    it.each([true, false])('does not count the matches of a removed trigger as misses (words kept: %s)', async (kept) => {
      keepUnmatched(kept);
      setTriggers('payment, Invoice');
      await bundle('invoice ledger', 3);
      setTriggers('payment');
      expect(reported()).toEqual({ words: [], candidates: [] });
    });
  });

  it('does not tell a project that keeps the words to turn that on', async () => {
    await run(['adf', 'bundle', '--task', 'rotate widget']);
    keepUnmatched(true);
    const text = suggest('text');
    expect(text).toContain('Not counted here: 1 use of a word');
    expect(text).toContain('left out while "keepUnmatchedKeywords" was off');
    expect(text).not.toContain('To record them');
  });

  it('finds the missing trigger once the project keeps unmatched words', async () => {
    keepUnmatched(true);
    for (let i = 0; i < 3; i++) await run(['adf', 'bundle', '--task', 'rotate widget']);
    const report = JSON.parse(suggest('json')) as { unmatchedKeywordsOmitted: number; nearMissKeywords: Array<{ keyword: string }> };
    expect(report.unmatchedKeywordsOmitted).toBe(0);
    expect(report.nearMissKeywords.map((f) => f.keyword)).toEqual(['widget']);
  });
});
