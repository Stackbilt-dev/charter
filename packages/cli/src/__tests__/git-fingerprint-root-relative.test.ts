/** toRootRelative: extra ignore paths, as given on the command line, made root-relative. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toRootRelative } from '../commands/git-fingerprint';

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
