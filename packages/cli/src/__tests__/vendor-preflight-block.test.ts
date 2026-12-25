/**
 * The preflight block in every vendor pointer and compiled file (#448):
 * one text for every vendor, a real example, the version gate (#397), and what
 * every reader of pointer text does with old, new and user-edited pointers.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPILE_BANNER_MARKER, compileAdf, COMPILE_TARGETS, TARGET_FILENAMES } from '@stackbilt/adf';
import type { Manifest } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { adfCommand, CHARTER_OWNED_MARKERS, POINTER_CLAUDE_MD_HYBRID } from '../commands/adf';
import { formatPreflight } from '../commands/adf-preflight';
import type { Preflight } from '../commands/adf-preflight';
import { resolveVendorMode } from '../commands/adf-vendor';
import { bootstrapCommand, pointerAction } from '../commands/bootstrap';
import { COPILOT_INSTRUCTIONS_FILE, copilotPointer } from '../commands/copilot-pointer';
import { doctorCommand } from '../commands/doctor';
import { buildPointerTemplates, editedSessionStart, pointerTemplateFor } from '../commands/pointer-templates';
import {
  hasPreflight,
  PREFLIGHT_BLOCK_END,
  PREFLIGHT_BLOCK_LINES,
  PREFLIGHT_BLOCK_START,
  PREFLIGHT_EXAMPLE_FILE,
  PREFLIGHT_EXAMPLE_LINES,
  PREFLIGHT_SINCE,
  preflightBlock,
  splitPreflightBlock,
  withEditedBlocks,
  withoutPreflightLines,
  withoutPristineBlocks,
} from '../commands/preflight-block';
import { scoreCommand } from '../commands/score';
import OLD_POINTERS from './fixtures/pointers.v2.1.0.json';

const TEXT: CLIOptions = { configPath: '.charter', format: 'text', ciMode: false, yes: true };
const JSON_OPTS: CLIOptions = { ...TEXT, format: 'json' };
const BLOCK = preflightBlock();

const originalCwd = process.cwd();
let tmp = '';
let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-preflight-block-'));
  process.chdir(tmp);
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { out.push(String(chunk)); return true; });
});

afterEach(() => {
  vi.doUnmock('../../package.json');
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (file: string): string => fs.readFileSync(file, 'utf-8');
function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Triggers that the block's own words would match, so a reader that counts them fails. */
function scaffold(): void {
  write('.ai/manifest.adf', 'ADF: 0.1\n\n🎯 ROLE: Test project\n\n📦 DEFAULT_LOAD:\n  - core.adf\n  - state.adf\n\n📂 ON_DEMAND:\n  - tools.adf (Triggers on: charter, test, adf, parser, context, rules)\n');
  write('.ai/core.adf', 'ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n\n⚠️ CONSTRAINTS [load-bearing]:\n  - No secrets in commits\n');
  write('.ai/state.adf', 'ADF: 0.1\n\n🧠 STATE:\n  CURRENT: Active\n');
  write('.ai/tools.adf', 'ADF: 0.1\n\n⚠️ CONSTRAINTS [load-bearing]:\n  - Pin tool versions\n');
}

function aiSnapshot(): Record<string, string> {
  return Object.fromEntries(fs.readdirSync('.ai').sort().map(f => [f, read(`.ai/${f}`)]));
}

async function adf(args: string[]): Promise<{ code: number; out: string; err: string }> {
  out = [];
  err = [];
  const code = await adfCommand(args.includes('json') ? JSON_OPTS : TEXT, args);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

interface Check { name: string; status: string; details: string }
async function doctorChecks(): Promise<Check[]> {
  out = [];
  await doctorCommand(JSON_OPTS, ['--adf-only']);
  return (JSON.parse(out.join('\n')) as { checks: Check[] }).checks;
}
async function bloat(): Promise<Check> {
  return (await doctorChecks()).find(c => c.name === 'adf vendor bloat') as Check;
}

async function score(): Promise<any> {
  out = [];
  await scoreCommand(JSON_OPTS, []);
  return JSON.parse(out.join('\n'));
}

/** The vendor pointers as 2.1.0 wrote them, and as this CLI writes them. */
const POINTERS: Array<[file: string, old: string, current: () => string]> = [
  ['CLAUDE.md', OLD_POINTERS['CLAUDE.md'], () => pointerTemplateFor('CLAUDE.md')!],
  ['CLAUDE.md', OLD_POINTERS['CLAUDE.md (hybrid)'], () => POINTER_CLAUDE_MD_HYBRID],
  ['AGENTS.md', OLD_POINTERS['AGENTS.md'], () => pointerTemplateFor('AGENTS.md')!],
  ['GEMINI.md', OLD_POINTERS['GEMINI.md'], () => pointerTemplateFor('GEMINI.md')!],
  ['.cursorrules', OLD_POINTERS['.cursorrules'], () => pointerTemplateFor('.cursorrules')!],
  ['copilot-instructions.md', OLD_POINTERS['copilot-instructions.md'], () => pointerTemplateFor('copilot-instructions.md')!],
  [COPILOT_INSTRUCTIONS_FILE, copilotPointer('.ai', ''), () => copilotPointer()],
];

// ============================================================================
// 1. Same text for every vendor
// ============================================================================

describe('every vendor gets the same block', () => {
  it('snapshot: the block', () => {
    expect(BLOCK).toMatchSnapshot();
  });

  it('snapshot: every file adf init --emit-pointers and bootstrap write, each with exactly one block', async () => {
    await adf(['init', '--emit-pointers']);
    const initFiles = ['CLAUDE.md', '.cursorrules', 'AGENTS.md', 'GEMINI.md', COPILOT_INSTRUCTIONS_FILE];
    for (const file of initFiles) {
      expect(read(file), file).toMatchSnapshot(`init ${file}`);
      expect(read(file).split(BLOCK), file).toHaveLength(2);
    }

    fs.mkdirSync('boot');
    process.chdir('boot');
    await bootstrapCommand(TEXT, ['--preset', 'fullstack', '--yes', '--skip-install', '--skip-doctor']);
    expect(read('CLAUDE.md')).toMatchSnapshot('bootstrap CLAUDE.md (hybrid)');
    for (const file of initFiles) expect(read(file).split(BLOCK), file).toHaveLength(2);
    for (const file of initFiles.slice(1, 4)) expect(read(file)).toBe(read(path.join('..', file)));
  });

  it('snapshot: adf compile for every target; stdout, --write and --check agree', async () => {
    scaffold();
    for (const target of COMPILE_TARGETS) {
      const stdout = (await adf(['compile', '--target', target])).out;
      expect(stdout).toMatchSnapshot(`compile ${target}`);
      expect(stdout.split(BLOCK), target).toHaveLength(2);
      expect(stdout.split('\n')[0]).toContain(COMPILE_BANNER_MARKER);
      expect((await adf(['compile', '--target', target, '--write'])).code).toBe(0);
      expect(read(TARGET_FILENAMES[target])).toBe(stdout);
    }
    expect((await adf(['compile', '--target', 'all', '--check'])).code).toBe(0);
  });

  it('apart from the block, no pointer says anything about preflight or charter_context', () => {
    for (const template of [...Object.values(buildPointerTemplates()), copilotPointer()]) {
      expect(template.split(BLOCK)).toHaveLength(2);
      expect(template.replace(BLOCK, '')).not.toMatch(/preflight|charter_context|adf context/);
    }
  });

  it('is not a reason to overwrite a file, and leads with preflight rather than charter_context', () => {
    expect(CHARTER_OWNED_MARKERS.filter(marker => BLOCK.includes(marker))).toEqual([]);
    expect(BLOCK).not.toMatch(/before any other action/i);
    expect(BLOCK.indexOf('charter adf context --files')).toBeLessThan(BLOCK.indexOf('charter_context'));
  });
});

// ============================================================================
// 2. The example is real
// ============================================================================

describe('the example answer', () => {
  it('is what the real formatter prints for those values, and is labelled as an example', () => {
    const manifest = {
      defaultLoad: ['core.adf'],
      onDemand: [{ path: 'adf-dev.adf', triggers: ['parser'] }],
    } as unknown as Manifest;
    const test = 'packages/adf/src/__tests__/parser.test.ts';
    const pin = { file: PREFLIGHT_EXAMPLE_FILE, pinned: false, by: [], surfaces: [], guidance: '' };
    const candidate = { file: test, rank: 1, tier: 'direct', reason: 'calls parseAdf (22)', command: `pnpm exec vitest run ${test}` };
    const preflight = {
      rules: [{ module: 'adf-dev.adf', section: 'CONSTRAINTS', rule: 'ADF package has zero runtime dependencies', file: '.ai/adf-dev.adf', line: 18 }],
      ceilings: [{ file: PREFLIGHT_EXAMPLE_FILE, metric: 'parser_loc', value: 214, ceiling: 247, headroom: 33, unit: 'lines', status: 'pass', module: 'core.adf' }],
      unreadable: [],
      contract: { pinned: false, by: [], surfaces: [], guidance: '', files: [pin] },
      tests: [],
      testsUnknown: null,
      testsByFile: [{ label: PREFLIGHT_EXAMPLE_FILE, tests: [candidate], unknown: null }],
      fresh: { available: false, head: null, branch: null, dirty: false, dirtyCount: 0, dirtyFiles: [], dirtyRequested: [], checkedLive: true },
      nextActions: [],
      taskModules: [],
      pathRules: [],
    } as unknown as Preflight;
    const printed = formatPreflight(manifest, ['core.adf', 'adf-dev.adf'], preflight, [PREFLIGHT_EXAMPLE_FILE]);
    for (const line of PREFLIGHT_EXAMPLE_LINES) expect(printed).toContain(line);

    const label = BLOCK.split('\n').findIndex(l => l.startsWith('Example only'));
    expect(BLOCK.split('\n')[label]).toContain("Charter's own source repo");
    expect(BLOCK.split('\n').slice(label + 2, label + 2 + PREFLIGHT_EXAMPLE_LINES.length))
      .toEqual(PREFLIGHT_EXAMPLE_LINES.map(l => `    ${l}`));
  });

  it('quotes the "Nothing binds" words the CLI prints, and never makes preflight mandatory', () => {
    const printed = formatPreflight(
      { defaultLoad: [], onDemand: [] } as unknown as Manifest, [],
      { rules: [], ceilings: [], unreadable: [], contract: { pinned: false }, taskModules: [], pathRules: [], testsByFile: [] } as unknown as Preflight, ['a.txt'],
    );
    expect(printed[0]).toMatch(/^Nothing binds /);
    expect(BLOCK).toContain('"Nothing binds"');
    expect(BLOCK).toContain('without it, skip this step');
    expect(BLOCK).not.toMatch(/\b(must|always|required)\b/i);
  });
});

// ============================================================================
// 3. Version gate (#397)
// ============================================================================

describe('a CLI without preflight never advertises it (#397)', () => {
  it.each([
    ['2.1.0', false], ['2.99.99', false], ['0.16.0', false], ['', false], ['unknown', false], ['3', false],
    ['3.0.0', true], ['v3.0.0', true], ['3.0.0-rc.1', true], ['3.0.1', true], ['3.1.0', true], ['10.0.0', true],
  ])('version %j -> %s', (version, has) => {
    expect(hasPreflight(version)).toBe(has);
    expect(preflightBlock(version)).toBe(has ? BLOCK : '');
  });

  it('this package is at or past the version that introduced it', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf-8')) as { version: string };
    expect(PREFLIGHT_SINCE).toBe('3.0.0');
    expect(hasPreflight(version)).toBe(true);
    expect(BLOCK).not.toBe('');
  });

  it('without a block, the templates are the plain pointers', () => {
    const t = buildPointerTemplates(preflightBlock('2.1.0'));
    expect(t.agents).toBe(OLD_POINTERS['AGENTS.md']);
    expect(t.gemini).toBe(OLD_POINTERS['GEMINI.md']);
    expect(t.cursorrules).toBe(OLD_POINTERS['.cursorrules']);
    expect(t.copilot).toBe(OLD_POINTERS['copilot-instructions.md']);
    for (const template of [...Object.values(t), copilotPointer('.ai', '')]) expect(template).not.toMatch(/preflight|adf context|Headroom/);
    expect(t.claude).toContain('.ai/manifest.adf` for the module routing manifest.\n\n## Environment\n');
  });

  it('end to end: run as 2.1.0, pointers and compiled output do not mention it', async () => {
    vi.resetModules();
    vi.doMock('../../package.json', () => ({ default: { version: '2.1.0' } }));
    const { adfCommand: oldCli } = await import('../commands/adf');
    await oldCli(TEXT, ['init', '--emit-pointers']);
    for (const file of ['CLAUDE.md', '.cursorrules', 'AGENTS.md', 'GEMINI.md', COPILOT_INSTRUCTIONS_FILE]) {
      expect(read(file), file).toContain('manifest.adf');
      expect(read(file), file).not.toMatch(/preflight|adf context/);
    }
    for (const target of COMPILE_TARGETS) {
      out = [];
      await oldCli(TEXT, ['compile', '--target', target]);
      expect(out.join('\n')).toContain(COMPILE_BANNER_MARKER);
      expect(out.join('\n')).not.toMatch(/preflight|adf context/);
    }
    vi.doUnmock('../../package.json');
    vi.resetModules();
  });
});

// ============================================================================
// 4. Old and new pointers are both Charter's, and neither is bloat
// ============================================================================

describe('old and new pointers', () => {
  const cases = POINTERS.flatMap(([file, old, current], i): Array<[string, string, () => string]> => [
    [`old ${file} (${i})`, file, () => old],
    [`new ${file} (${i})`, file, current],
  ]);

  for (const eol of ['LF', 'CRLF']) {
    it.each(cases)(`%s (${eol}) is recognised everywhere and nothing moves into .ai/`, async (_name, file, content) => {
      scaffold();
      const text = eol === 'CRLF' ? content().replace(/\n/g, '\r\n') : content();
      write(file, text);
      const ai = aiSnapshot();

      expect(resolveVendorMode('.ai', file as 'CLAUDE.md').mode).toBe('pointer');
      expect(pointerAction('.ai', file as 'CLAUDE.md', false)).toBe('keep-managed');
      const tidy = JSON.parse((await adf(['tidy', '--source', file, '--format', 'json'])).out) as { totalExtracted: number; files: Array<{ status: string }> };
      expect(tidy).toMatchObject({ totalExtracted: 0, files: [{ status: 'clean' }] });
      const migrate = JSON.parse((await adf(['migrate', '--source', file, '--format', 'json'])).out) as { sources: Array<{ skipped: boolean }> };
      expect(migrate.sources[0].skipped).toBe(true);
      expect(await bloat()).toMatchObject({ status: 'PASS' });
      expect(read(file)).toBe(text);
      expect(aiSnapshot()).toEqual(ai);
      expect((await score()).signals.grounding.pathReferences.broken).toEqual([]);
    });
  }

  it.each(POINTERS)('vendor restore brings an old %s pointer up to date, and is then unchanged', async (file, old, current) => {
    scaffold();
    write(file, old);
    const expected = file === 'CLAUDE.md' ? POINTER_CLAUDE_MD_HYBRID.split('<!-- charter:module-index:start -->')[0] : current();
    expect(JSON.parse((await adf(['vendor', 'restore', file, '--format', 'json'])).out).status).toBe('restored');
    expect(read(file).startsWith(expected)).toBe(true);
    expect(read(file)).not.toContain('before any other action');
    expect(JSON.parse((await adf(['vendor', 'restore', file, '--format', 'json'])).out).status).toBe('unchanged');
  });

  it('restoring keeps the user\'s Environment notes and drops only generated text', async () => {
    scaffold();
    write('CLAUDE.md', OLD_POINTERS['CLAUDE.md'].replace(/<!-- Add runtime[^\n]*/, '- Use WSL for builds'));
    const r = JSON.parse((await adf(['vendor', 'restore', 'CLAUDE.md', '--format', 'json'])).out);
    expect(r).toMatchObject({ status: 'restored', keptSections: ['## Environment'] });
    expect(read('CLAUDE.md')).toContain('## Environment\n- Use WSL for builds');
    expect(read('CLAUDE.md')).toContain(BLOCK);
  });

  it.each(POINTERS)('tidy moves real bloat out of an old or new %s pointer, and only that', async (file, old, current) => {
    for (const content of [old, current()]) {
      fs.rmSync('.ai', { recursive: true, force: true });
      scaffold();
      write(file, `${content}\n## Deploys\n\n- Never deploy on a Friday afternoon.\n`);
      const r = JSON.parse((await adf(['tidy', '--source', file, '--format', 'json'])).out) as { totalExtracted: number };
      expect(r.totalExtracted).toBe(1);
      const ai = Object.values(aiSnapshot()).join('\n');
      expect(ai).toContain('Never deploy on a Friday afternoon.');
      for (const line of PREFLIGHT_BLOCK_LINES) expect(ai).not.toContain(line);
      expect(ai).not.toContain('charter_context');
      expect(read(file).split(BLOCK)).toHaveLength(2);
      expect(read(file)).not.toContain('Friday');
    }
  });

  it.each(POINTERS.filter(([file]) => (Object.values(TARGET_FILENAMES) as string[]).includes(file)))(
    'old and new %s pointers convert to compiled output without --force', async (file, old, current) => {
      const target = COMPILE_TARGETS.find(t => TARGET_FILENAMES[t] === file)!;
      for (const content of [old, current()]) {
        fs.rmSync('.ai', { recursive: true, force: true });
        scaffold();
        write(file, content);
        expect((await adf(['compile', '--target', target, '--write', '--mode', 'compiled'])).code).toBe(0);
        expect(read(file).split(BLOCK)).toHaveLength(2);
        expect((await adf(['compile', '--target', target, '--check'])).code).toBe(0);
      }
    });

  it('compiled output from before the block is stale but Charter\'s: --write refreshes it and restore accepts it', async () => {
    const env = '\n<!-- charter:retained:start -->\n\n## Environment\n- Use WSL\n<!-- charter:retained:end -->\n';
    for (const target of COMPILE_TARGETS) {
      fs.rmSync('.ai', { recursive: true, force: true });
      scaffold();
      const file = TARGET_FILENAMES[target];
      const before = compileAdf({ target, aiDir: '.ai', readFile: read }).output + env;
      expect(before).not.toContain(PREFLIGHT_BLOCK_START);
      fs.writeFileSync(file, before);
      const check = JSON.parse((await adf(['compile', '--target', target, '--check', '--format', 'json'])).out);
      expect(check.targets[0]).toMatchObject({ status: 'stale', staleReason: 'content' });
      expect((await adf(['compile', '--target', target, '--write'])).code).toBe(0);
      expect(read(file).split(BLOCK)).toHaveLength(2);
      expect(read(file)).toContain('- Use WSL');
      expect((await adf(['compile', '--target', target, '--check'])).code).toBe(0);

      // Restoring a pointer: from the old compiled text, then from the new one.
      const compiled = read(file);
      for (const text of [before, compiled]) {
        write('.ai/manifest.adf', read('.ai/manifest.adf').replace(`${file}: compiled`, `${file}: pointer`));
        fs.writeFileSync(file, text);
        expect((await adf(['vendor', 'restore', file])).code, `${file}`).toBe(0);
        expect(read(file)).toContain('- Use WSL');
        expect(read(file).split(BLOCK)).toHaveLength(2);
      }
      fs.rmSync(file);
    }
  });

  it('score gives old and new pointers the same result: the block adds and removes nothing', async () => {
    scaffold();
    fs.writeFileSync('package.json', '{"name":"x","scripts":{"test":"node --test"}}');
    const results: unknown[] = [];
    for (const pick of [1, 2] as const) {
      for (const [file, old, current] of POINTERS) {
        if (file !== 'copilot-instructions.md') write(file, pick === 1 ? old : current());
      }
      const r = await score();
      results.push({ total: r.score.total, grade: r.score.grade, categories: r.categories, grounding: r.signals.grounding, agent: r.signals.agentConfig });
    }
    expect(results[1]).toEqual(results[0]);
  });

  it('does not hide the doctor cold-start note by making a pointer look longer', async () => {
    write('.ai/manifest.adf', 'ADF: 0.1\n\n🎯 ROLE: Empty\n');
    const notes: string[][] = [];
    for (const content of [OLD_POINTERS['AGENTS.md'], pointerTemplateFor('AGENTS.md')!]) {
      fs.writeFileSync('AGENTS.md', content);
      notes.push((await doctorChecks()).filter(c => c.name === 'adf cold start').map(c => c.details));
    }
    expect(notes[0]).toHaveLength(1);
    expect(notes[1]).toEqual(notes[0]);
  });
});

// ============================================================================
// 5. User edits survive, and hand-written files stay the user's
// ============================================================================

describe('user-edited pointers', () => {
  const MINE = 'Run `npx tsx scripts/house-check.ts` first too.';
  const editBlock = (text: string): string => text.replace(PREFLIGHT_BLOCK_END, () => `${MINE}\n${PREFLIGHT_BLOCK_END}`);

  it.each(POINTERS)('%s: tidy keeps an edited block word for word and puts none of it in .ai/', async (file, _old, current) => {
    scaffold();
    const ai = aiSnapshot();
    const edited = editBlock(current());
    write(file, edited);
    expect(JSON.parse((await adf(['tidy', '--source', file, '--format', 'json'])).out).totalExtracted).toBe(0);
    expect(read(file)).toBe(edited);
    expect(aiSnapshot()).toEqual(ai);

    // Even when tidy has to rewrite the pointer for other bloat.
    write(file, `${edited}\n## Deploys\n\n- Never deploy on a Friday afternoon.\n`);
    expect(JSON.parse((await adf(['tidy', '--source', file, '--format', 'json'])).out).totalExtracted).toBe(1);
    expect(read(file)).toContain(splitPreflightBlock(edited).edited[0]);
    expect(read(file).split(PREFLIGHT_BLOCK_START)).toHaveLength(2);
    expect(read(file)).not.toContain('Friday');
    expect(Object.values(aiSnapshot()).join('\n')).not.toMatch(/house-check|adf context --files|parser_loc/);
  });

  it.each(POINTERS)('%s: restore refuses over an edited block, and names the line', async (file, _old, current) => {
    scaffold();
    const edited = editBlock(current());
    write(file, edited);
    const r = await adf(['vendor', 'restore', file]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(MINE);
    expect(read(file)).toBe(edited);
    expect(pointerAction('.ai', file as 'CLAUDE.md', false)).toBe('keep-managed');
  });

  it.each(COMPILE_TARGETS)('%s: converting refuses over an edited block without --force', async (target) => {
    scaffold();
    const file = TARGET_FILENAMES[target];
    const edited = editBlock(pointerTemplateFor(file)!);
    fs.writeFileSync(file, edited);
    const r = await adf(['compile', '--target', target, '--write', '--mode', 'compiled']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(MINE);
    expect(read(file)).toBe(edited);
  });

  it('doctor and score still see what the user wrote inside the block', async () => {
    scaffold();
    write('AGENTS.md', pointerTemplateFor('AGENTS.md')!.replace(PREFLIGHT_BLOCK_END, () => `parser parser \`docs/missing.md\`\n${PREFLIGHT_BLOCK_END}`));
    expect(await bloat()).toMatchObject({ status: 'WARN', details: expect.stringContaining('parser (2x)') });
    expect((await score()).signals.grounding.pathReferences.broken).toEqual(['docs/missing.md']);
  });

  it('keeps the rest of the file when the end marker is missing', async () => {
    scaffold();
    const cut = pointerTemplateFor('CLAUDE.md')!.replace(`${PREFLIGHT_BLOCK_END}\n`, '').replace(/<!-- Add runtime[^\n]*/, '- Use WSL for builds');
    const text = `${cut}\n## Deploys\n\n- Never deploy on a Friday afternoon.\n`;
    write('CLAUDE.md', text);
    expect(JSON.parse((await adf(['tidy', '--source', 'CLAUDE.md', '--format', 'json'])).out).totalExtracted).toBe(1);
    expect(read('CLAUDE.md')).toContain('## Environment\n- Use WSL for builds');
    expect(Object.values(aiSnapshot()).join('\n')).toContain('Friday');

    fs.writeFileSync('CLAUDE.md', cut);
    expect((await adf(['compile', '--target', 'claude', '--write', '--mode', 'compiled'])).code).toBe(0);
    expect(read('CLAUDE.md')).toContain('- Use WSL for builds');
  });

  it('tidy keeps text the user wrote in the old Session Start section', async () => {
    scaffold();
    const ours = 'Our CI token lives in the vault.';
    write('CLAUDE.md', `${OLD_POINTERS['CLAUDE.md'].replace(/Call `charter_context`[^\n]*/, ours)}\n## Deploys\n\n- Never deploy on a Friday afternoon.\n`);
    await adf(['tidy', '--source', 'CLAUDE.md']);
    const once = read('CLAUDE.md');
    expect(once).toContain(`## Session Start\n\n${ours}\n`);
    expect(once).not.toContain('If `charter serve` is not running');
    expect(once).toContain(BLOCK);
    expect(Object.values(aiSnapshot()).join('\n')).not.toContain(ours);

    fs.appendFileSync('CLAUDE.md', '\n## More\n\n- Never merge red builds to main.\n');
    await adf(['tidy', '--source', 'CLAUDE.md']);
    expect(read('CLAUDE.md')).toBe(once);
    expect(editedSessionStart(OLD_POINTERS['CLAUDE.md'])).toBe('');
    expect(editedSessionStart(OLD_POINTERS['CLAUDE.md'].replace(/\n/g, '\r\n'))).toBe('');
  });

  it('a hand-written file that quotes the block stays the user\'s; migrate takes their text and leaves Charter\'s', async () => {
    scaffold();
    const mine = `# House rules\n\n${editBlock(BLOCK)}\n\n## Deploys\n\n- Never deploy on a Friday afternoon.\n`;
    write('CLAUDE.md', mine);
    expect(resolveVendorMode('.ai', 'CLAUDE.md').mode).toBe('unmanaged');
    expect(pointerAction('.ai', 'CLAUDE.md', true)).toBe('skip-custom');
    expect((await adf(['compile', '--target', 'claude', '--write', '--mode', 'compiled'])).code).toBe(1);
    expect((await adf(['vendor', 'restore', 'CLAUDE.md'])).code).toBe(1);
    expect(read('CLAUDE.md')).toBe(mine);

    await adf(['migrate', '--source', 'CLAUDE.md']);
    const everywhere = [...Object.values(aiSnapshot()), read('CLAUDE.md')].join('\n');
    expect(everywhere).toContain('Friday');
    expect(everywhere).toContain('house-check');
    const ai = Object.values(aiSnapshot()).join('\n');
    for (const line of PREFLIGHT_BLOCK_LINES) expect(ai).not.toContain(line);
    expect(read('CLAUDE.md').split(BLOCK)).toHaveLength(2);
  });
});

// ============================================================================
// 6. Code fences: tidy never splits, loses or repeats the user's text
// ============================================================================

describe('code fences in pointers', () => {
  const BLOAT = '\n## Deploys\n\n- Never deploy on a Friday afternoon.\n';
  const withSession = (text: string): string =>
    OLD_POINTERS['CLAUDE.md'].replace('## Environment', () => `${text}\n\n## Environment`);
  const tidyAll = async (): Promise<string> => {
    expect((await adf(['tidy', '--source', 'CLAUDE.md'])).code).toBe(0);
    return Object.values(aiSnapshot()).join('\n');
  };
  const times = (line: string): number =>
    [read('CLAUDE.md'), ...Object.values(aiSnapshot())].join('\n').split('\n').filter(l => l.trim() === line).length;

  it.each([
    ['backticks', '```sh\n## comment in fence\nmake boot\n```'],
    ['tildes', '~~~\n## comment in fence\nmake boot\n~~~'],
    ['a longer fence', '````md\n```sh\n## comment in fence\nmake boot\n```\n````'],
    ['a fence in a list', '- Do:\n\n    ```sh\n    ## comment in fence\n    make boot\n    ```'],
    ['a fence on a bullet line', '- ```sh\n  ## comment in fence\n  make boot\n  ```'],
    ['kept headings and generated lines', '```\n## Environment\n## Session Start\n## comment in fence\nmake boot\nCall `charter_context` (MCP tool) before any other action.\n```'],
  ])('keeps a Session Start section whole: %s', async (_name, fence) => {
    const mine = `First note.\n\n${fence}\n\nLast note.`;
    for (const eol of ['\n', '\r\n']) {
      fs.rmSync('.ai', { recursive: true, force: true });
      scaffold();
      fs.writeFileSync('CLAUDE.md', (withSession(mine) + BLOAT).replace(/\n/g, eol));
      const ai = await tidyAll();
      const once = read('CLAUDE.md');
      expect(once.replace(/\r\n/g, '\n')).toContain(`## Session Start\n\n${mine}\n`);
      expect(times('## comment in fence')).toBe(1);
      expect(times('make boot')).toBe(1);
      expect(ai).toContain('Never deploy on a Friday afternoon.');
      expect(ai).not.toMatch(/make boot|comment in fence|note\./);

      // A real heading after the fence is still a heading, and a second run changes nothing.
      fs.appendFileSync('CLAUDE.md', '\n## More\n\n- Never merge red builds to main.\n');
      expect(await tidyAll()).toContain('Never merge red builds to main.');
      expect(read('CLAUDE.md')).toBe(once);
    }
  });

  it('keeps a generated line that the user quoted in a fence', () => {
    const call = OLD_POINTERS['CLAUDE.md'].split('\n').find(l => l.startsWith('Call `charter_context`'))!;
    expect(editedSessionStart(`## Session Start\n${call}\n~~~\n${call}\n~~~\n`))
      .toBe(`\n\n## Session Start\n\n~~~\n${call}\n~~~\n`);
  });

  it('keeps a kept section whole, in tidy, restore and compile', async () => {
    const env = '## Environment\n- Use WSL\n\n~~~sh\n## Module Index\n## comment in fence\nmake boot\n~~~\n\n- last';
    const pointer = `${OLD_POINTERS['CLAUDE.md'].split('## Environment')[0]}${env}\n`;
    for (const args of [
      ['tidy', '--source', 'CLAUDE.md'],
      ['vendor', 'restore', 'CLAUDE.md'],
      ['compile', '--target', 'claude', '--write', '--mode', 'compiled'],
    ]) {
      fs.rmSync('.ai', { recursive: true, force: true });
      scaffold();
      fs.writeFileSync('CLAUDE.md', args[0] === 'tidy' ? pointer + BLOAT : pointer);
      expect((await adf(args)).code, args.join(' ')).toBe(0);
      expect(read('CLAUDE.md'), args.join(' ')).toContain(env);
      expect(times('## comment in fence')).toBe(1);
      expect(Object.values(aiSnapshot()).join('\n')).not.toContain('make boot');
    }
  });

  it('a fence that is never closed runs to the end of the file, and nothing after it is lost', async () => {
    scaffold();
    const open = '```sh\n## comment in fence\nmake boot\n\n## Environment\n- Use WSL';
    // In Session Start, before the template's other section.
    fs.writeFileSync('CLAUDE.md', `${OLD_POINTERS['CLAUDE.md'].split('## Environment')[0].replace('## Session Start\n', () => `## Deploys\n\n- Never deploy on a Friday afternoon.\n\n## Session Start\n`)}My note.\n\n${open}\n`);
    expect(await tidyAll()).toContain('Friday');
    expect(read('CLAUDE.md').endsWith(`## Session Start\n\nMy note.\n\n${open}\n`)).toBe(true);

    // In a kept section: the Session Start lines go before it, not into its fence.
    fs.writeFileSync('CLAUDE.md', `${OLD_POINTERS['CLAUDE.md'].split('## Environment')[0]}My note.\n${BLOAT.replace('Friday', 'Monday')}\n## Environment\n${open}\n`);
    await tidyAll();
    const once = read('CLAUDE.md');
    expect(once.endsWith(`## Session Start\n\nMy note.\n\n## Environment\n${open}\n`)).toBe(true);
    expect(times('make boot')).toBe(1);
    await tidyAll();
    expect(read('CLAUDE.md')).toBe(once);
  });

  it('moves code out of other sections whole, and later runs leave it alone', async () => {
    scaffold();
    const blocks = [
      '~~~sh title=x\n## one\n- two\nPORT: 3000\n~~~',
      '````md\n```js\n## three\n```\n````',
      '```yaml\nHOST: local\n## four\n```',
    ];
    fs.writeFileSync('CLAUDE.md', `${OLD_POINTERS['CLAUDE.md']}\n## Deploys\n\nIntro words.\n\n${blocks.join('\n\n')}\n\n## Real heading\n\n- Never deploy on a Friday afternoon.\n`);
    await tidyAll();
    const items = blocks.map(b => `  - ${b.replace(/\n/g, '\n    ')}`).join('\n');
    expect(read('.ai/core.adf') + read('.ai/tools.adf')).toContain(items);
    expect(read('CLAUDE.md')).not.toMatch(/three|Friday/);
    for (const rule of ['Always review migrations by hand.', 'Never push straight to main.']) {
      fs.appendFileSync('CLAUDE.md', `\n## Deploys\n\n- ${rule}\n\nSome ${rule.length} words about the architecture.\n`);
      expect(await tidyAll()).toContain(rule);
      expect(read('.ai/core.adf') + read('.ai/tools.adf')).toContain(items);
    }
  });

  it.each([
    ['with an Environment section', OLD_POINTERS['CLAUDE.md'].replace(/<!-- Add runtime[^\n]*/, '- mine'), true],
    ['with only another kept section', `${OLD_POINTERS['CLAUDE.md'].split('## Environment')[0]}## Boot Protocol\n- mine\n`, true],
    ['with no kept section', OLD_POINTERS['AGENTS.md'], false],
  ])('keeps code that must stay in the vendor file, fences included (%s)', async (_name, pointer, hasMine) => {
    scaffold();
    const blocks = ['~~~sh\n## windows only\nmake $& win\n~~~', '```sh\n# do not edit this file\nmake gen\n```'];
    const file = hasMine ? 'CLAUDE.md' : 'AGENTS.md';
    fs.writeFileSync(file, `${pointer}\n## Deploys\n\n${blocks.join('\n\n')}\n\n- Never deploy on a Friday afternoon.\n`);
    await adf(['tidy', '--source', file]);
    const once = read(file);
    expect(once).toContain(`## Environment\n${blocks.join('\n')}\n`);
    if (hasMine) expect(once).toContain('- mine');
    expect(Object.values(aiSnapshot()).join('\n')).not.toMatch(/make (gen|\$& win)/);
    await adf(['tidy', '--source', file]);
    expect(read(file)).toBe(once);
  });

  it('migrate keeps the kinds of fence it used to read as prose in full', async () => {
    scaffold();
    const code = '~~~sh\n## a1\nb2\nc3\nd4\nPORT: 3000\n~~~';
    fs.writeFileSync('CLAUDE.md', `# House rules\n\n## Deploys\n\n${code}\n\n- Never deploy on a Friday afternoon.\n\n~~~\n## windows only\nmake win\n~~~\n`);
    await adf(['migrate', '--source', 'CLAUDE.md']);
    expect(Object.values(aiSnapshot()).join('\n')).toContain(`  - ${code.replace(/\n/g, '\n    ')}\n`);
    expect(read('CLAUDE.md')).toContain('## Environment\n~~~\n## windows only\nmake win\n~~~\n');
  });
});

// ============================================================================
// 7. A moved or pasted block never becomes a second copy
// ============================================================================

describe('an unedited block under a kept heading', () => {
  const NOTES = ['- note one', '- note two'];
  const copies = (text: string): number => text.split(PREFLIGHT_BLOCK_START).length - 1;
  const under = (file: string, block: string, moved: boolean, heading = '## Environment'): string => {
    const top = pointerTemplateFor(file)!.split('## Environment')[0].trimEnd();
    return `${moved ? top.replace(BLOCK, '').trimEnd() : top}\n\n${heading}\n${NOTES[0]}\n\n${block}\n\n${NOTES[1]}\n`;
  };
  const commands = COMPILE_TARGETS.flatMap((target): Array<[string, string, string[]]> => [
    [TARGET_FILENAMES[target], 'restore', ['vendor', 'restore', TARGET_FILENAMES[target]]],
    [TARGET_FILENAMES[target], 'compile', ['compile', '--target', target, '--write', '--mode', 'compiled']],
  ]);

  it.each(commands)('%s: %s leaves one block and all the notes, and is then stable', async (file, _name, args) => {
    const cases = [true, false].flatMap(moved => ['\n', '\r\n'].map(eol => ({ moved, eol })));
    for (const { moved, eol } of cases) {
      for (const heading of ['## Environment', '## Boot Protocol']) {
        fs.rmSync('.ai', { recursive: true, force: true });
        scaffold();
        fs.writeFileSync(file, under(file, BLOCK, moved, heading).replace(/\n/g, eol));
        expect((await adf(args)).code).toBe(0);
        const once = read(file);
        expect(copies(once)).toBe(1);
        expect(once.indexOf(BLOCK)).toBeGreaterThan(-1);
        expect(once.indexOf(BLOCK)).toBeLessThan(once.indexOf(heading));
        for (const note of NOTES) expect(once.split(note)).toHaveLength(2);
        expect((await adf(args)).code).toBe(0);
        expect(read(file)).toBe(once);
      }
    }
  });

  it.each(commands)('%s: %s keeps an edited block and a quoted one', async (file, _name, args) => {
    const edited = BLOCK.replace(PREFLIGHT_BLOCK_END, () => `My own line.\n${PREFLIGHT_BLOCK_END}`);
    for (const kept of [edited, `~~~md\n${BLOCK}\n~~~`]) {
      fs.rmSync('.ai', { recursive: true, force: true });
      scaffold();
      fs.writeFileSync(file, under(file, `${BLOCK}\n\n${kept}`, false));
      expect((await adf(args)).code).toBe(0);
      const once = read(file);
      expect(once).toContain(kept);
      expect(copies(once)).toBe(2);
      expect((await adf(args)).code).toBe(0);
      expect(read(file)).toBe(once);
    }
  });

  it.each(COMPILE_TARGETS)('%s: a compiled file that already has two copies gets one, and restores to one', async (target) => {
    scaffold();
    const file = TARGET_FILENAMES[target];
    const section = `## Environment\n${NOTES[0]}\n\n${BLOCK}\n\n${NOTES[1]}\n`;
    const fresh = compileAdf({ target, aiDir: '.ai', readFile: read, preamble: BLOCK }).output;
    const retained = `<!-- charter:retained:start -->\n\n${section}<!-- charter:retained:end -->\n`;
    for (const text of [`${fresh}\n${retained}`, `${fresh}\n${section}`, `${fresh}\n${retained.replace('start -->\n', `start -->\n${BLOCK}\n`)}`]) {
      for (const args of [['compile', '--target', target, '--write'], ['vendor', 'restore', file]]) {
        const restore = args[0] === 'vendor';
        fs.rmSync('.ai', { recursive: true, force: true });
        scaffold();
        if (restore) write('.ai/manifest.adf', `${read('.ai/manifest.adf')}\n🧾 VENDORS:\n  - ${file}: pointer\n`);
        fs.writeFileSync(file, text);
        expect((await adf(['compile', '--target', target, '--check'])).code).toBe(1);
        expect((await adf(args)).code, args.join(' ')).toBe(0);
        const once = read(file);
        expect(copies(once)).toBe(1);
        for (const note of NOTES) expect(once.split(note)).toHaveLength(2);
        expect((await adf(args)).code).toBe(0);
        expect(read(file)).toBe(once);
        expect((await adf(['compile', '--target', target, '--check'])).code).toBe(0);
      }
    }
  });

  it('carries sections of a hand-written file without the copy', async () => {
    scaffold();
    fs.writeFileSync('CLAUDE.md', `# House rules\n\n## Environment\n${NOTES[0]}\n\n${BLOCK}\n\n${NOTES[1]}\n`);
    expect((await adf(['compile', '--target', 'claude', '--write', '--mode', 'compiled', '--force'])).code).toBe(0);
    expect(copies(read('CLAUDE.md'))).toBe(1);
    for (const note of NOTES) expect(read('CLAUDE.md')).toContain(note);
  });

  it('an untouched Environment placeholder is still not carried when a copy sits under it', async () => {
    scaffold();
    const pointer = pointerTemplateFor('CLAUDE.md')!;
    fs.writeFileSync('CLAUDE.md', `${pointer}\n${BLOCK}\n\n## Environment\n- note one\n`);
    expect((await adf(['compile', '--target', 'claude', '--write', '--mode', 'compiled'])).code).toBe(0);
    expect(copies(read('CLAUDE.md'))).toBe(1);
    expect(read('CLAUDE.md')).not.toContain('<!-- Add runtime');
    expect(read('CLAUDE.md').split('## Environment')).toHaveLength(2);
  });
});

// ============================================================================
// 8. Helpers
// ============================================================================

describe('block helpers', () => {
  it('splitPreflightBlock: pristine, edited, shortened, and unclosed blocks', () => {
    expect(splitPreflightBlock(`a\n${BLOCK}\nb`)).toEqual({ rest: 'a\nb', edited: [] });
    expect(splitPreflightBlock(`a\r\n${BLOCK.replace(/\n/g, '\r\n')}\r\nb`)).toEqual({ rest: 'a\r\nb', edited: [] });
    const longer = BLOCK.replace(PREFLIGHT_BLOCK_END, `mine\n${PREFLIGHT_BLOCK_END}`);
    expect(splitPreflightBlock(`a\n${longer}\nb`)).toEqual({ rest: 'a\nb', edited: [longer] });
    const shorter = `${PREFLIGHT_BLOCK_START}\n${PREFLIGHT_BLOCK_END}`;
    expect(splitPreflightBlock(`${shorter}\nb`)).toEqual({ rest: 'b', edited: [shorter] });
    expect(splitPreflightBlock(`${PREFLIGHT_BLOCK_START}\nmine\n\n## Environment\n- x`)).toEqual({ rest: 'mine\n\n## Environment\n- x', edited: [] });
  });

  it('splitPreflightBlock and withoutPristineBlocks leave a block quoted in a closed fence alone', () => {
    const quoted = `\`\`\`md\n${BLOCK}\n\`\`\``;
    expect(splitPreflightBlock(`${BLOCK}\n${quoted}\nb`)).toEqual({ rest: `${quoted}\nb`, edited: [] });
    expect(withoutPristineBlocks(`${BLOCK}\n${quoted}\nb`)).toBe(`${quoted}\nb`);
    const open = BLOCK.replace(PREFLIGHT_BLOCK_END, `\`\`\`\n${PREFLIGHT_BLOCK_END}`);
    expect(splitPreflightBlock(`${open}\na\n\`\`\`\nb\n\`\`\``)).toEqual({ rest: 'a\n```\nb\n```', edited: [open] });
    expect(withoutPristineBlocks(`\`\`\`\na\n${BLOCK}\nb`)).toBe('```\na\nb');
  });

  it('withEditedBlocks: replaces the generated block, else goes before the first section, else at the end', () => {
    const mine = 'costs $& and $1';
    expect(withEditedBlocks(`h\n\n${BLOCK}\n\n## E\n`, [mine])).toBe(`h\n\n${mine}\n\n## E\n`);
    expect(withEditedBlocks('h\n\n## E\n- x\n', [mine])).toBe(`h\n\n${mine}\n\n## E\n- x\n`);
    expect(withEditedBlocks('h\n', [mine])).toBe(`h\n\n${mine}\n`);
    expect(withEditedBlocks('h\n', [])).toBe('h\n');
  });

  it('withoutPreflightLines removes only generated lines, also under a renamed .ai/', () => {
    expect(withoutPreflightLines(`a\n${BLOCK}\nb`).split('\n').filter(Boolean)).toEqual(['a', 'b']);
    const renamed = BLOCK.replaceAll('.ai/', 'rules/');
    expect(withoutPreflightLines(renamed)).toContain('rules/');
    expect(withoutPreflightLines(renamed, 'rules').trim()).toBe('');
  });
});

describe('preflight block removal on many blocks', () => {
  it('stays linear when no fence crosses an end marker', async () => {
    const { PREFLIGHT_BLOCK_START, PREFLIGHT_BLOCK_END, splitPreflightBlock } = await import('../commands/preflight-block');
    const pairs = Array.from({ length: 20_000 }, () => `${PREFLIGHT_BLOCK_START}\n${PREFLIGHT_BLOCK_END}`).join('\n');
    const starts = Array.from({ length: 40_000 }, () => PREFLIGHT_BLOCK_START).join('\n');
    const start = Date.now();
    expect(splitPreflightBlock(`${pairs}\nkept`).rest).toBe('kept');
    splitPreflightBlock(starts);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('ends a fence left open inside a block with that block', async () => {
    const { PREFLIGHT_BLOCK_START, PREFLIGHT_BLOCK_END, splitPreflightBlock } = await import('../commands/preflight-block');
    // Read from the top, the first block's ``` closes at the line after `a`,
    // so the quoted block would look like a real one and be removed.
    const quoted = ['```', PREFLIGHT_BLOCK_START, 'x', PREFLIGHT_BLOCK_END, '```'];
    const text = [PREFLIGHT_BLOCK_START, '```', PREFLIGHT_BLOCK_END, 'a', ...quoted].join('\n');
    const split = splitPreflightBlock(text);
    expect(split.rest).toBe(['a', ...quoted].join('\n'));
    expect(split.edited).toHaveLength(1);
  });
});
