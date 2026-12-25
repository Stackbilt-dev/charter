import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adfContextCommand } from '../commands/adf-context';
import { clearPathTokenRootCache, resolvePathTokenRoot } from '../commands/adf-path-tokens';

const { spawned, gitArgs, gitCalls } = vi.hoisted(() => ({ spawned: [] as string[], gitArgs: [] as string[], gitCalls: [] as string[][] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFileSync: ((file: string, ...rest: unknown[]) => {
      spawned.push(file);
      if (file === 'git' && Array.isArray(rest[0])) {
        const args = rest[0].map(String);
        gitCalls.push(args);
        // The first argument that is not a `-c name=value` pair (git-safe.ts puts those first).
        let i = 0;
        while (args[i] === '-c') i += 2;
        gitArgs.push(args[i]);
      }
      return (actual.execFileSync as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof actual.execFileSync,
  };
});


let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-path-root-'));
  fs.mkdirSync(path.join(tmpDir, '.ai'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, '.ai', 'manifest.adf'), 'ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n');
  spawned.length = 0;
  gitArgs.length = 0;
  gitCalls.length = 0;
  clearPathTokenRootCache();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('resolvePathTokenRoot memoization', () => {
  it('spawns git once per .ai location, however many files or calls', () => {
    const aiDir = path.join(tmpDir, '.ai');
    const first = resolvePathTokenRoot(aiDir);
    expect(resolvePathTokenRoot(aiDir)).toBe(first);
    expect(spawned.filter(f => f === 'git')).toHaveLength(1);
  });

  it('one adf context invocation with many --files looks the root up at most once', () => {
    const options = { configPath: path.join(tmpDir, '.charter'), format: 'json' as const, ciMode: false, yes: true };
    const files = ['a/one.ts', 'b/two.ts', 'c/three.ts', path.join(tmpDir, 'd', 'four.ts')].join(',');
    expect(adfContextCommand(options, ['--files', files, '--ai-dir', path.join(tmpDir, '.ai')])).toBe(0);
    expect(adfContextCommand(options, ['--files', files, '--ai-dir', path.join(tmpDir, '.ai')])).toBe(0);
    expect(gitArgs.filter(a => a === 'rev-parse')).toHaveLength(1);
    // The preflight's contract (ls-files) and freshness (status) reads are one
    // git process each per invocation, however many files are given (#447).
    // The history read is one `git log` per file per invocation (#437), and nothing more outside git.
    const log = '--literal-pathspecs';
    expect(gitArgs.filter(a => a === log)).toHaveLength(8);
    expect(gitArgs.filter(a => a !== 'rev-parse' && a !== log).sort()).toEqual(['ls-files', 'ls-files', 'status', 'status']);
    // Every one of them with the pins that keep the repository's git config from starting a program.
    expect(gitCalls).toHaveLength(13);
    for (const args of gitCalls) {
      for (const pin of ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'safe.bareRepository=explicit']) expect(args[args.indexOf(pin) - 1], args.join(' ')).toBe('-c');
    }
  });
});
