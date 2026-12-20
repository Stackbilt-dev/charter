/**
 * Ignore paths for the git fingerprint: toRootRelative, and storedIgnorePaths for the ones read
 * back from `.ai/context.snapshot.json`, which a cloned repo can have committed.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { storedIgnorePaths, toRootRelative, type StoredGitFingerprint } from '../commands/git-fingerprint';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-root-relative-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('toRootRelative', () => {
  it.each([
    ['a/b', 'a/b'],
    ['a/b/', 'a/b/'],
    ['a/b///', 'a/b/'],
    ['a/b\\', 'a/b/'],
    ['a/b/\\/', 'a/b/'],
  ])('%j becomes %j: trailing separators collapse to one slash', (given, expected) => {
    expect(toRootRelative(root, [given])).toEqual([expected]);
  });

  it('makes an absolute path relative and keeps its directory slash', () => {
    const dir = path.join(root, 'cfg');
    fs.mkdirSync(dir);
    expect(toRootRelative(root, [dir + path.sep, path.join(root, 'file.txt')])).toEqual(['cfg/', 'file.txt']);
  });

  it('drops the root itself, separators alone and paths outside the root', () => {
    expect(toRootRelative(root, [root + path.sep, '/', '', '..', '../x/'])).toEqual([]);
  });

  it('stays fast on a long run of slashes that does not end the path', () => {
    // The old /[\\/]+$/ was quadratic here: about 6 s for 100,000 slashes (CodeQL alert 25).
    const long = `a${'/'.repeat(200_000)}b`;
    const start = performance.now();
    expect(toRootRelative(root, [`${long}/`])).toEqual([`${long}/`]);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('storedIgnorePaths', () => {
  const stored = (ignored: unknown) => ({ ignored }) as StoredGitFingerprint;

  it('keeps the root-relative paths Charter stores', () => {
    const written = ['.ai/context.adf', '.ai/context.snapshot.json', '.charter/repo-intel/', '.charter/telemetry/', 'out.md'];
    expect(storedIgnorePaths(stored(written))).toEqual(written);
  });

  it('drops absolute and network paths in either platform\'s form', () => {
    expect(storedIgnorePaths(stored([
      '\\\\host.invalid\\s\\x', '//host.invalid/s/x', '\\\\?\\UNC\\host.invalid\\s', 'C:\\x', 'C:/x', '/etc/x', '\\x', 'keep/',
    ]))).toEqual(['keep/']);
  });

  it('takes at most 50, after dropping the rest', () => {
    const many = Array.from({ length: 50_000 }, (_, i) => (i % 2 ? `C:/q${i}` : `q${i}`));
    expect(storedIgnorePaths(stored(many))).toHaveLength(50);
  });

  it.each([[undefined], [null], ['x'], [{ 0: 'x' }], [[1, null, {}]]])('%j gives no paths', ignored => {
    expect(storedIgnorePaths(stored(ignored))).toEqual([]);
    expect(storedIgnorePaths(null)).toEqual([]);
  });
});
