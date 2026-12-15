import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { run } from '../index';
import { scoreCommand, buildBadgePayload, gradeToColor, markdownLinkTargets } from '../commands/score';
import type { BadgePayload } from '../commands/score';
import { POINTER_CLAUDE_MD } from '../commands/adf';
import OLD_POINTERS from './fixtures/pointers.v2.1.0.json';

const baseOptions: CLIOptions = {
  configPath: '.charter',
  format: 'json',
  ciMode: false,
  yes: false,
};

const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  vi.restoreAllMocks();
});

describe('scoreCommand', () => {
  it('gives a strong score to a well-grounded Charter-style repo', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.githooks'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.codex', 'skills', 'review'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'ready-repo',
      version: '1.0.0',
      scripts: {
        test: 'vitest run',
        'test:unit': 'vitest run src/index.ts',
      },
    }, null, 2));

    fs.writeFileSync(path.join(tmp, 'README.md'), `# Ready Repo

See \`src/index.ts\` and \`.ai/manifest.adf\`.

\`\`\`sh
npm test
npm run test:unit
\`\`\`
`);

    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), `# Working Rules

Use \`src/index.ts\` as the main entrypoint.
Review \`.ai/manifest.adf\` before changing architecture.

\`\`\`sh
charter adf evidence --auto-measure
\`\`\`
`);

    fs.writeFileSync(path.join(tmp, '.cursorrules'), `Keep edits small.
Check \`.ai/core.adf\` and \`.ai/state.adf\` before large changes.
`);

    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), `# Agents

Coordinate ownership before parallel changes.
Use \`npm test\` before handing work back.
`);

    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), `ADF: 0.1
ROLE: Repo context router

DEFAULT_LOAD:
  - core.adf
  - state.adf

ON_DEMAND:
  - backend.adf (Triggers on: API, Node, DB)
`);

    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), `ADF: 0.1

CONTEXT:
  - Service entrypoint: src/index.ts

CONSTRAINTS [load-bearing]:
  - Run npm test before merge
  - Keep API handlers pure at the edge

METRICS:
  entry_loc: 12 / 200 [lines]
`);

    fs.writeFileSync(path.join(tmp, '.ai', 'state.adf'), `ADF: 0.1
STATE:
  CURRENT: scoring implementation is active
  NEXT: keep docs synchronized
`);

    fs.writeFileSync(path.join(tmp, '.ai', 'backend.adf'), `ADF: 0.1
CONTEXT:
  - API routes live in src/index.ts
`);

    fs.writeFileSync(path.join(tmp, 'src', 'index.ts'), 'export const ready = true;\n');
    fs.writeFileSync(path.join(tmp, '.github', 'workflows', 'ci.yml'), 'name: CI\non: [push]\n');
    fs.writeFileSync(path.join(tmp, '.githooks', 'pre-commit'), '#!/usr/bin/env sh\nnpm test\n');
    fs.writeFileSync(path.join(tmp, '.codex', 'skills', 'review', 'SKILL.md'), '# Review Skill\n');
    fs.writeFileSync(path.join(tmp, '.claude', 'settings.json'), JSON.stringify({
      permissions: {
        allow: ['Bash(npm test)'],
      },
    }, null, 2));

    const { exitCode, report } = await captureJson(() => scoreCommand(baseOptions, []));

    expect(exitCode).toBe(0);
    expect(report.score.grade).toBe('A');
    expect(report.score.total).toBeGreaterThanOrEqual(95);
    expect(findCategory(report, 'agent-config')?.score).toBe(25);
    expect(findCategory(report, 'architecture')?.score).toBe(20);
    expect(findCategory(report, 'governance')?.score).toBe(10);
    expect(report.recommendations).not.toContainEqual(expect.stringContaining('charter bootstrap --yes'));
  });

  it('is registered in the top-level CLI and scores non-Charter repos without crashing', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.github', 'workflows'), { recursive: true });

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'plain-repo',
      version: '1.0.0',
      scripts: {
        test: 'node --test',
      },
    }, null, 2));

    fs.writeFileSync(path.join(tmp, 'README.md'), `# Plain Repo

Main module: \`src/app.ts\`

\`\`\`sh
npm test
\`\`\`
`);

    fs.writeFileSync(path.join(tmp, 'src', 'app.ts'), 'export const app = 1;\n');
    fs.writeFileSync(path.join(tmp, '.github', 'workflows', 'ci.yml'), 'name: CI\non: [push]\n');

    const { exitCode, report } = await captureJson(() => run(['score', '--format', 'json']));

    expect(exitCode).toBe(0);
    expect(report.score.total).toBeGreaterThan(0);
    expect(report.recommendations.some((item: string) => item.includes('charter bootstrap --yes'))).toBe(true);
    expect(report.recommendations.some((item: string) => item.includes('CLAUDE.md'))).toBe(true);
  });

  it('falls back to mtime freshness and flags stale config relative to code', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'stale-repo',
      version: '1.0.0',
      scripts: {
        test: 'node --test',
      },
    }, null, 2));

    fs.writeFileSync(path.join(tmp, 'README.md'), `# Stale Repo

\`\`\`sh
npm test
\`\`\`
`);
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), '# Repo Rules\n\nRun `npm test` before merge.\n');
    fs.writeFileSync(path.join(tmp, '.cursorrules'), 'Keep changes localized.\n');
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# Agents\n\nCoordinate work.\n');
    fs.writeFileSync(path.join(tmp, 'src', 'app.ts'), 'export const stale = true;\n');

    const oldDate = new Date(Date.now() - (160 * 24 * 60 * 60 * 1000));
    const newDate = new Date(Date.now() - (2 * 24 * 60 * 60 * 1000));

    for (const file of ['CLAUDE.md', '.cursorrules', 'AGENTS.md']) {
      fs.utimesSync(path.join(tmp, file), oldDate, oldDate);
    }
    fs.utimesSync(path.join(tmp, 'src', 'app.ts'), newDate, newDate);

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    expect(report.signals.freshness.strategy).toBe('mtime');
    expect((report.signals.freshness.deltaDays || 0)).toBeGreaterThan(100);
    expect(findCategory(report, 'freshness')?.score).toBeLessThanOrEqual(2);
    expect(report.recommendations.some((item: string) => item.includes('Refresh agent config after recent code changes'))).toBe(true);
  });

  it('accepts absolute --ai-dir paths and still detects manifest.adf', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), `ADF: 0.1
DEFAULT_LOAD:
  - core.adf
`, 'utf8');
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), 'ADF: 0.1\n', 'utf8');

    const absAiDir = path.join(tmp, '.ai');
    const { report } = await captureJson(() => scoreCommand(baseOptions, ['--ai-dir', absAiDir]));

    expect(report.signals.agentConfig.manifest.exists).toBe(true);
    expect(report.signals.agentConfig.manifest.path).toBe('.ai/manifest.adf');
    expect(findCategory(report, 'architecture')?.summary).not.toContain('no ADF manifest');
  });

  it('grounding checker does not count URLs, env-var assignments, Windows paths, or HTTP routes as broken file references', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'fp-test', version: '1.0.0' }, null, 2));

    // CLAUDE.md intentionally contains every false-positive category from issues #163/#164.
    // None of these strings should appear in the broken-path list.
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), `# Rules

Env var assignment in a code block: \`AEGIS_LOCAL_URL=http://localhost:11434\`
Windows absolute path: \`C:/Users/kover/Documents/aegis-daemon\`
Bare Windows path fragment in prose: Files/Git/mingw64/bin/git-credential-manager.exe

HTTP API routes (from a routes table):
| /chat | Chat endpoint |
| /api/runs | Run list |
| /webhooks/voice/complete | Voice webhook |

URL-only link: [docs](https://example.com/guide)

Hostname with port: localhost:3000
`);

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;

    // None of the false-positive patterns should appear as broken references
    expect(broken.some((b: string) => b.includes('localhost:11434'))).toBe(false);
    expect(broken.some((b: string) => b.includes('AEGIS_LOCAL_URL'))).toBe(false);
    expect(broken.some((b: string) => /^[A-Za-z]:[\\/]/.test(b) || b.startsWith('C:/'))).toBe(false);
    expect(broken.some((b: string) => b === '/chat' || b === '/api/runs' || b.startsWith('/webhooks/'))).toBe(false);
    expect(broken.some((b: string) => b.includes('example.com'))).toBe(false);
    expect(broken.some((b: string) => b === 'localhost:3000')).toBe(false);
  });

  it.each([
    ['.ai', 'old', OLD_POINTERS['CLAUDE.md']], ['.context', 'old', OLD_POINTERS['CLAUDE.md']],
    ['.ai', 'new', POINTER_CLAUDE_MD], ['.context', 'new', POINTER_CLAUDE_MD],
  ])('does not penalize the generated optional snapshot fallback or the preflight example in %s (%s pointer)', async (aiDir, _age, pointer) => {
    const tmp = createTempRepo();
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, aiDir));
    fs.writeFileSync(path.join(tmp, aiDir, 'manifest.adf'), 'ADF: 0.1\nDEFAULT_LOAD:\n  - core.adf\n');
    fs.writeFileSync(path.join(tmp, aiDir, 'core.adf'), 'ADF: 0.1\nTASK: Test repository\n');
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), pointer.replaceAll('.ai/', `${aiDir}/`));

    const { report } = await captureJson(() => scoreCommand(baseOptions, ['--ai-dir', aiDir]));

    expect(report.signals.grounding.pathReferences.broken).toEqual([]);
    expect(findCategory(report, 'grounding')?.score).toBe(10);
    expect(fs.existsSync(path.join(tmp, aiDir, 'context.snapshot.json'))).toBe(false);
  });

  it('still checks user references to the snapshot and other missing paths in a managed pointer', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), POINTER_CLAUDE_MD
      + '\n## Project requirements\nRead `.ai/context.snapshot.json` and `docs/missing.md` before editing.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    expect(report.signals.grounding.pathReferences.broken).toContain('.ai/context.snapshot.json');
    expect(report.signals.grounding.pathReferences.broken).toContain('docs/missing.md');
  });

  it('does not exempt the same snapshot fallback in an unmanaged file or README', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);
    const fallback = OLD_POINTERS['CLAUDE.md'].split('\n').find((line) => line.startsWith('If `charter serve`'))!;
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), `# Project instructions\n\n${fallback}\n`);
    fs.writeFileSync(path.join(tmp, 'README.md'), `# Project\n\n${fallback}\n`);

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    expect(report.signals.grounding.pathReferences.broken.filter((ref: string) => ref === '.ai/context.snapshot.json')).toHaveLength(2);
  });

  it('grounding checker correctly tracks ./path-without-extension as a broken reference', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'rel-test', version: '1.0.0' }, null, 2));

    // ./docs/runbooks has no file extension — it must still be tracked because the explicit
    // ./ prefix makes the intent unambiguous. Regression for the normalizePathCandidate
    // stripping ./ before the prefix check ran.
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'See ./docs/runbooks for on-call procedures.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).toContain('docs/runbooks');
  });

  it('grounding checker resolves directory-tree filenames by unique basename', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'src', 'simulation'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'terminal'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'simulation', 'random.ts'), 'export const seed = 1;\n');
    fs.writeFileSync(path.join(tmp, 'src', 'terminal', 'terminalEvents.ts'), 'export type TerminalEvent = { kind: string };\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'tree-test', version: '1.0.0' }, null, 2));

    // A fenced directory tree expresses the path prefix structurally, through indentation, so the
    // tokens are real filenames with the prefix missing. Regression for #293.
    fs.writeFileSync(path.join(tmp, 'README.md'), [
      '# Tree Repo',
      '',
      '```',
      'src/',
      '  terminal/    terminalEvents.ts (event protocol)',
      '  simulation/  random.ts (seeded RNG)',
      '```',
      '',
      'The queue lives in simulation/random.ts.',
      '',
    ].join('\n'));

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).not.toContain('terminalEvents.ts');
    expect(broken).not.toContain('random.ts');
    expect(broken).not.toContain('simulation/random.ts');
  });

  it('grounding checker keeps an ambiguous basename broken rather than resolving it arbitrarily', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'a'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'b'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'a', 'index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(tmp, 'b', 'index.ts'), 'export const b = 2;\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'ambiguous-test', version: '1.0.0' }, null, 2));

    // Two files share the basename, so #293 basename resolution must not pick one.
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'Start reading at `index.ts` before anything else.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).toContain('index.ts');
  });

  it('grounding checker matches basenames case-sensitively', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
    // The only README lives in docs/, so neither reference resolves as a literal root path on a
    // case-sensitive or a case-insensitive filesystem — the basename index is what is under test.
    fs.writeFileSync(path.join(tmp, 'docs', 'README.md'), '# Docs\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'case-test', version: '1.0.0' }, null, 2));

    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'Read `README.md` first; the old `Readme.md` is gone.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).not.toContain('README.md');
    expect(broken).toContain('Readme.md');
  });

  it('grounding checker still reports a reference that exists nowhere in the repo', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'index.ts'), 'export const main = 1;\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'real-broken-test', version: '1.0.0' }, null, 2));

    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'Deploy config lives in `wrangler.toml` and the schema in `db/schema.sql`.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).toContain('wrangler.toml');
    expect(broken).toContain('db/schema.sql');
  });

  it('grounding checker keeps a unique basename broken when the referenced directory disagrees', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, 'test', 'fixtures'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'packages', 'core', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'harness', 'corpus'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'test', 'fixtures', 'database.yml'), 'adapter: sqlite3\n');
    fs.writeFileSync(path.join(tmp, 'packages', 'core', 'lib', 'helper.ts'), 'export const help = 1;\n');
    fs.writeFileSync(path.join(tmp, 'harness', 'corpus', 'worker.ts'), 'export default { fetch() {} };\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'wrong-dir-test', version: '1.0.0' }, null, 2));

    // Each basename is unique in the repo, so basename matching alone would resolve all three —
    // against a file in a directory the author never wrote. `config/database.yml` is not
    // test/fixtures/database.yml, a stale `src/utils/helper.ts` is documentation rot that
    // Grounding exists to surface, and `src/worker.ts` is not an unrelated test-corpus fixture.
    // Trailing-segment agreement keeps all three broken (#293).
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), [
      'Database settings live in `config/database.yml`.',
      'Shared helpers are in `src/utils/helper.ts`.',
      'No Cloudflare Worker artifacts: `src/worker.ts` is never generated.',
      '',
    ].join('\n'));

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).toContain('config/database.yml');
    expect(broken).toContain('src/utils/helper.ts');
    expect(broken).toContain('src/worker.ts');
  });

  it('grounding checker resolves a partial path prefix written from a nested source file', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'packages', 'adf', 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'packages', 'adf', 'src', 'parser.ts'), 'export const parse = 1;\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'nested-source-test', version: '1.0.0' }, null, 2));

    // The reference is authored inside .ai/, so resolveReferencedPath yields `.ai/src/parser.ts`,
    // which is not a suffix of packages/adf/src/parser.ts. Trailing-segment agreement must be
    // checked against the authored candidate, not the resolved path, or every reference made from
    // a non-root document breaks (#293).
    fs.writeFileSync(path.join(tmp, '.ai', 'manifest.adf'), 'MODULE parser\n  Entry point: `src/parser.ts`\n');
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'See `.ai/manifest.adf` for module routing.\n');

    const { report } = await captureJson(() => scoreCommand(baseOptions, []));

    const broken: string[] = report.signals.grounding.pathReferences.broken;
    expect(broken).not.toContain('.ai/src/parser.ts');
  });
});

describe('badge helpers', () => {
  it('gradeToColor maps every grade to the correct shields.io color', () => {
    expect(gradeToColor('A')).toBe('brightgreen');
    expect(gradeToColor('B')).toBe('green');
    expect(gradeToColor('C')).toBe('yellowgreen');
    expect(gradeToColor('D')).toBe('yellow');
    expect(gradeToColor('F')).toBe('red');
  });

  it('buildBadgePayload produces valid shields.io endpoint JSON shape', () => {
    const badge: BadgePayload = buildBadgePayload('A', 92);
    expect(badge).toEqual({
      schemaVersion: 1,
      label: 'agent context',
      message: 'A (92)',
      color: 'brightgreen',
    });
  });

  it('buildBadgePayload encodes all grades correctly', () => {
    const cases: Array<[Parameters<typeof buildBadgePayload>[0], number, string, string]> = [
      ['A', 95, 'A (95)', 'brightgreen'],
      ['B', 82, 'B (82)', 'green'],
      ['C', 73, 'C (73)', 'yellowgreen'],
      ['D', 62, 'D (62)', 'yellow'],
      ['F', 40, 'F (40)', 'red'],
    ];
    for (const [grade, score, message, color] of cases) {
      const badge = buildBadgePayload(grade, score);
      expect(badge.message).toBe(message);
      expect(badge.color).toBe(color);
    }
  });
});

describe('scoreCommand --badge', () => {
  it('prints shields.io JSON to stdout and returns 0', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'badge-test', version: '1.0.0' }, null, 2));

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { logs.push(String(msg ?? '')); });

    const exitCode = await scoreCommand(baseOptions, ['--badge']);

    expect(exitCode).toBe(0);
    expect(logs.length).toBeGreaterThan(0);
    const badge = JSON.parse(logs[0]) as BadgePayload;
    expect(badge.schemaVersion).toBe(1);
    expect(badge.label).toBe('agent context');
    expect(typeof badge.message).toBe('string');
    expect(['brightgreen', 'green', 'yellowgreen', 'yellow', 'orange', 'red']).toContain(badge.color);
  });

  it('--badge --write writes .charter/badge.json and prints to stdout', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'badge-write-test', version: '1.0.0' }, null, 2));

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => { logs.push(String(msg ?? '')); });

    const exitCode = await scoreCommand(baseOptions, ['--badge', '--write']);

    expect(exitCode).toBe(0);

    // stdout output
    expect(logs.length).toBeGreaterThan(0);
    const stdoutBadge = JSON.parse(logs[0]) as BadgePayload;
    expect(stdoutBadge.schemaVersion).toBe(1);

    // file written
    const badgePath = path.join(tmp, '.charter', 'badge.json');
    expect(fs.existsSync(badgePath)).toBe(true);
    const fileBadge = JSON.parse(fs.readFileSync(badgePath, 'utf8')) as BadgePayload;
    expect(fileBadge).toEqual(stdoutBadge);
  });

  it('--badge does not affect regular --format json or --ci behavior', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'no-badge', version: '1.0.0' }, null, 2));

    // Without --badge, format json still outputs full report
    const { exitCode, report } = await captureJson(() => scoreCommand(baseOptions, []));
    expect(exitCode).toBe(0);
    expect(report.score).toBeDefined();
    expect(report.categories).toBeDefined();
  });

  it('--badge --write creates .charter/ directory if it does not exist', async () => {
    const tmp = createTempRepo();
    process.chdir(tmp);

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'mkdir-test', version: '1.0.0' }, null, 2));

    // Ensure .charter does not exist
    const charterDir = path.join(tmp, '.charter');
    expect(fs.existsSync(charterDir)).toBe(false);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitCode = await scoreCommand(baseOptions, ['--badge', '--write']);

    expect(exitCode).toBe(0);
    expect(fs.existsSync(path.join(charterDir, 'badge.json'))).toBe(true);
  });
});

function createTempRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-score-test-'));
  tempDirs.push(tmp);
  return tmp;
}

async function captureJson(runCommand: () => Promise<number>): Promise<{ exitCode: number; report: any }> {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((message?: unknown) => {
    logs.push(String(message ?? ''));
  });

  const exitCode = await runCommand();
  return {
    exitCode,
    report: JSON.parse(logs[0]),
  };
}

function findCategory(
  report: { categories: Array<{ id: string; score: number; summary?: string }> },
  id: string
): { id: string; score: number; summary?: string } | undefined {
  return report.categories.find((category) => category.id === id);
}

describe('score on crafted pointer files', () => {
  it.each([
    ['[a](b) and [c](./d.md)', ['b', './d.md']],
    ['[[](x)', ['x']],
    ['[a [b] c](x)', []],
    ['[](x) [a]() [a](', []],
    ['[a]\n(b) [a](b\nc)', ['b\nc']],
  ])('finds the links in %j', (text, links) => {
    expect(markdownLinkTargets(text)).toEqual(links);
  });

  // A cloned repo's pointer files could stall charter score with these before #508: about 20 s, 30 s and
  // 30 s. Each file stays under the 256 KiB score reads, or it would be skipped and the test prove nothing.
  it('stays fast on a long run of [, of ) inside a path in backticks, or of . inside a path', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-score-stall-'));
    process.chdir(tmp);
    try {
      fs.writeFileSync('CLAUDE.md', `${'['.repeat(200_000)}\n${'[a]('.repeat(10_000)}\n`);
      fs.writeFileSync('AGENTS.md', `\`a${')'.repeat(200_000)}x\`\n`);
      fs.writeFileSync('GEMINI.md', `see a${'.'.repeat(200_000)}b.md\n`);
      for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) expect(fs.statSync(f).size).toBeLessThan(256 * 1024);
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const start = performance.now();
      await run(['score', '--format', 'json']);
      expect(performance.now() - start).toBeLessThan(5_000);
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
