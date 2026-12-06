/**
 * adf tidy may move the user's text into .ai/ or keep it in the vendor file,
 * but never loses it (#448): not when a module is rewritten later, not when
 * .ai/ has a near-duplicate, and not when the text should stay.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codeFenceMask, formatAdf, parseAdf } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { adfCommand } from '../commands/adf';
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

  it.each([['```'], ['~~~'], ['````']])('keep a %s block byte for byte, through a second tidy and adf fmt', async fence => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      const block = `${fence}sh\n${FENCED.join('\n')}\n${fence}`;
      write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\nIntro words <!-- inline note -->\n\n<!-- standalone comment -->\n\n| col | val |\n|-----|-----|\n| x   | y   |\n\n${block}\n`.replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      const item = `  - ${block.replace(/\n(?=.)/g, '\n    ')}`;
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
      // The block's lines are unchanged apart from their indent, trailing spaces included.
      expect(after).toContain(item.split('\n').slice(1, 4).join('\n'));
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
    ['sh', 'a trailing space', 'make deploy', 'make deploy '],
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

  it('drops the same code block, line endings and the list indent aside', async () => {
    for (const eol of ['\n', '\r\n']) {
      scaffold();
      const code = 'build:\n\tpnpm run build\n\n  if [ -n "$X" ]; then  echo  "x"; fi';
      write('.ai/core.adf', `ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n  - \`\`\`make\n    ${code.replace(/\n(?=.)/g, '\n    ')}\n    \`\`\`\n`);
      write('CLAUDE.md', `${CLAUDE_OLD}\n## Context\n\n\`\`\`make\n${code}\n\`\`\`\n\n- A new rule.\n`.replace(/\n/g, eol));
      await tidy('CLAUDE.md');
      expect(ai().split('pnpm run build'), eol).toHaveLength(2);
      expect(ai(), eol).toContain('A new rule.');
    }
  });

  it('writes the same item from two vendor files once', async () => {
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\n- Always review migrations by hand.\n`);
    write('AGENTS.md', `${OLD_POINTERS['AGENTS.md']}\n## Notes\n\n- Always review migrations by hand.\n- Always  review migrations by hand.\n`);
    out = [];
    expect(await adfCommand(TEXT, ['tidy'])).toBe(0);
    expect(ai().split('review migrations by hand')).toHaveLength(2);
  });

  it('does not count the generated context.adf as the user\'s text', async () => {
    const generated = ['ADF: 0.1', 'ROLE: Live session snapshot for warm-start context', '', 'STATE:', '  GENERATED_AT: 2026-01-01T00:00:00.000Z', '  EXPIRES_AT: 2026-01-01T01:00:00.000Z', '  SOURCES_REQUESTED: git', '  SOURCES_USED: git', '  REPO_ROOT: repo', '', 'OPEN_WORK:', '  - none', '', 'RECENT_ACTIVITY:', '  - none', '', 'PENDING_DECISIONS:', '  - none', '', 'WARNINGS:', '  - Always review migrations by hand.', ''].join('\n');
    write('.ai/context.adf', generated);
    write('CLAUDE.md', `${CLAUDE_OLD}\n## Notes\n\n- Always review migrations by hand.\n- none\n`);
    await tidy('CLAUDE.md');
    const modules = fs.readdirSync('.ai').filter(f => f !== 'context.adf').map(f => read(`.ai/${f}`)).join('\n');
    expect(modules).toContain('- Always review migrations by hand.');
    expect(modules).toContain('- none');
    expect(read('.ai/context.adf')).toBe(generated);
  });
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
    write('.ai/core.adf', 'ADF: 0.1\n\n📋 CONTEXT:\n  - TypeScript monorepo\n\nIMPORTANT: run the full suite before pushing.\n  - The build uses tsc project references.\n');
    rewriteModules();
    expect(read('.ai/core.adf')).toContain('IMPORTANT:\n  - run the full suite before pushing.\n  - The build uses tsc project references.\n');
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
