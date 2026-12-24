/**
 * #552: text above the first section header is not read, so a command that
 * rewrote the module deleted it and said [ok].
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { findUnreadLines } from '@stackbilt/adf';
import { CORE_SCAFFOLD, MANIFEST_SCAFFOLD, NAMED_MODULE_SCAFFOLDS, STATE_SCAFFOLD, adfCommand } from '../commands/adf';
import { doctorCommand } from '../commands/doctor';
import { registerTools } from '../commands/serve';
import { EXIT_CODE, type CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: true };
const LOST = '# Core\n\nconstraints:\n  - NEVER deploy\n\n';
const BODY = 'CONTEXT:\n  - ok\n\nMETRICS:\n  entry_loc: 1 / 500 [lines]\n';
const MANIFEST = 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n  - state.adf\n\nMETRICS:\n  ENTRY_LOC: a.ts\n';

let tmp: string;
let cwd: string;
let out: string[];
let err: string[];
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-unread-'));
  process.chdir(tmp);
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
  vi.spyOn(console, 'error').mockImplementation((s: string) => void err.push(s));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  fs.mkdirSync('.ai');
  write('manifest.adf', MANIFEST);
  write('state.adf', 'ADF: 0.1\n\nSTATE:\n  - ok\n');
  fs.writeFileSync('a.ts', 'a\nb\nc\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (name: string, text: string) => fs.writeFileSync(path.join('.ai', name), text);
const files = () => Object.fromEntries((fs.readdirSync('.', { recursive: true }) as string[]).sort()
  .filter(f => fs.statSync(f).isFile()).map(f => [f, fs.readFileSync(f, 'utf-8')]));
const REFUSED = /core\.adf has text above its first section.*line 1: "# Core"; line 3: "constraints:" \(write it as "CONSTRAINTS:"\).*The file was not changed/s;

describe('commands that rewrite a module refuse to delete text (#552)', () => {
  const VENDOR = '# P\n\n## Notes\n\nThe door is red.\n';
  it.each([
    ['fmt --write', ['fmt', '.ai/core.adf', '--write']],
    ['patch', ['patch', '.ai/core.adf', '--ops', '[{"op":"ADD_BULLET","section":"CONTEXT","value":"x"}]']],
    ['migrate', ['migrate']],
    ['migrate --dry-run', ['migrate', '--dry-run']],
    ['migrate append', ['migrate', '--merge-strategy', 'append']],
    ['migrate replace', ['migrate', '--merge-strategy', 'replace']],
    ['metrics recalibrate', ['metrics', 'recalibrate', '--auto-rationale']],
    ['metrics recalibrate --dry-run', ['metrics', 'recalibrate', '--auto-rationale', '--dry-run']],
  ])('%s', async (_name, args) => {
    write('core.adf', LOST + BODY);
    fs.writeFileSync('CLAUDE.md', VENDOR);
    const before = files();
    await expect((async () => adfCommand(options, args))()).rejects.toThrow(REFUSED);
    expect(files()).toEqual(before);

    write('core.adf', `ADF: 0.1\n\n${BODY}`);
    expect(await adfCommand(options, args)).toBe(EXIT_CODE.SUCCESS);
  });

  it.each([[[]], [['--dry-run']]])('tidy %j', async more => {
    fs.writeFileSync('CLAUDE.md', '# P\n');
    await adfCommand(options, ['migrate', '--no-backup']);
    fs.appendFileSync('CLAUDE.md', '\n## Notes\n\nThe door is red.\n');
    write('core.adf', LOST + BODY);
    const before = files();
    await expect((async () => adfCommand(options, ['tidy', ...more]))()).rejects.toThrow(REFUSED);
    expect(files()).toEqual(before);
  });

  it('create, for the manifest, before it writes the module', async () => {
    write('manifest.adf', `# Manifest\n\n${MANIFEST}`);
    const before = files();
    await expect((async () => adfCommand(options, ['create', 'infra']))()).rejects.toThrow(/manifest\.adf has text above/);
    expect(files()).toEqual(before);

    // Registered already: the manifest is not rewritten, so there is nothing to refuse
    fs.rmSync('.ai/state.adf');
    expect(await adfCommand(options, ['create', 'state', '--load', 'default'])).toBe(EXIT_CODE.SUCCESS);
    expect(fs.existsSync('.ai/state.adf')).toBe(true);
    expect(fs.readFileSync('.ai/manifest.adf', 'utf-8')).toBe(before[path.join('.ai', 'manifest.adf')]);
  });

  it('the MCP tool that updates metrics', async () => {
    const tools = new Map<string, (input: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>();
    const stub = { registerTool: (name: string, _c: unknown, run: never) => void tools.set(name, run), registerResource: () => {}, tool: () => {}, resource: () => {} };
    registerTools(stub as unknown as McpServer, path.resolve('.ai'), options, 'test-session');
    const update = [...tools].find(([name]) => /evidence/i.test(name) && /update/i.test(name))![1];
    write('core.adf', LOST + BODY);
    const before = files();
    const refused = await update({});
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(REFUSED);
    expect(files()).toEqual(before);

    write('core.adf', `ADF: 0.1\n\n${BODY}`);
    expect((await update({})).isError).not.toBe(true);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toContain('entry_loc: 4 / 500');
  });
});

describe('the message (#552)', () => {
  const refusal = async (text: string) => {
    write('core.adf', text);
    return (async () => adfCommand(options, ['fmt', '.ai/core.adf', '--write']))().then(() => '', (e: Error) => e.message);
  };

  it('names a byte order mark only where it hides a header', async () => {
    expect(await refusal('\uFEFFCONTEXT:\n  - ok\n')).toMatch(/line 1: "CONTEXT:" \(save the file without its byte order mark.*Correct that header/);
    expect(await refusal('\uFEFFcontext:\n  - ok\n')).toMatch(/\(write it as "CONTEXT:"; save the file without/);
    expect(await refusal('\uFEFF# Title\n')).not.toContain('byte order mark');
    const valid = await refusal('\uFEFF📋 CONTEXT: x\n');
    expect(valid).toContain('without its byte order mark');
    expect(valid).not.toContain('write it as');
  });

  it('says where a version line below other text belongs', async () => {
    expect(await refusal(`# Title\n\nADF: 0.1\n\n${BODY}`)).toContain('Move "ADF: 0.1" to the first line. Put the text above it under');
    expect(await refusal(`# Title\n\n${BODY}`)).toContain('Put it under a section header');
    const example = '```\nADF: 0.1\n```\n\n';
    expect(await refusal(`# Title\n\n${example}${BODY}`)).not.toContain('Move');
    expect(await refusal(`ADF: 0.1\n# Title\n\n${example}${BODY}`)).not.toContain('Move');
    expect(await refusal(`\uFEFFADF: 0.2\n\n${BODY}`)).toContain('Change the first line to "ADF: 0.1"');
  });

  it('stays short for a long line', async () => {
    expect((await refusal(`CONSTRAINTS (core): ${'x'.repeat(10_000)}\n`)).length).toBeLessThan(600);
  });
});

describe('adf fmt warns (#552)', () => {
  it('without --write, on stderr, and --check does not advise a --write that would refuse', async () => {
    write('core.adf', LOST + BODY);
    expect(await adfCommand({ ...options, format: 'text' }, ['fmt', '.ai/core.adf', '--check'])).toBe(EXIT_CODE.POLICY_VIOLATION);
    expect(err.join('\n')).toMatch(/Warning: .*text above its first section/);
    expect(out.join('\n')).toContain('Fix the text named above');
  });

  it('about a header read as text, which --write keeps', async () => {
    write('core.adf', `ADF: 0.1\n\n${BODY}\nSET-UP:\n  - x\n`);
    expect(await adfCommand(options, ['fmt', '.ai/core.adf', '--write'])).toBe(EXIT_CODE.SUCCESS);
    expect(err.join('\n')).toMatch(/looks like a section header but is read as text.*line 9: "SET-UP:" \(write it as "SET_UP:"\)/);
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toContain('SET-UP:');
  });
});

describe('doctor names unread text (#552)', () => {
  const row = async () => {
    out = [];
    const code = await doctorCommand({ ...options, ciMode: true }, ['--adf-only']);
    const { checks } = JSON.parse(out.join('\n')) as { checks: Array<{ name: string; status: string; details: string }> };
    return { code, ...checks.find(c => c.name === 'adf unread text')! };
  };

  beforeEach(() => void execFileSync('git', ['init', '-q', '.']));

  it('failing --ci for dropped text, not for an absorbed header', async () => {
    write('core.adf', `ADF: 0.1\n\n${BODY}`);
    expect(await row()).toMatchObject({ code: EXIT_CODE.SUCCESS, status: 'PASS' });

    write('core.adf', `ADF: 0.1\n\n${BODY}\nSET-UP:\n  - x\n`);
    expect(await row()).toMatchObject({ code: EXIT_CODE.SUCCESS, status: 'INFO', details: expect.stringContaining('.ai/core.adf') });

    write('core.adf', LOST + BODY);
    expect(await row()).toMatchObject({ code: EXIT_CODE.POLICY_VIOLATION, status: 'WARN', details: expect.stringMatching(/line 3: "constraints:"/) });
  });

  it('for a manifest written as Markdown, whose modules are then not known', async () => {
    write('core.adf', `ADF: 0.1\n\n${BODY}`);
    write('manifest.adf', '# Manifest\n\n## Modules\n\n- core.adf\n');
    expect(await row()).toMatchObject({ code: EXIT_CODE.POLICY_VIOLATION, status: 'WARN', details: expect.stringContaining('.ai/manifest.adf') });
  });
});

it('no scaffold has unread text (#552)', () => {
  const scaffolds = [MANIFEST_SCAFFOLD, CORE_SCAFFOLD, STATE_SCAFFOLD, ...Object.values(NAMED_MODULE_SCAFFOLDS)];
  for (const text of scaffolds) expect(findUnreadLines(text)).toEqual([]);
});
