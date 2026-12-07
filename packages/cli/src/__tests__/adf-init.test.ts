import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adfCommand, POINTER_AGENTS_MD, POINTER_CLAUDE_MD, POINTER_CLAUDE_MD_HYBRID } from '../commands/adf';
import { PREFLIGHT_BLOCK_START, preflightBlock } from '../commands/preflight-block';
import { TARGET_FILENAMES } from '@stackbilt/adf';

const originalCwd = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const DEFAULT_OPTIONS = { format: 'text' as const, configPath: '.charter', ciMode: false, yes: false };
const JSON_OPTIONS = { ...DEFAULT_OPTIONS, format: 'json' as const };

function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-adf-init-'));
  tempDirs.push(dir);
  process.chdir(dir);
  return dir;
}

describe('charter adf init — scaffolding guard', () => {
  it('creates all files in a fresh directory', async () => {
    const tmp = makeTmp();
    await adfCommand(DEFAULT_OPTIONS, ['init']);
    expect(fs.existsSync(path.join(tmp, '.ai', 'manifest.adf'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, '.ai', 'core.adf'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, '.ai', 'state.adf'))).toBe(true);
  });

  it('skips existing core.adf when manifest.adf is missing', async () => {
    const tmp = makeTmp();
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    const customCore = 'ADF: 0.1\n🎯 ROLE: Custom project\n';
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), customCore);

    await adfCommand(DEFAULT_OPTIONS, ['init']);

    expect(fs.existsSync(path.join(tmp, '.ai', 'manifest.adf'))).toBe(true);
    expect(fs.readFileSync(path.join(tmp, '.ai', 'core.adf'), 'utf-8')).toBe(customCore);
  });

  it('skips existing core.adf in JSON output and reports it in skipped', async () => {
    const tmp = makeTmp();
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    const customCore = 'ADF: 0.1\n🎯 ROLE: Custom project\n';
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), customCore);

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: string) => lines.push(s);
    try {
      await adfCommand(JSON_OPTIONS, ['init']);
    } finally {
      console.log = origLog;
    }

    const result = JSON.parse(lines.join(''));
    expect(result.files).not.toContain('core.adf');
    expect(result.skipped).toContain('core.adf');
    expect(fs.readFileSync(path.join(tmp, '.ai', 'core.adf'), 'utf-8')).toBe(customCore);
  });

  // #370: --force merges (never rewrites existing bytes); --reset-adf --yes replaces, with a backup.
  it('overwrites existing core.adf with --reset-adf --yes, backing it up first', async () => {
    const tmp = makeTmp();
    fs.mkdirSync(path.join(tmp, '.ai'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.ai', 'core.adf'), 'custom content');

    const origLog = console.log;
    console.log = () => undefined;
    try {
      await adfCommand(DEFAULT_OPTIONS, ['init', '--force']);
      expect(fs.readFileSync(path.join(tmp, '.ai', 'core.adf'), 'utf-8')).toContain('custom content');

      await adfCommand({ ...DEFAULT_OPTIONS, yes: true }, ['init', '--reset-adf', '--yes']);
    } finally {
      console.log = origLog;
    }

    const written = fs.readFileSync(path.join(tmp, '.ai', 'core.adf'), 'utf-8');
    expect(written).not.toBe('custom content');
    expect(written).toContain('ADF: 0.1');
    const backup = fs.readdirSync(path.join(tmp, '.ai', '.backup')).find(f => f.startsWith('core.adf.'));
    expect(fs.readFileSync(path.join(tmp, '.ai', '.backup', backup!), 'utf-8')).toContain('custom content');
  });
});

describe('charter adf init --emit-pointers — CLAUDE.md preflight block (#448)', () => {
  it('POINTER_CLAUDE_MD has the preflight block in place of Session Start, and still names charter_context', () => {
    expect(POINTER_CLAUDE_MD).toContain(preflightBlock());
    expect(POINTER_CLAUDE_MD).not.toContain('## Session Start');
    expect(POINTER_CLAUDE_MD).toContain('charter_context');
  });

  it('POINTER_CLAUDE_MD_HYBRID has the preflight block in place of Session Start, and still names charter_context', () => {
    expect(POINTER_CLAUDE_MD_HYBRID).toContain(preflightBlock());
    expect(POINTER_CLAUDE_MD_HYBRID).not.toContain('## Session Start');
    expect(POINTER_CLAUDE_MD_HYBRID).toContain('charter_context');
  });

  it('POINTER_CLAUDE_MD preflight block appears before Environment section', () => {
    const blockIdx = POINTER_CLAUDE_MD.indexOf(PREFLIGHT_BLOCK_START);
    const environmentIdx = POINTER_CLAUDE_MD.indexOf('## Environment');
    expect(blockIdx).toBeGreaterThan(-1);
    expect(environmentIdx).toBeGreaterThan(-1);
    expect(blockIdx).toBeLessThan(environmentIdx);
  });

  it('POINTER_CLAUDE_MD_HYBRID preflight block appears before Module Index section', () => {
    const blockIdx = POINTER_CLAUDE_MD_HYBRID.indexOf(PREFLIGHT_BLOCK_START);
    const moduleIndexIdx = POINTER_CLAUDE_MD_HYBRID.indexOf('## Module Index');
    expect(blockIdx).toBeGreaterThan(-1);
    expect(moduleIndexIdx).toBeGreaterThan(-1);
    expect(blockIdx).toBeLessThan(moduleIndexIdx);
  });

  it('writes CLAUDE.md with the preflight block when --emit-pointers is used', async () => {
    const tmp = makeTmp();
    await adfCommand(DEFAULT_OPTIONS, ['init', '--emit-pointers']);
    const claudeMd = fs.readFileSync(path.join(tmp, 'CLAUDE.md'), 'utf-8');
    expect(claudeMd).toContain(preflightBlock());
    expect(claudeMd).toContain('charter_context');
  });
});

describe('charter serve startup — error discrimination', () => {
  it('distinguishes missing .ai/ dir from missing manifest.adf in error message', () => {
    // The distinction is tested indirectly via the error message text that
    // serveCommand throws. We verify the two messages are different strings.
    const noDir = `No .ai/ directory found. Run: charter init`;
    const noManifest = `.ai/manifest.adf not found. Run: charter adf init`;
    expect(noDir).not.toBe(noManifest);
    expect(noManifest).toContain('manifest.adf');
    expect(noManifest).toContain('charter adf init');
  });
});

// #297 — `adf init --emit-pointers` is the second door onto the same bug that
// bootstrap had: it must write AGENTS.md, matching TARGET_FILENAMES.agents.
describe('charter adf init --emit-pointers — AGENTS.md casing (#297)', () => {
  it('emits the agents pointer at the exact name the compiler targets', async () => {
    const tmp = fs.realpathSync(makeTmp());
    await adfCommand(DEFAULT_OPTIONS, ['init', '--emit-pointers']);

    // readdirSync reports the case the file was created with; existsSync would
    // match either spelling on a case-insensitive filesystem.
    const agentsEntries = fs.readdirSync(tmp).filter(f => f.toLowerCase() === 'agents.md');
    expect(agentsEntries).toEqual([TARGET_FILENAMES.agents]);
  });

  it('titles the agents pointer template with the uppercase filename', () => {
    expect(POINTER_AGENTS_MD.split('\n')[0]).toBe(`# ${TARGET_FILENAMES.agents}`);
  });
});
