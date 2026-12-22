/**
 * #538: adf migrate --merge-strategy replace wrote nothing to a section that was
 * a list already, and still turned the vendor file into a pointer.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdf } from '@stackbilt/adf';
import { adfMigrateCommand } from '../commands/adf-migrate';
import { bootstrapCommand } from '../commands/bootstrap';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: true };
const OLD_RULES = '\nCONSTRAINTS [load-bearing]:\n  - NEVER delete the vault\n';
const SOURCE = '# P\n\n## Notes\n\nRemember the blue key.\n';

let tmp: string;
let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-replace-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const core = (context: string) => fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\nCONTEXT:\n${context}${OLD_RULES}`);
const section = (key: string) => parseAdf(fs.readFileSync('.ai/core.adf', 'utf-8')).sections.find(s => s.key === key);

async function migrate(...args: string[]): Promise<string[][]> {
  vi.mocked(console.log).mockClear();
  expect(await adfMigrateCommand(options, ['--yes', '--merge-strategy', 'replace', ...args])).toBe(0);
  const { sources } = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)!.join(' '));
  return (sources as Array<{ actions: Array<{ type: string; detail: string }> }>)
    .map(s => s.actions.filter(a => a.type === 'MERGE').map(a => a.detail));
}

describe('adf migrate --merge-strategy replace (#538)', () => {
  it.each([
    ['list', '  - old one\n  - old two\n', 2],
    ['text', '  Some old text\n  on two lines\n', 1],
    ['list with code, which reads as text', '  - old one\n  - ```sh\n    make\n    ```\n', 2],
    ['map', '  OWNER: ann\n  TEAM: core\n', 2],
  ])('puts the migrated text in place of a %s section', async (_what, context, removed) => {
    core(context);
    fs.writeFileSync('CLAUDE.md', SOURCE);
    const detail = [[`+1 CONTEXT (in place of ${removed}, ${removed} of them not in the new text)`]];
    expect(await migrate('--dry-run')).toEqual(detail);
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
    expect(await migrate('--no-backup')).toEqual(detail);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).not.toContain('blue key');
  });

  it.each([
    ['its body left of the item, as 2.x wrote it', '  - ```sh\n  make a\n  - not an item\n  ```\n'],
    ['its body at column 0', '  - ```sh\nmake a\n```\n'],
    ['its body under the item', '  - ```sh\n    make a\n    ```\n'],
    ['its fence never closed', '  - ```sh\n    make a\n'],
  ])('counts every rule it removes after code with %s', async (_what, code) => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\nCONSTRAINTS [load-bearing]:\n  - NEVER push\n${code}  - NEVER log secrets\n  - ALWAYS sign\n`);
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- NEVER push\n');
    // Left of the item's text, a `- ` line in code cannot be told from a rule, so it counts
    const n = code.includes('not an item') ? 5 : 4;
    expect(await migrate('--dry-run')).toEqual([[`+1 CONSTRAINTS (in place of ${n}, ${n - 1} of them not in the new text)`]]);
  });

  it.each([
    ['inline code that starts a rule', '  - ```npm test``` before a push\n  - NEVER log secrets\n  - ```sh\n    make\n    ```\n', 4],
    ['a fence never closed before another one', '  - ```sh\n    make a\n  - NEVER log secrets\n  - ```sh\n    make\n    ```\n', 4],
    ['a fence never closed before a bare one in a rule', '  - ```sh\n    make a\n  - NEVER log secrets\n  - Run\n    ```\n    make\n    ```\n', 4],
    ['an empty fence never closed before another one', '  - ```\n  - NEVER log secrets\n  - ~~~\n    make\n    ~~~\n', 4],
    ['an empty fence never closed before a bare one in a rule', '  - ```\n  - NEVER log secrets\n  - Run\n    ```\n    make\n    ```\n', 4],
    ['a fence never closed before a bare one at column 0', '  - ```sh\nmake a\n  - NEVER log secrets\n  - Run\n```\nmake\n```\n', 4],
  ])('does not hide a rule after %s', async (_what, rules, count) => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\nCONSTRAINTS [load-bearing]:\n${rules}  - NEVER push\n`);
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- NEVER push\n');
    expect(await migrate('--dry-run')).toEqual([[`+1 CONSTRAINTS (in place of ${count}, ${count - 1} of them not in the new text)`]]);
  });

  it('replaces every copy of a section, with the text on its header line', async () => {
    fs.writeFileSync('.ai/core.adf', 'ADF: 0.1\n\nCONTEXT: Header fact\n  - old one\n\nCONTEXT:\n  - old two\n  - old three\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\nNew text.\n');
    expect(await migrate()).toEqual([['+1 CONTEXT (in place of 4, 4 of them not in the new text)']]);
    const text = fs.readFileSync('.ai/core.adf', 'utf-8');
    expect(text).toContain('CONTEXT:\n  - New text.');
    expect(text).not.toContain('Header fact');
    expect(text).not.toContain('old');
  });

  it('keeps the load-bearing weight of any copy of a section', async () => {
    fs.writeFileSync('.ai/core.adf', 'ADF: 0.1\n\nCONTEXT [advisory]:\n  - a\n\nCONTEXT [load-bearing]:\n  - b\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\nNew text.\n');
    await migrate();
    expect(section('CONTEXT')).toMatchObject({ weight: 'load-bearing', content: { items: ['New text.'] } });
  });

  it('routes a later vendor file in a dry run as in a real one', async () => {
    fs.writeFileSync('.ai/core.adf', 'ADF: 0.1\n\nCONTEXT:\n  - old one\n');
    fs.writeFileSync('.ai/infra.adf', 'ADF: 0.1\n\nCONSTRAINTS:\n  - NEVER drop the volume\n  - ALWAYS tag images\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Docker Deployment\n\nWe ship containers.\n');
    fs.writeFileSync('GEMINI.md', '# P\n\n## Rules\n\n- NEVER run docker as root during deployment\n');
    const manifest = fs.readFileSync('.ai/manifest.adf', 'utf-8');
    const planned = await migrate('--dry-run');
    expect(planned[1]).toEqual(['+1 CONSTRAINTS (in place of 2, 2 of them not in the new text)']);
    expect(fs.readFileSync('.ai/manifest.adf', 'utf-8')).toBe(manifest);
    expect(await migrate()).toEqual(planned);
  });

  // The dry run merges in memory, so a later vendor file sees what an earlier one would write
  describe('a dry run with several vendor files', () => {
    type Action = { type: string; target: string; detail: string; module?: string };
    async function plan(strategy: string, ...args: string[]): Promise<string[][]> {
      vi.mocked(console.log).mockClear();
      expect(await adfMigrateCommand(options, ['--yes', '--merge-strategy', strategy, ...args])).toBe(0);
      const { sources } = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)!.join(' ')) as { sources: Array<{ actions: Action[] }> };
      return sources.map(s => s.actions.filter(a => a.type === 'MERGE' || a.type === 'REGISTER')
        .map(a => (a.type === 'MERGE' ? `${a.target} ${a.detail}` : `REGISTER ${a.module}`)));
    }

    it('dedupe leaves the rules an earlier file would add out when it picks a module', async () => {
      core('  - old one\n');
      fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - gizmo.adf (Triggers on: gizmo)\n');
      fs.writeFileSync('.ai/gizmo.adf', 'ADF: 0.1\n\nCONTEXT:\n  - g\n');
      const rules = '# P\n\n## Rules\n\n- NEVER push to main\n- NEVER log secrets\n';
      fs.writeFileSync('CLAUDE.md', rules);
      fs.writeFileSync('GEMINI.md', `${rules}- NEVER touch the gizmo\n`);
      const before = fs.readFileSync('.ai/core.adf', 'utf-8');
      const planned = await plan('dedupe', '--dry-run');
      expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
      expect(await plan('dedupe')).toEqual(planned);
    });

    it.each(['dedupe', 'append', 'replace'])('%s names a module that an earlier file would create', async (strategy) => {
      core('  - old one\n');
      for (const f of ['CLAUDE.md', 'GEMINI.md']) fs.writeFileSync(f, '# P\n\n## API Backend\n\n- NEVER expose x\n');
      const planned = await plan(strategy, '--dry-run');
      expect(planned[1]).toContain('REGISTER backend.adf');
      expect(fs.existsSync('.ai/backend.adf')).toBe(false);
      expect(await plan(strategy)).toEqual(planned);
    });
  });

  it('refreshes the module index of an earlier pointer when a failed run is run again', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate('--no-backup');
    fs.writeFileSync('AGENTS.md', '# P\n\n## API Backend\n\n- NEVER expose x\n');
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nRed.\n');
    fs.chmodSync('GEMINI.md', 0o444);
    try {
      await expect(migrate('--no-backup')).rejects.toThrow(/EPERM|EACCES/);
    } finally {
      fs.chmodSync('GEMINI.md', 0o644);
    }
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).not.toContain('| backend.adf |');
    await migrate('--no-backup');
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toContain('| backend.adf |');
  });

  it('refreshes the module index when the failed run had already written all of the text', async () => {
    fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nON_DEMAND:\n  - gizmo.adf (Triggers on: gizmo)\n');
    const dedupe = () => adfMigrateCommand(options, ['--yes', '--no-backup']);
    fs.writeFileSync('CLAUDE.md', '# P\n');
    await dedupe();
    for (const f of ['AGENTS.md', 'GEMINI.md']) fs.writeFileSync(f, '# P\n\n## Notes\n\nRed.\n');
    fs.chmodSync('GEMINI.md', 0o444);
    try {
      await expect(dedupe()).rejects.toThrow(/EPERM|EACCES/);
    } finally {
      fs.chmodSync('GEMINI.md', 0o644);
    }
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).not.toContain('| core.adf |');
    await dedupe();
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toContain('| core.adf |');
  });

  it('keeps the module index of this folder when another --ai-dir has nothing new', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE + '\n## API Backend\n\n- NEVER expose x\n');
    await migrate('--no-backup');
    const pointer = fs.readFileSync('CLAUDE.md', 'utf-8');
    expect(pointer).toContain('| backend.adf |');
    fs.mkdirSync('pkg/.ai', { recursive: true });
    fs.writeFileSync('pkg/.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n');
    fs.writeFileSync('pkg/AGENTS.md', '# P\n\n## Notes\n\nGreen.\n');
    await migrate('--no-backup', '--source', 'pkg/AGENTS.md', '--ai-dir', 'pkg/.ai');
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(pointer);
  });

  it('leaves the module index alone when the manifest cannot be read, or lists nothing new', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate('--no-backup');
    // As a checkout with CRLF line endings has it
    const pointer = fs.readFileSync('CLAUDE.md', 'utf-8').replace(/\r?\n/g, '\r\n');
    fs.writeFileSync('CLAUDE.md', pointer);
    fs.writeFileSync('AGENTS.md', '# P\n\n## Notes\n\nGreen.\n');
    await migrate('--no-backup');
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(pointer);
    fs.rmSync('.ai/manifest.adf');
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nRed.\n');
    await migrate('--no-backup');
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(pointer);
  });

  it('bootstrap leaves every vendor file as it was when one cannot become a pointer, and can be run again', async () => {
    fs.rmSync('.ai', { recursive: true });
    fs.writeFileSync('package.json', '{"name":"x"}');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', '# P\n\n## API Backend\n\n- NEVER expose x\n');
    const bootstrap = () => bootstrapCommand(options, ['--yes', '--skip-install', '--skip-doctor']);
    fs.chmodSync('GEMINI.md', 0o444);
    try {
      await bootstrap().catch(() => undefined);
    } finally {
      fs.chmodSync('GEMINI.md', 0o644);
    }
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
    expect(fs.readFileSync('GEMINI.md', 'utf-8')).toContain('NEVER expose x');
    await bootstrap();
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toContain('| backend.adf |');
    expect(fs.readFileSync('GEMINI.md', 'utf-8')).not.toContain('NEVER expose x');
    expect(fs.readFileSync('.ai/core.adf', 'utf-8').split('Remember the blue key.')).toHaveLength(2);
    expect(fs.readFileSync('.ai/backend.adf', 'utf-8').split('NEVER expose x')).toHaveLength(2);
  });

  it.each([
    ['under sub-headings', '  Security:\n    - NEVER log secrets\n    - NEVER commit .env\n  Git:\n    - NEVER push to main\n', 4],
    ['under another item', '  - Security:\n    - NEVER log secrets\n    - NEVER commit .env\n  Prose\n', 3],
    ['after a fence of the same item that never closes', '  - Security:\n    ```sh\n    make\n    - NEVER log secrets\n  - Run\n    ```\n    make\n    ```\n', 3],
    ['in tabs', '\tSecurity:\n\t\t- NEVER log secrets\n\t\t- NEVER commit .env\n', 3],
    ['after a first item that opens a fence, in a body indented by 4', '    - ```sh\n    - NEVER log secrets\n    - Run\n      ```\n      make\n      ```\n', 3],
    ['but not a list in the code of an item', '  - Config\n    ```yaml\n    - a\n    - b\n    ```\n  - NEVER log secrets\n', 2],
  ])('counts indented items %s', async (_what, rules, count) => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n\nCONSTRAINTS [load-bearing]:\n${rules}`);
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- ALWAYS sign\n');
    expect(await migrate('--dry-run')).toEqual([[`+1 CONSTRAINTS (in place of ${count}, ${count} of them not in the new text)`]]);
  });

  it('takes two paths to one module as one', async () => {
    fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - sub/../backend.adf (Triggers on: gizmo)\n');
    fs.writeFileSync('.ai/backend.adf', 'ADF: 0.1\n\nCONTEXT:\n  - old one\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\nThe gizmo is blue.\n\n## API Backend\n\nThe red door.\n');
    await migrate();
    const text = fs.readFileSync('.ai/backend.adf', 'utf-8');
    expect(text).toContain('The gizmo is blue.');
    expect(text).toContain('The red door.');
    expect(text).not.toContain('old one');
    expect(fs.readdirSync('.ai/.backup').filter(f => f !== '.gitignore')).toHaveLength(1);
  });

  it('warns when the module index of an earlier pointer cannot be refreshed, and goes on', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate('--no-backup');
    fs.writeFileSync('AGENTS.md', '# P\n\n## API Backend\n\n- NEVER expose x\n');
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nRed.\n');
    fs.chmodSync('CLAUDE.md', 0o444);
    try {
      await migrate('--no-backup');
    } finally {
      fs.chmodSync('CLAUDE.md', 0o644);
    }
    expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toMatch(/AGENTS\.md is a pointer now, but .*(EPERM|EACCES)/);
    const vendors = parseAdf(fs.readFileSync('.ai/manifest.adf', 'utf-8')).sections.find(s => s.key === 'VENDORS');
    expect(JSON.stringify(vendors)).toMatch(/AGENTS\.md.*GEMINI\.md/);
  });

  describe('a run that fails partway', () => {
    const GIZMO = 'ADF: 0.1\n\nCONTEXT:\n  - gizmo\n';
    const GEMINI = '# P\n\n## Notes\n\nThe red door.\n\n## Other\n\nThe gizmo is red.\n';
    beforeEach(() => {
      core('  - old one\n');
      fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - gizmo.adf (Triggers on: gizmo)\n');
      fs.writeFileSync('.ai/gizmo.adf', GIZMO);
      fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\nRemember the blue key.\n');
      fs.writeFileSync('GEMINI.md', GEMINI);
    });

    it.each(['.ai/gizmo.adf', 'GEMINI.md'])('leaves every vendor file as it was when %s cannot be written, and can be run again', async (file) => {
      const claude = fs.readFileSync('CLAUDE.md', 'utf-8');
      fs.chmodSync(file, 0o444);
      try {
        await expect(migrate('--no-backup')).rejects.toThrow(/EPERM|EACCES/);
      } finally {
        fs.chmodSync(file, 0o644);
      }
      expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(claude);
      expect(fs.readFileSync('GEMINI.md', 'utf-8')).toBe(GEMINI);
      expect(fs.readFileSync('.ai/manifest.adf', 'utf-8')).not.toContain('VENDORS');
      await migrate('--no-backup');
      const all = fs.readFileSync('.ai/core.adf', 'utf-8') + fs.readFileSync('.ai/gizmo.adf', 'utf-8');
      for (const text of ['Remember the blue key.', 'The red door.', 'The gizmo is red.']) expect(all.split(text)).toHaveLength(2);
      expect(all).not.toContain('old one');
    });

    it.each(['../shared-gizmo.adf', '.x/gizmo.adf', 'gizmo.md'])('checks the module %s that the manifest names', async (module) => {
      fs.writeFileSync('.ai/manifest.adf', `ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - ${module} (Triggers on: gizmo)\n`);
      fs.mkdirSync('.ai/.x');
      fs.writeFileSync(path.join('.ai', module), 'ADF: 9.9\n');
      const before = fs.readFileSync('.ai/core.adf', 'utf-8');
      for (const flag of ['--dry-run', '--no-backup']) await expect(migrate(flag)).rejects.toThrow(/gizmo.*Nothing was changed/s);
      expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
    });
  });

  it('counts code as removed when it cannot tell whether the new text has it', async () => {
    core('  - ```sh\n  make a\n  ```\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\n```sh\nmake a\n```\n');
    expect(await migrate('--dry-run')).toEqual([['+1 CONTEXT (in place of 1, 1 of them not in the new text)']]);
  });

  const onOneCaseDisk = fs.existsSync(path.join(os.tmpdir().toUpperCase())) && fs.existsSync(os.tmpdir().toLowerCase());
  it.runIf(onOneCaseDisk)('takes two spellings of one module as one', async () => {
    fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n\nON_DEMAND:\n  - Backend.adf (Triggers on: gizmo)\n');
    fs.writeFileSync('.ai/Backend.adf', 'ADF: 0.1\n\nCONTEXT:\n  - old one\n');
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Notes\n\nThe gizmo is blue.\n\n## API Backend\n\nThe red door.\n');
    await migrate('--no-backup');
    const text = fs.readFileSync('.ai/Backend.adf', 'utf-8');
    expect(text).toContain('The gizmo is blue.');
    expect(text).toContain('The red door.');
    expect(text).not.toContain('old one');
  });

  it('keeps a rule in each module and section that the vendor file has it for', async () => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n${OLD_RULES}`);
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Backend\n\n- NEVER delete the vault\n\n## Rules\n\n- NEVER delete the vault\n- NEVER push to main\n- NEVER push to main\n');
    await migrate();
    expect(section('CONSTRAINTS')!.content).toEqual({ type: 'list', items: ['NEVER delete the vault', 'NEVER push to main'] });
    expect(fs.readFileSync('.ai/backend.adf', 'utf-8')).toContain('NEVER delete the vault');
  });

  it('writes nothing at all when one of the modules cannot be read', async () => {
    core('  - old one\n');
    fs.writeFileSync('.ai/backend.adf', 'ADF: 9.9\n\nCONTEXT:\n  - x\n');
    const before = fs.readFileSync('.ai/core.adf', 'utf-8');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nMore.\n\n## API Backend\n\nThe red door.\n');
    for (const flag of ['--dry-run', '--no-backup']) {
      await expect(adfMigrateCommand(options, ['--yes', '--merge-strategy', 'replace', flag])).rejects.toThrow(/backend\.adf.*[Nn]othing was (written|changed)/s);
    }
    expect(fs.readFileSync('.ai/core.adf', 'utf-8')).toBe(before);
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
    expect(fs.readdirSync('.').sort()).toEqual(['.ai', 'CLAUDE.md', 'GEMINI.md']);
  });

  const backups = () => (fs.existsSync('.ai/.backup') ? fs.readdirSync('.ai/.backup').filter(f => f !== '.gitignore') : []);
  it('backs a module up once before it replaces anything in it', async () => {
    core('  - old one\n');
    const before = fs.readFileSync('.ai/core.adf', 'utf-8');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', '# P\n\n## Rules\n\n- NEVER push to main\n');
    await migrate('--dry-run');
    expect(backups()).toEqual([]);
    vi.mocked(console.log).mockClear();
    await adfMigrateCommand(options, ['--yes', '--merge-strategy', 'replace']);
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(`.ai/.backup/${backups()[0]}`, 'utf-8')).toBe(before);
    expect(fs.readFileSync('.ai/.backup/.gitignore', 'utf-8')).toBe('*\n');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(`.ai/.backup/${backups()[0]}`);
  });

  it('makes no module backup with --no-backup, or when it replaces nothing', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate('--no-backup');
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n${OLD_RULES}`);
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate();
    expect(backups()).toEqual([]);
  });

  it('dedupe writes no empty section or module when all of its text is there already', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- NEVER push\n\n## API Backend\n\n- NEVER push\n');
    expect(await adfMigrateCommand(options, ['--yes'])).toBe(0);
    expect(section('CONSTRAINTS')!.content).toMatchObject({ items: expect.arrayContaining(['NEVER push']) });
    expect(fs.existsSync('.ai/backend.adf')).toBe(false);
    expect(fs.readFileSync('.ai/manifest.adf', 'utf-8')).not.toContain('backend.adf');
  });

  it('leaves a section alone that the vendor file has nothing for', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await migrate();
    expect(section('CONSTRAINTS')).toMatchObject({ weight: 'load-bearing', content: { type: 'list', items: ['NEVER delete the vault'] } });
  });

  it('keeps the weight of the section it replaces, and says which items the new text has too', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', '# P\n\n## Rules\n\n- NEVER delete the vault\n- NEVER push to main\n');
    expect(await migrate()).toEqual([['+2 CONSTRAINTS (in place of 1)']]);
    expect(section('CONSTRAINTS')).toMatchObject({ weight: 'load-bearing', content: { items: ['NEVER delete the vault', 'NEVER push to main'] } });
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['old one'] });
  });

  it('replaces a section once a run: a later vendor file adds to what an earlier one wrote', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', '# P\n\n## Notes\n\nRemember the blue key.\n\n### More\nThe red door.\n\n## Rules\n\n- NEVER push to main\n');
    const details = [
      ['+1 CONTEXT (in place of 1, 1 of them not in the new text)'],
      ['+2 CONTEXT, +1 CONSTRAINTS (in place of 1, 1 of them not in the new text)'],
    ];
    expect(await migrate('--dry-run')).toEqual(details);
    expect(await migrate()).toEqual(details);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.', 'More', 'The red door.'] });
    expect(section('CONSTRAINTS')!.content).toEqual({ type: 'list', items: ['NEVER push to main'] });
  });

  it('adds the same text from two vendor files once', async () => {
    core('  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    fs.writeFileSync('GEMINI.md', SOURCE);
    expect(await migrate()).toEqual([['+1 CONTEXT (in place of 1, 1 of them not in the new text)'], []]);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
  });

  it('adds a section the module does not have', async () => {
    fs.writeFileSync('.ai/core.adf', `ADF: 0.1\n${OLD_RULES}`);
    fs.writeFileSync('CLAUDE.md', SOURCE);
    expect(await migrate()).toEqual([['+1 CONTEXT']]);
    expect(section('CONTEXT')!.content).toEqual({ type: 'list', items: ['Remember the blue key.'] });
  });

  it('leaves the vendor file as it is when the module cannot be read', async () => {
    fs.writeFileSync('.ai/core.adf', 'ADF: 9.9\n\nCONTEXT:\n  - old one\n');
    fs.writeFileSync('CLAUDE.md', SOURCE);
    await expect(adfMigrateCommand(options, ['--yes', '--no-backup', '--merge-strategy', 'replace'])).rejects.toThrow();
    expect(fs.readFileSync('CLAUDE.md', 'utf-8')).toBe(SOURCE);
  });
});
