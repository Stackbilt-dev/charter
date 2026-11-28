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
      { rules: [], ceilings: [], unreadable: [], contract: { pinned: false } } as unknown as Preflight, ['a.txt'],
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
// 6. Helpers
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
