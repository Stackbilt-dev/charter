/**
 * adf tidy may move the user's text into .ai/ or keep it in the vendor file,
 * but never loses it (#448): not when a module is rewritten later, not when
 * .ai/ has a near-duplicate, and not when the text should stay.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codeFenceMask, formatAdf, parseAdf, parseManifest } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { adfCommand } from '../commands/adf';
import { bootstrapCommand } from '../commands/bootstrap';
import { doctorCommand } from '../commands/doctor';
import { charterTemplateLines } from '../commands/adf-vendor';
import OLD_POINTERS from './fixtures/pointers.v2.1.0.json';

const TEXT: CLIOptions = { configPath: '.charter', format: 'text', ciMode: false, yes: true };
const JSON_OPTS: CLIOptions = { ...TEXT, format: 'json' };

const originalCwd = process.cwd();
let tmp = '';
let out: string[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-tidy-no-loss-'));
  process.chdir(tmp);
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  scaffold();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (file: string): string => fs.readFileSync(file, 'utf-8');
const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const ai = (): string => fs.readdirSync('.ai').sort().map(f => read(`.ai/${f}`)).join('\n');

const NEAR_CODE = 'pnpm exec wrangler deploy --env production --name web-app --compatibility-date today';
const NEAR_RULE = 'Never deploy the web app on a Friday afternoon to production.';

function scaffold(): void {
  fs.rmSync('.ai', { recursive: true, force: true });
  write('.ai/manifest.adf', 'ADF: 0.1\n\n🎯 ROLE: Test project\n\n📦 DEFAULT_LOAD:\n  - core.adf\n  - state.adf\n\n📂 ON_DEMAND:\n  - tools.adf (Triggers on: charter, test, adf, parser, context, rules)\n  - infra.adf (Triggers on: deploy, docker, wrangler)\n');
  write('.ai/core.adf', `ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n\n⚠️ CONSTRAINTS [load-bearing]:\n  - No secrets in commits\n  - ${NEAR_RULE}\n`);
  write('.ai/state.adf', 'ADF: 0.1\n\n🧠 STATE:\n  CURRENT: Active\n');
  write('.ai/tools.adf', `ADF: 0.1\n\n⚠️ CONSTRAINTS [load-bearing]:\n  - Pin tool versions\n\n📋 CONTEXT:\n  - \`\`\`sh\n    ${NEAR_CODE}\n    \`\`\`\n`);
  write('.ai/infra.adf', 'ADF: 0.1\n\n📋 CONTEXT:\n  Deploys go through wrangler.\n  <!-- infra note -->\n');
}

async function tidy(file: string): Promise<void> {
  out = [];
  expect(await adfCommand(TEXT, ['tidy', '--source', file])).toBe(0);
}

/** What any later rewrite of a module (adf fmt --write, adf patch, another tidy) does. */
function rewriteModules(): void {
  for (const f of fs.readdirSync('.ai').filter(n => n.endsWith('.adf'))) write(`.ai/${f}`, formatAdf(parseAdf(read(`.ai/${f}`))));
}

const CLAUDE_OLD = OLD_POINTERS['CLAUDE.md'];
const WITHOUT_ENV = CLAUDE_OLD.split('## Environment')[0];

// ============================================================================
// 1. Comments and table rows survive every later rewrite
// ============================================================================

describe('comments and table rows moved into .ai/', () => {
  const FENCED = ['<!-- keep me -->', '| a | b |', 'make deploy   ', '', '## not a heading'];

  it.each([['```'], ['~~~'], ['````']])('keep every line of a %s block, through a second tidy and adf fmt', async fence => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      const block = `${fence}sh\n${FENCED.join('\n')}\n${fence}`;
      write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\nIntro words <!-- inline note -->\n\n<!-- standalone comment -->\n\n| col | val |\n|-----|-----|\n| x   | y   |\n\n${block}\n`.replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      // As adf fmt lays it out (#487): a blank line inside the block takes the section's
      // two-space indent, and line ends are trimmed.
      const item = `  - ${block.split('\n').map((line, i) => (i === 0 ? line : line === '' ? '  ' : `    ${line.trimEnd()}`)).join('\n')}`;
      expect(ai()).toContain(item);

      // A second tidy that rewrites the same module, then fmt on every module.
      fs.appendFileSync('CLAUDE.md', '\n## More\n\n- Never merge red builds to main.\n');
      await tidy('CLAUDE.md');
      rewriteModules();
      const after = ai();
      expect(after).toContain('Never merge red builds to main.');
      for (const line of ['Intro words <!-- inline note -->', '<!-- standalone comment -->', '| col | val |', '| x   | y   |']) {
        expect(after).toContain(line);
      }
      // The block's lines are unchanged apart from their indent; line ends are trimmed, as before 3.0.0.
      expect(after).toContain(item.split('\n').slice(1, 4).map(l => l.trimEnd()).join('\n'));
      expect(after).toContain(`    ${fence}\n`);
      rewriteModules();
      expect(ai()).toBe(after);
    }
  });
});

// ============================================================================
// 2. Only an exact duplicate is dropped
// ============================================================================

describe('near-duplicates', () => {
  it('moves a code block that differs by one flag and a rule that differs by one word', async () => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Deploys\n\n\`\`\`sh\n${NEAR_CODE} --minify\n\`\`\`\n\n- ${NEAR_RULE.replace('production', 'staging')}\n`);
    await tidy('CLAUDE.md');
    expect(ai()).toContain(`${NEAR_CODE} --minify`);
    expect(ai()).toContain(NEAR_RULE.replace('production', 'staging'));
    expect(ai()).toContain(NEAR_RULE);
    expect(read('CLAUDE.md')).not.toContain('--minify');
  });

  it('drops an exact duplicate, whitespace aside, and does not add it twice', async () => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Deploys\n\n\`\`\`sh\n${NEAR_CODE.replace(/ /g, '  ')}\n\`\`\`\n\n- ${NEAR_RULE}\n- A new rule.\n`);
    await tidy('CLAUDE.md');
    const after = ai();
    expect(after.split(NEAR_RULE)).toHaveLength(2);
    expect(after.split('wrangler deploy')).toHaveLength(2);
    expect(after).toContain('A new rule.');
    expect(read('CLAUDE.md')).not.toMatch(/wrangler|Friday/);
  });

  it('keeps both of two near-identical items from the same file', async () => {
    write('AGENTS.md', `${OLD_POINTERS['AGENTS.md']}\n## Deploys\n\n- Run the deploy script with the verbose flag.\n- Run the deploy script with the quiet flag.\n`);
    await tidy('AGENTS.md');
    expect(ai()).toContain('verbose flag');
    expect(ai()).toContain('quiet flag');
  });

  // Code in .ai/ and code in the vendor file that differ only in whitespace: not a duplicate.
  it.each([
    ['py', 'python indentation', 'if x:\n    deploy()\ncleanup()', 'if x:\n    deploy()\n    cleanup()'],
    ['make', 'Makefile tabs', 'build:\n\tpnpm run build', 'build:\n    pnpm run build'],
    ['yaml', 'YAML nesting', 'jobs:\n  test:\n    steps: 2', 'jobs:\n  test:\n  steps: 2'],
    ['sh', 'spaces in a quoted string', 'echo "a  b"', 'echo "a b"'],
  ])('moves a %s block that differs from .ai/ only in %s', async (lang, _name, inAi, inVendor) => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      write('.ai/core.adf', `ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n  - \`\`\`${lang}\n    ${inAi.replace(/\n/g, '\n    ')}\n    \`\`\`\n`);
      write('CLAUDE.md', `${CLAUDE_OLD}\n## Context\n\n\`\`\`${lang}\n${inVendor}\n\`\`\`\n`.replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      rewriteModules();
      expect(ai(), eol).toContain(`\`\`\`${lang}\n    ${inVendor.replace(/\n/g, '\n    ')}\n    \`\`\``);
      expect(ai(), eol).toContain(`\`\`\`${lang}\n    ${inAi.replace(/\n/g, '\n    ')}\n    \`\`\``);
    }
  });

  it('drops the same code block, line endings, line ends and the list indent aside', async () => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      const code = 'build:\n\tpnpm run build\n\n  if [ -n "$X" ]; then  echo  "x"; fi';
      write('.ai/core.adf', `ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n  - \`\`\`make\n    ${code.replace(/\n(?=.)/g, '\n    ')}\n    \`\`\`\n`);
      write('CLAUDE.md', `${CLAUDE_OLD}\n## Context\n\n\`\`\`make\n${code.replace('build:', 'build:  ')}\n\`\`\`\n\n- A new rule.\n`.replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      expect(ai().split('pnpm run build'), eol).toHaveLength(2);
      expect(ai(), eol).toContain('A new rule.');
    }
  });

  // CommonMark indented code and code spans: whitespace counts there too.
  it.each([
    ['indented code', 'Run this:\n\n    if x:\n        deploy()\n    cleanup()\n', 'Run this:\n\n    if x:\n        deploy()\n        cleanup()\n', '        cleanup()'],
    ['a code span', "- Format with `printf '%s  %s'` (two spaces)\n", "- Format with `printf '%s %s'` (two spaces)\n", "printf '%s %s'"],
  ])('moves %s that differs from .ai/ only in whitespace', async (_name, first, second, kept) => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Deploy\n\n${first}`);
    await tidy('CLAUDE.md');
    fs.appendFileSync('CLAUDE.md', `\n## Deploy v2\n\n${second}`);
    await tidy('CLAUDE.md');
    rewriteModules();
    expect(ai()).toContain(kept);
    await tidy('CLAUDE.md');
    expect(ai().split(kept)).toHaveLength(2);
  });

  it('still drops one line of prose that differs only in spaces outside a code span', async () => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\n- Run  \`make  lint\`   before pushing.\n`);
    await tidy('CLAUDE.md');
    fs.appendFileSync('CLAUDE.md', '\n## More\n\n- Run `make  lint` before  pushing.\n');
    await tidy('CLAUDE.md');
    expect(ai().split('make  lint')).toHaveLength(2);
  });

  it('writes the same item once a run: two vendor files, two sections, two modules', async () => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\n- Always review migrations by hand.\n\n## Deploy with wrangler and docker\n\n- Always run the smoke check first.\n`);
    write('AGENTS.md', `${OLD_POINTERS['AGENTS.md']}\n## Notes\n\n- Always review migrations by hand.\n- Always  review migrations by hand.\n\n## Testing the parser\n\n- Always run the smoke check first.\n`);
    out = [];
    expect(await adfCommand(TEXT, ['tidy'])).toBe(0);
    expect(ai().split('review migrations by hand')).toHaveLength(2);
    expect(ai().split('Always run the smoke check first.')).toHaveLength(2);
  });

  it('adf migrate writes the same item once a run too', async () => {
    write('CLAUDE.md', '# CLAUDE.md\n\n## Rules\n\n- Always review migrations by hand.\n- Use pnpm, never npm.\n\n## More\n\n- Always review migrations by hand.\n');
    out = [];
    expect(await adfCommand(TEXT, ['migrate', '--source', 'CLAUDE.md', '--no-backup'])).toBe(0);
    expect(ai().split('Always review migrations by hand.')).toHaveLength(2);
  });

  it('adf migrate writes a code block once across two vendor files, and not again on a later run', async () => {
    const body = '# Project\n\n## Deploy\n\n- Always run the smoke check first.\n\n~~~sh\nwrangler deploy --env staging\n~~~\n';
    write('CLAUDE.md', body);
    write('AGENTS.md', body);
    expect(await adfCommand(TEXT, ['migrate', '--merge-strategy', 'dedupe', '--no-backup'])).toBe(0);
    expect(ai().split('wrangler deploy --env staging')).toHaveLength(2);
    expect(ai().split('Always run the smoke check first.')).toHaveLength(2);
    // A later run into the same text section adds nothing it already holds.
    write('GEMINI.md', body);
    expect(await adfCommand(TEXT, ['migrate', '--source', 'GEMINI.md', '--merge-strategy', 'dedupe', '--no-backup'])).toBe(0);
    expect(ai().split('wrangler deploy --env staging')).toHaveLength(2);
  });

  // #487: migrate summarised a plain ``` block (bash/sh: 3 lines, others: 1) and lost the rest.
  // The blocks carry blank lines, indentation and a tab, which must come back exactly.
  const BLOCKS: Array<[lang: string, lines: string[]]> = [
    ['bash', ['pnpm install', 'pnpm build', '', 'pnpm test', 'pnpm lint', 'pnpm deploy-check']],
    ['python', ['import os', '', 'def main():', '    if os.getcwd():', '        print(os.getcwd())']],
    ['makefile', ['build:', '\tpnpm build']],
    ['', ['no language', '  second line']],
  ];
  const PLAIN_FENCES = `# Project\n\n## Build\n\n${BLOCKS.map(([lang, lines]) => `\`\`\`${lang}\n${lines.join('\n')}\n\`\`\`\n`).join('\n')}`;

  /**
   * Each block is in .ai/ once, between its own fences, every line exactly as
   * written once the module's indent (the closing fence's) is taken off.
   */
  function expectWholeBlocks(text: string): void {
    const lines = text.split('\n');
    for (const [lang, body] of BLOCKS) {
      const openers = lines.flatMap((line, i) =>
        line.trim().replace(/^- /, '') === '```' + lang && lines[i + 1]?.trim() === body[0].trim() ? [i] : []);
      expect(openers, `one \`\`\`${lang} block`).toHaveLength(1);
      const open = openers[0];
      const close = lines.findIndex((line, i) => i > open && line.trim() === '```');
      const indent = lines[close].length - lines[close].trimStart().length;
      const got = lines.slice(open + 1, close).map(line => (line.trim() === '' ? '' : line.slice(indent)));
      expect(got, `\`\`\`${lang} body`).toEqual(body);
    }
    expect(text).not.toContain('[Build commands]');
    expect(text).not.toContain('(...)');
  }

  const moduleTexts = (): Map<string, string> =>
    new Map(fs.readdirSync('.ai').filter(n => n.endsWith('.adf')).map(f => [f, read(`.ai/${f}`)]));

  /** What `charter adf fmt --check` asks of each module the run wrote (the fixture's own need not pass). */
  function expectWrittenModulesCanonical(before: Map<string, string>, only: (text: string) => boolean = () => true): void {
    const written = [...moduleTexts()].filter(([f, text]) => before.get(f) !== text && only(text));
    expect(written.length, 'modules written').toBeGreaterThan(0);
    for (const [f, text] of written) expect(formatAdf(parseAdf(text)), `.ai/${f} is canonical`).toBe(text);
  }

  it('adf migrate keeps every line of a plain ``` code block, whatever its language (#487)', async () => {
    write('CLAUDE.md', PLAIN_FENCES);
    expect(await adfCommand(TEXT, ['migrate', '--source', 'CLAUDE.md', '--no-backup'])).toBe(0);
    expect(read('CLAUDE.md')).not.toContain('pnpm deploy-check');
    expectWholeBlocks(ai());
    // A later rewrite keeps the blocks whole.
    rewriteModules();
    expectWholeBlocks(ai());
  });

  it('adf migrate, adf tidy and bootstrap leave modules that pass adf fmt --check, blank lines in code included (#487)', async () => {
    write('CLAUDE.md', PLAIN_FENCES);
    let before = moduleTexts();
    expect(await adfCommand(TEXT, ['migrate', '--source', 'CLAUDE.md', '--no-backup'])).toBe(0);
    expectWrittenModulesCanonical(before);
    const withBlocks = fs.readdirSync('.ai').find(f => read(`.ai/${f}`).includes('pnpm deploy-check'))!;
    out = [];
    expect(await adfCommand(TEXT, ['fmt', `.ai/${withBlocks}`, '--check'])).toBe(0);

    scaffold();
    write('CLAUDE.md', `${CLAUDE_OLD}\n${PLAIN_FENCES.replace('# Project\n\n', '')}`);
    before = moduleTexts();
    await tidy('CLAUDE.md');
    expectWholeBlocks(ai());
    expectWrittenModulesCanonical(before);

    fs.rmSync('.ai', { recursive: true, force: true });
    write('CLAUDE.md', PLAIN_FENCES);
    expect(await bootstrapCommand(TEXT, ['--yes', '--preset', 'worker', '--skip-install', '--skip-doctor'])).toBe(0);
    // Only the modules holding migrated code: bootstrap's own scaffold templates are another matter.
    expectWrittenModulesCanonical(new Map(), text => text.includes('```'));
  });

  it('bootstrap --yes keeps every line of a plain ``` code block it migrates (#487)', async () => {
    fs.rmSync('.ai', { recursive: true, force: true });
    write('CLAUDE.md', PLAIN_FENCES);
    expect(await bootstrapCommand(TEXT, ['--yes', '--preset', 'worker', '--skip-install', '--skip-doctor'])).toBe(0);
    expect(read('CLAUDE.md')).not.toContain('pnpm deploy-check');
    expectWholeBlocks(ai());
  });

  it('bootstrap --yes migrates the same code block once from two vendor files', async () => {
    fs.rmSync('.ai', { recursive: true, force: true });
    const body = '- Always run the smoke check first.\n\n~~~sh\nwrangler deploy --env staging\n~~~\n';
    // Different headings route the same text to different modules.
    write('CLAUDE.md', `# Project\n\n## Deploy with wrangler and docker\n\n${body}`);
    write('AGENTS.md', `# Project\n\n## Testing the parser\n\n${body}`);
    await bootstrapCommand(TEXT, ['--yes', '--preset', 'worker', '--skip-install', '--skip-doctor']);
    expect(read('CLAUDE.md')).not.toContain('wrangler deploy --env staging');
    expect(ai().split('wrangler deploy --env staging')).toHaveLength(2);
    expect(ai().split('Always run the smoke check first.')).toHaveLength(2);
  });

  // 2.x tidy wrote code at column 0, so the parser cannot tell how far its lines were indented.
  it.each([
    ['a different program', 'def deploy():\n  run()\ncleanup()'],
    ['the same text', 'def deploy():\n    run()\n  cleanup()'],
  ])('moves code from the vendor file when .ai/ holds it in the 2.x layout: %s', async (_name, inVendor) => {
    write('.ai/infra.adf', 'ADF: 0.1\n\n📋 CONTEXT [advisory]:\n  - ```py\ndef deploy():\n    run()\n  cleanup()\n```\n');
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Deploy\n\n\`\`\`py\n${inVendor}\n\`\`\`\n`);
    await tidy('CLAUDE.md');
    expect(ai()).toContain(`\`\`\`py\n    ${inVendor.replace(/\n/g, '\n    ')}\n    \`\`\``);
    expect(read('CLAUDE.md')).not.toContain('def deploy');
  });

  it.each([['as written'], ['after adf fmt --write'], ['with CRLF']])('does not count the generated context.adf as the user\'s text, %s', async how => {
    const generated = ['ADF: 0.1', 'ROLE: Live session snapshot for warm-start context', '', 'STATE:', '  GENERATED_AT: 2026-01-01T00:00:00.000Z', '  EXPIRES_AT: 2026-01-01T01:00:00.000Z', '  SOURCES_REQUESTED: git', '  SOURCES_USED: git', '  REPO_ROOT: repo', '', 'OPEN_WORK:', '  - none', '', 'RECENT_ACTIVITY:', '  - none', '', 'PENDING_DECISIONS:', '  - none', '', 'WARNINGS:', '  - Always review migrations by hand.', ''].join('\n');
    write('.ai/context.adf', how === 'with CRLF' ? generated.replace(/\n/g, '\r\n') : generated);
    if (how === 'after adf fmt --write') expect(await adfCommand(TEXT, ['fmt', '.ai/context.adf', '--write'])).toBe(0);
    const context = read('.ai/context.adf');
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\n- Always review migrations by hand.\n- none\n`);
    await tidy('CLAUDE.md');
    const modules = fs.readdirSync('.ai').filter(f => f !== 'context.adf').map(f => read(`.ai/${f}`)).join('\n');
    expect(modules).toContain('- Always review migrations by hand.');
    expect(modules).toContain('- none');
    expect(read('.ai/context.adf')).toBe(context);
  });

  it('checks each item against .ai/ in linear time', async () => {
    const rules = Array.from({ length: 5000 }, (_, i) => `- Never deploy service number ${i} on a Friday without approval from the on-call lead.`);
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Rules\n\n${rules.join('\n')}\n`);
    const start = Date.now();
    await tidy('CLAUDE.md');
    expect(Date.now() - start).toBeLessThan(5000);
    expect(ai()).toContain('service number 4999 ');
  }, 60000);
});

// ============================================================================
// 2b. A line that looks like an ADF header stays the user's text
// ============================================================================

describe('lines that look like ADF headers', () => {
  const NOTES = '\n## Notes\n\nThe repo is a pnpm workspace.\nIMPORTANT: run the full suite before pushing.\n\n## Build\n\nThe build uses tsc project references.\n';

  it.each([['a second tidy'], ['adf fmt --write']])('keeps a paragraph line like IMPORTANT: through %s', async how => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      write('CLAUDE.md', (CLAUDE_OLD + NOTES).replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      if (how === 'a second tidy') {
        fs.appendFileSync('CLAUDE.md', '\n## More\n\n- Never force-push to main.\n');
        await tidy('CLAUDE.md');
      } else {
        for (const f of fs.readdirSync('.ai').filter(n => n.endsWith('.adf'))) {
          out = [];
          expect(await adfCommand(TEXT, ['fmt', `.ai/${f}`, '--write'])).toBe(0);
        }
      }
      rewriteModules();
      const after = ai();
      expect(after, eol).toContain('IMPORTANT: run the full suite before pushing.');
      expect(after, eol).toContain('The build uses tsc project references.');
      expect(after, eol).not.toMatch(/^IMPORTANT/m);
      for (const f of fs.readdirSync('.ai')) expect(parseAdf(read(`.ai/${f}`)).sections.map(s => s.key), f).not.toContain('IMPORTANT');
    }
  });

  it('keeps the text after the colon of a section whose body is a list', async () => {
    const section = 'IMPORTANT: run the full suite before pushing.\n  - The build uses tsc project references.\n';
    write('.ai/core.adf', `ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n\n${section}`);
    rewriteModules();
    expect(read('.ai/core.adf')).toContain(section);
  });
});

// ============================================================================
// 2c. Text after the colon of a manifest list is not a module (#448)
// ============================================================================

describe('manifest sections with text after the colon', () => {
  const MANIFEST = 'ADF: 0.1\n\n🎯 ROLE: Test project\n\n📦 DEFAULT_LOAD:\n  - core.adf\n  - state.adf\n\n📂 ON_DEMAND:\n  - infra.adf (Triggers on: deploy, docker, wrangler)\n';

  async function codes(): Promise<Record<string, number>> {
    const result: Record<string, number> = {};
    for (const args of [['evidence', '--ci'], ['bundle', '--task', 'deploy with wrangler'], ['fmt', '.ai/manifest.adf', '--check']]) {
      out = [];
      result[args[0]] = await adfCommand(TEXT, args).catch(() => -1);
    }
    return result;
  }

  it.each([
    ['DEFAULT_LOAD', '📦 DEFAULT_LOAD:', '📦 DEFAULT_LOAD: always loaded'],
    ['ON_DEMAND', '📂 ON_DEMAND:', '📂 ON_DEMAND: loaded by keyword'],
    ['VENDORS', 'wrangler)\n', 'wrangler)\n\nVENDORS: as recorded by charter\n  - CLAUDE.md: pointer\n'],
  ])('%s keeps its modules, and evidence and bundle exit as before', async (_key, plain, inline) => {
    write('.ai/manifest.adf', MANIFEST);
    const before = await codes();
    expect(before.evidence).toBe(0);
    expect(before.bundle).toBe(0);
    write('.ai/manifest.adf', MANIFEST.replace(plain, inline));
    const manifest = parseManifest(parseAdf(read('.ai/manifest.adf')));
    expect(manifest.defaultLoad).toEqual(['core.adf', 'state.adf']);
    expect(manifest.onDemand.map(m => m.path)).toEqual(['infra.adf']);
    expect(manifest.vendors.every(v => v.file !== null)).toBe(true);
    const { fmt: _fmt, ...withoutFmt } = before;
    expect(await codes()).toMatchObject(withoutFmt);
    // adf fmt keeps the text after the colon, and the result is canonical
    rewriteModules();
    expect(read('.ai/manifest.adf')).toContain(`${inline.split('\n').find(l => /: [a-z]/.test(l))!.replace(/^\S+ /, '')}\n`);
    expect(await codes()).toEqual(before);
  });
});

// ============================================================================
// 3. Text that should stay is kept in the vendor file
// ============================================================================

describe('text that should stay', () => {
  const STAY = [
    '- On WSL, use foo.',
    '- Do not edit this file by hand; regenerate it with make gen.',
    '- Windows users: run the PowerShell script instead.',
    '| shell | windows command |\n|-------|-----------------|\n| pwsh  | ./deploy.ps1    |',
  ];
  const BODY = `\n## Deploys\n\n- On WSL, use foo.\n- Never deploy on a Friday afternoon.\n- Do not edit this file by hand; regenerate it with make gen.\n\nWindows users: run the PowerShell script instead.\n\n| shell | windows command |\n|-------|-----------------|\n| pwsh  | ./deploy.ps1    |\n`;

  it.each([
    ['CLAUDE.md', 'an Environment section', CLAUDE_OLD, '## Environment\n'],
    ['CLAUDE.md', 'the hybrid Module Index', OLD_POINTERS['CLAUDE.md (hybrid)'], '## Environment\n'],
    ['CLAUDE.md', 'only a Boot Protocol section', `${WITHOUT_ENV}## Boot Protocol\n- Read the runbook.\n`, '## Boot Protocol\n- Read the runbook.'],
    ['CLAUDE.md', 'Session Start lines of its own', `${WITHOUT_ENV.replace('## Session Start\n', '## Session Start\n\nMy own session note.\n')}`, 'My own session note.'],
    ['AGENTS.md', 'no kept section', OLD_POINTERS['AGENTS.md'], ''],
    ['.cursorrules', 'no kept section', OLD_POINTERS['.cursorrules'], ''],
  ])('%s with %s keeps it under ## Environment', async (file, _name, pointer, alsoKept) => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      write(file, (pointer + BODY).replace(/\n/g, eol));
      await tidy(file);
      const once = read(file);
      const lf = once.replace(/\r\n/g, '\n');
      expect(lf).toContain(`## Environment\n${STAY.join('\n')}\n`);
      expect(lf).toContain(alsoKept);
      expect(ai()).toContain('Never deploy on a Friday afternoon.');
      expect(lf).not.toContain('Friday');
      await tidy(file);
      expect(read(file)).toBe(once);
    }
  });

  it('keeps the lines the user wrote in the pointer header, and leaves out Charter lines', async () => {
    const header = '> Tip: run make lint before pushing.\n<!-- my own note -->\n### Quick notes';
    write('AGENTS.md', OLD_POINTERS['AGENTS.md'].replace('\n> See', () => `\n${header}\n> See`) + '\n- Keep PRs small.\n## Deploys\n\n- Never deploy on a Friday afternoon.\n');
    await tidy('AGENTS.md');
    const once = read('AGENTS.md');
    expect(once).toContain(`## Environment\n${header}\n`);
    expect(ai()).toContain('Keep PRs small.');
    const generated = charterTemplateLines();
    expect(once.split('## Environment')[1].split('\n').filter(l => generated.has(l.trim()))).toEqual([]);
    await tidy('AGENTS.md');
    expect(read('AGENTS.md')).toBe(once);
  });

  it('kept text survives vendor restore and compile, even with --force', async () => {
    for (const args of [['vendor', 'restore', 'CLAUDE.md'], ['compile', '--target', 'claude', '--write', '--mode', 'compiled', '--force']]) {
      scaffold();
      write('CLAUDE.md', CLAUDE_OLD + BODY);
      await tidy('CLAUDE.md');
      out = [];
      expect(await adfCommand(TEXT, args), args.join(' ')).toBe(0);
      expect(read('CLAUDE.md'), args.join(' ')).toContain(STAY.join('\n'));
    }
  });

  it('does not report the kept text as bloat afterwards', async () => {
    write('CLAUDE.md', CLAUDE_OLD + BODY);
    await tidy('CLAUDE.md');
    out = [];
    await doctorCommand(JSON_OPTS, ['--adf-only']);
    const checks = (JSON.parse(out.join('\n')) as { checks: Array<{ name: string; status: string }> }).checks;
    expect(checks.find(c => c.name === 'adf vendor bloat')?.status).toBe('PASS');
    out = [];
    expect(await adfCommand(JSON_OPTS, ['tidy', '--dry-run', '--ci', '--source', 'CLAUDE.md'])).toBe(0);
  });
});

// ============================================================================
// 4. A failed module write leaves the vendor file alone
// ============================================================================

describe('module writes come first', () => {
  it('leaves the vendor file untouched when a module cannot be written', async () => {
    write('.ai/core.adf', 'ADF: 9.9\n\n📋 CONTEXT:\n  - TypeScript monorepo\n');
    const before = `${CLAUDE_OLD}\n## Notes\n\n- Always review migrations by hand.\n`;
    write('CLAUDE.md', before);
    await expect(adfCommand(TEXT, ['tidy', '--source', 'CLAUDE.md'])).rejects.toThrow(/Unsupported ADF version/);
    expect(read('CLAUDE.md')).toBe(before);
  });
});

// ============================================================================
// 5. Property: every line the user wrote is somewhere after tidy, run twice
// ============================================================================

const BODIES: Record<string, string> = {
  'rules and code': `\n## Deploys\n\n- Never deploy on a Friday afternoon.\n- Run the smoke tests first.\n  - nested: check the dashboard\n    - deeper: and the logs\n\nIntro words about the architecture.\n\n\`\`\`sh\n<!-- keep me in fence -->\n| a | b |\nmake deploy\n\`\`\`\n\n~~~yaml\nPORT: 3000\n## not a heading\n~~~\n`,
  'comments and tables': '\n## Reference\n\nIntro words <!-- inline note -->\n\n<!-- standalone comment -->\n\n| col | val |\n|-----|-----|\n| x   | y   |\n\n1. First numbered step\n2. Second numbered step\n',
  'near-duplicates': `\n## Deploys\n\n\`\`\`sh\n${NEAR_CODE} --minify\n\`\`\`\n\n- ${NEAR_RULE.replace('production', 'staging')}\n- ${NEAR_RULE}\n`,
  'text that stays': '\n## Deploys\n\n- On WSL, use foo.\n- Never deploy on a Friday afternoon.\n- Do not edit this file by hand; regenerate it with make gen.\n\nWindows users: run the PowerShell script instead.\n\n| shell | windows command |\n|-------|-----------------|\n| pwsh  | ./deploy.ps1    |\n\n### WSL notes\n\n```sh\n# windows only\nmake win\n```\n',
  'kept sections': '\n## Boot Protocol\n\n- Read the runbook.\n- On WSL, export DISPLAY first.\n\n## Deploys\n\n- On WSL, use foo.\n- Never deploy on a Friday afternoon.\n',
  'session start': '\n## Session Start\n\nMy own session note.\n\n- On WSL, start the agent first.\n\n## Deploys\n\n- Never deploy on a Friday afternoon.\n',
  'header-like lines': '\n## Notes\n\nThe repo is a pnpm workspace.\nIMPORTANT: run the full suite before pushing.\nPORT: 3000 on a continuation line\nALLCAPS:\n\n- NOTE: a list item that looks like a header\n- KEY: value in a list item\n\n```sh\nDEPLOY: now\n    INDENTED: too\nmake deploy\n```\n\nWARNING: a paragraph that starts like one.\nCONSTRAINTS: and goes on.\n\nThe build uses tsc project references.\n',
  'a fence never closed':'\n## Deploys\n\n- Never deploy on a Friday afternoon.\n- On WSL, use foo.\n\n```sh\nmake deploy\n## Environment\n- Use WSL\n',
};

const BASES: Array<[name: string, file: string, pointer: string]> = [
  ['CLAUDE.md', 'CLAUDE.md', CLAUDE_OLD],
  ['CLAUDE.md (hybrid)', 'CLAUDE.md', OLD_POINTERS['CLAUDE.md (hybrid)']],
  ['AGENTS.md', 'AGENTS.md', OLD_POINTERS['AGENTS.md']],
  ['.cursorrules', '.cursorrules', OLD_POINTERS['.cursorrules']],
  ['GEMINI.md', 'GEMINI.md', OLD_POINTERS['GEMINI.md']],
];

/** A line as tidy may write it elsewhere: list markers and ### dropped, nothing else. */
function words(line: string): string {
  let t = line.trim();
  for (let prev = ''; prev !== t;) {
    prev = t;
    t = t.replace(/^(?:[-*+]|\d{1,9}[.)])\s+/, '').replace(/^#{3,6}\s+/, '').trim();
  }
  return t;
}

describe('property: tidy never loses a line', () => {
  const cases = BASES.flatMap(([base, file, pointer]) => Object.entries(BODIES).flatMap(([body, text]) =>
    ['\n', '\r\n'].map(eol => [`${base} + ${body}${eol === '\r\n' ? ' (CRLF)' : ''}`, file, pointer, text, eol] as const)));

  it.each(cases)('%s', async (_name, file, pointer, body, eol) => {
    write(file, (pointer + body).replace(/\n/g, eol));
    // H2 headings of moved sections only route the items under them, so they are not checked.
    const all = body.split('\n');
    const inCode = codeFenceMask(all);
    const lines = all.filter((l, i) => l.trim() !== '' && (inCode[i] || !l.startsWith('## ')));
    let first = '';
    for (let run = 1; run <= 2; run++) {
      await tidy(file);
      rewriteModules();
      const everything = `${read(file).replace(/\r\n/g, '\n')}\n${ai()}`;
      expect(lines.filter(l => !everything.includes(words(l))), `run ${run}`).toEqual([]);
      if (run === 1) first = everything;
      else expect(everything).toBe(first);
    }
  });
});
