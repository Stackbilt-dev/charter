/**
 * #552: a header Charter cannot read takes its rules out of what agents get.
 * The commands that give them context say so, with the file and the line.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { adfCommand } from '../commands/adf';
import { registerTools } from '../commands/serve';
import { EXIT_CODE, type CLIOptions } from '../index';

const base = { configPath: '.charter', ciMode: false, yes: true };
const json: CLIOptions = { ...base, format: 'json' };
const text: CLIOptions = { ...base, format: 'text' };
const LOST = 'ADF: 0.1\n\nconstraints:\n  - NEVER deploy\n\nCONTEXT:\n  - ok\n';
const ABSORBED = 'ADF: 0.1\n\nCONTEXT:\n  - ok\n\nCONSTRAINTS (core):\n  - NEVER deploy\n';
const CLEAN = 'ADF: 0.1\n\nCONTEXT:\n  - ok\n';
const DROPPED = /^ *(?:\[warn\] )?\.ai\/core\.adf has text above its first section.*line 3: "constraints:" \(write it as "CONSTRAINTS:"\)/;
const LEFT_OUT = 'Charter leaves it out of the context it gives, so read it in the file.';

let tmp: string;
let cwd: string;
let out: string[];
let err: string[];
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-unread-context-'));
  process.chdir(tmp);
  execFileSync('git', ['init', '-q', '.']);
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
  vi.spyOn(console, 'error').mockImplementation((s: string) => void err.push(s));
  vi.spyOn(console, 'warn').mockImplementation((s: string) => void err.push(s));
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
  fs.mkdirSync('.ai');
  write('manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - web.adf (Triggers on: react)\n  - api.adf (Triggers on: hono)\n');
  write('core.adf', LOST);
  write('web.adf', CLEAN);
  write('api.adf', CLEAN);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (name: string, content: string) => fs.writeFileSync(path.join('.ai', name), content);
const run = async (options: CLIOptions, ...args: string[]) => {
  out = [];
  err = [];
  const code = await adfCommand(options, args);
  return { code, out: out.join('\n'), err: err.join('\n') };
};
const lines = (s: string) => s.split('\n').filter(l => l.includes('[warn]'));

const COMMANDS: Array<[string, string[]]> = [
  ['bundle', ['bundle', '--task', 'react page']],
  ['context --keywords', ['context', '--keywords', 'react']],
  ['context --files that bind', ['context', '--files', 'src/react/a.tsx']],
  ['context --files that nothing binds', ['context', '--files', 'notes.txt']],
  ['context --bundle', ['context', '--files', 'src/react/a.tsx', '--bundle']],
];

describe('bundle and context (#552)', () => {
  it.each(COMMANDS)('%s warns, in text and JSON, and exits 0', async (_name, args) => {
    const plain = await run(text, ...args);
    expect(plain.code).toBe(EXIT_CODE.SUCCESS);
    const warned = lines(args.includes('--bundle') ? plain.err : plain.out);
    expect(warned).toEqual([expect.stringMatching(DROPPED)]);
    expect(warned[0]).toContain(LEFT_OUT);

    const data = JSON.parse((await run(json, ...args)).out);
    expect(data.unreadText).toEqual([expect.stringMatching(DROPPED)]);
  });

  it.each(COMMANDS)('%s says nothing when every line is read', async (_name, args) => {
    write('core.adf', CLEAN);
    const plain = await run(text, ...args);
    expect(plain.out + plain.err).not.toContain('[warn]');
    expect(JSON.parse((await run(json, ...args)).out)).not.toHaveProperty('unreadText');
  });

  it('keeps the stdout of context --bundle a pure ADF document', async () => {
    const { out: stdout } = await run(text, 'context', '--keywords', 'react', '--bundle');
    expect(stdout).toMatch(/^ADF: 0\.1\n/);
    expect(stdout).not.toContain('warn');
  });

  it('names an absorbed header, the manifest and a resolved module, not one that is not loaded', async () => {
    write('core.adf', ABSORBED);
    write('web.adf', LOST);
    write('api.adf', LOST);
    fs.writeFileSync('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf-8').replace('\n\n', '\n\n# Modules\n\n'));
    const { unreadText } = JSON.parse((await run(json, 'context', '--keywords', 'react')).out);
    expect(unreadText).toEqual([
      expect.stringContaining('.ai/manifest.adf has text above'),
      expect.stringMatching(/^\.ai\/core\.adf has a line that looks like a section header.*line 6: "CONSTRAINTS \(core\):"/),
      expect.stringContaining('.ai/web.adf has text above'),
    ]);
    expect(unreadText[1]).not.toContain(LEFT_OUT);
  });

  it('gives the same location from a subdirectory', async () => {
    fs.mkdirSync('src');
    process.chdir('src');
    const { unreadText } = JSON.parse((await run(json, 'context', '--keywords', 'react', '--ai-dir', '../.ai')).out);
    expect(unreadText).toEqual([expect.stringMatching(DROPPED)]);
  });
});

describe('compile (#552)', () => {
  it('warns on stderr in every mode, without a change to its output or exit code', async () => {
    write('web.adf', LOST); // Not compiled, so not named
    for (const args of [['claude'], ['claude', '--write'], ['claude', '--check'], ['all', '--check']]) {
      for (const options of [text, json]) {
        const result = await run(options, 'compile', '--target', ...args);
        expect(result.code).toBe(EXIT_CODE.SUCCESS);
        expect(result.out).not.toContain('above its first section');
        expect(result.err.match(/above its first section/g)).toHaveLength(1);
        expect(result.err).toMatch(/core\.adf.*It is not in the compiled files\./);
      }
    }
    write('core.adf', CLEAN);
    expect((await run(text, 'compile', '--target', 'claude')).err).toBe('');
  });
});

const LIMIT = (header: string) => `ADF: 0.1\n\n${header}\n  a_loc: 1 / 2 [lines]\n\nCONTEXT:\n  - ok\n`;
const limitFixture = () => {
  fs.appendFileSync('.ai/manifest.adf', '\nMETRICS:\n  A_LOC: a.ts\n');
  fs.writeFileSync('a.ts', 'a\nb\nc\n');
};

describe('evidence (#552)', () => {
  it('says that a limit was not checked, with the same verdict and exit code', async () => {
    limitFixture();
    write('core.adf', LIMIT('METRICS [load bearing]:'));
    const plain = await run({ ...text, ciMode: true }, 'evidence', '--auto-measure');
    expect(plain.code).toBe(EXIT_CODE.SUCCESS);
    expect(plain.out).toMatch(/Verdict: PASS\n +\[warn\] \.ai\/core\.adf has text above.*A limit there is not checked\./);
    expect(JSON.parse((await run(json, 'evidence', '--auto-measure')).out)).toMatchObject({ allPassing: true, unreadText: [expect.stringContaining('A limit there')] });

    // Further down the file, the header and its limit are text of the section above
    write('core.adf', 'ADF: 0.1\n\nCONTEXT:\n  - ok\n\nmetrics:\n  a_loc: 1 / 2 [lines]\n');
    const below = await run({ ...json, ciMode: true }, 'evidence', '--auto-measure');
    expect(below.code).toBe(EXIT_CODE.SUCCESS);
    expect(JSON.parse(below.out).unreadText).toEqual([expect.stringMatching(/line 6: "metrics:" \(write it as "METRICS:"\)\. A limit there is not checked\.$/)]);

    write('core.adf', LIMIT('METRICS [load-bearing]:'));
    const read = await run({ ...json, ciMode: true }, 'evidence', '--auto-measure');
    expect(read.code).toBe(EXIT_CODE.POLICY_VIOLATION);
    expect(JSON.parse(read.out)).not.toHaveProperty('unreadText');
  });
});

describe('the MCP server (#552)', () => {
  type Reply = { content: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
  const reply = async (name: string, input: unknown) => {
    const tools = new Map<string, (input: unknown) => Promise<Reply>>();
    registerTools({ registerTool: (n: string, _c: unknown, h: never) => void tools.set(n, h) } as unknown as McpServer, path.resolve('.ai'), json, 'test-session');
    return tools.get(name)!(input);
  };
  const call = async (name: string, input: unknown) => (await reply(name, input)).content.map(c => c.text);

  it('getProjectState does not just say that all constraints pass', async () => {
    limitFixture();
    write('api.adf', LIMIT('METRICS [load bearing]:'));
    write('core.adf', CLEAN);
    const state = await reply('getProjectState', {});
    expect(state.content[0].text).toMatch(/All constraints pass[^]*\[warn\] \.ai\/api\.adf has text above.*A limit there is not checked\./);
    expect(state.structuredContent!.unreadText).toHaveLength(1);
    write('api.adf', LIMIT('METRICS [load-bearing]:'));
    const read = await reply('getProjectState', {});
    expect(read.structuredContent).toMatchObject({ allPassing: false });
    expect(read.structuredContent).not.toHaveProperty('unreadText');
    expect(read.content[0].text).not.toContain('[warn]');
  });

  it('getProjectContext adds the warning, and no item without one', async () => {
    const task = await call('getProjectContext', { task: 'react' });
    expect(task).toHaveLength(2);
    expect(task[0]).toMatch(/^ADF: 0\.1/);
    expect(task[1]).toMatch(DROPPED);

    const files = await call('getProjectContext', { files: ['notes.txt'] });
    expect(files).toHaveLength(2);
    expect(lines(files[0])).toEqual([expect.stringMatching(DROPPED)]);
    expect(JSON.parse(files[1]).unreadText).toEqual([expect.stringMatching(DROPPED)]);

    write('core.adf', CLEAN);
    expect(await call('getProjectContext', { task: 'react' })).toHaveLength(1);
    expect(JSON.parse((await call('getProjectContext', { files: ['notes.txt'] }))[1])).not.toHaveProperty('unreadText');
  });

  it('getArchitecturalDecisions does not just say that there are no constraints', async () => {
    expect(await call('getArchitecturalDecisions', {})).toEqual(['No CONSTRAINTS found in core.adf.', expect.stringMatching(DROPPED)]);
    write('core.adf', 'ADF: 0.1\n\nCONSTRAINTS:\n  - NEVER deploy\n');
    expect(await call('getArchitecturalDecisions', {})).toEqual(['- NEVER deploy']);
  });
});
