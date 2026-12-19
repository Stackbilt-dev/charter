import fsModule from 'node:fs';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findInTree, guardRoot, guardRoots, installNetworkLinkGuard, localLinkTarget, NetworkLinkCheck, refreshBeforeEachCall, refreshNetworkLinkGuard, type LinkOps } from '../network-link-guard';
import { isPackageInstalled } from '../commands/doctor';
import { run } from '../index';

describe('localLinkTarget', () => {
  it.each([
    ['\\\\host\\share\\x', null],
    ['//host/share/x', null],
    ['\\/host/share', null],
    ['\\\\?\\UNC\\host\\share\\x', null],
    ['\\\\.\\UNC\\host\\share', null],
    ['\\??\\UNC\\host\\share\\x', null],
    ['\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share', null],
    ['\\Device\\Mup\\host\\share', null],
    ['\\\\?\\Volume{0b1c2d3e-0000-0000-0000-000000000000}\\x', null],
    ['\\x', null],
    ['/x', null],
    ['C:x', null],
    ['\\\\?\\C:\\x', 'C:\\x'],
    ['\\??\\C:\\x', 'C:\\x'],
    ['\\\\.\\c:/x', 'c:\\x'],
    ['C:\\x', 'C:\\x'],
    ['d:/x/y', 'd:\\x\\y'],
    ['../x', '..\\x'],
    ['x', 'x'],
  ])('on Windows, %s → %s', (target, expected) => {
    expect(localLinkTarget(target, true)).toBe(expected);
  });

  it.each([
    ['//host/share', null],
    ['\\\\host\\share', null],
    ['/x', '/x'],
    ['../x', '../x'],
  ])('elsewhere, %s → %s', (target, expected) => {
    expect(localLinkTarget(target, false)).toBe(expected);
  });
});

/** A fake filesystem: entries that exist, links and what they hold, and entries whose lstat fails. */
function fakeOps(entries: string[], links: Record<string, string>, failing: Record<string, string> = {}): LinkOps & { calls: string[] } {
  const calls: string[] = [];
  const linkAt = new Map(Object.entries(links).map(([l, t]) => [path.resolve(l), t]));
  const all = new Set([...entries.map((p) => path.resolve(p)), ...linkAt.keys()]);
  return {
    calls,
    lstat(p) {
      calls.push(p);
      const abs = path.resolve(p);
      const code = failing[abs];
      if (code !== undefined) throw Object.assign(new Error(code), { code });
      return all.has(abs) ? { isSymbolicLink: () => linkAt.has(abs) } : undefined;
    },
    readlink(p) {
      const target = linkAt.get(path.resolve(p));
      if (target === undefined) throw new Error('not a link');
      return target;
    },
  };
}

describe('NetworkLinkCheck', () => {
  const root = path.resolve('/repo');
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const make = (entries: string[], links: Record<string, string>, more: { ttlMs?: number; now?: () => number; win32?: boolean; failing?: Record<string, string>; roots?: string[]; maxEntries?: number } = {}) => {
    const ops = fakeOps(entries, links, more.failing);
    return { ops, check: new NetworkLinkCheck(more.roots ?? root, ops, { win32: more.win32 ?? false, ttlMs: more.ttlMs, now: more.now, maxEntries: more.maxEntries }) };
  };

  it('finds a file that is a link to a share, and a directory on the way to one', () => {
    const { check } = make([at('src'), at('src', 'a.ts'), at('lib')], {
      [at('src', 'net.ts')]: '\\\\host\\s\\net.ts',
      [at('lib', 'shared')]: '//host/s',
    });
    expect(check.find(at('src', 'net.ts'))).toEqual({ link: at('src', 'net.ts'), target: '\\\\host\\s\\net.ts', reason: 'network' });
    expect(check.find(at('lib', 'shared', 'deep', 'x.ts'))).toEqual({ link: at('lib', 'shared'), target: '//host/s', reason: 'network' });
    expect(check.find(at('src', 'a.ts'))).toBeNull();
  });

  it('follows a chain of local links to the share at its end', () => {
    const { check } = make([at('a')], { [at('a', 'b')]: '../c', [at('c')]: 'd', [at('d')]: '\\\\host\\s' });
    expect(check.find(at('a', 'b', 'x'))).toMatchObject({ link: at('d'), target: '\\\\host\\s' });
  });

  it('resolves a link inside a linked folder from where it really is, and never reads through an unchecked link', () => {
    // x → sub/deep, so x/y is sub/deep/y, whose ../../evil is the root's evil, not a path outside it.
    const { check, ops } = make([at('sub'), at('sub', 'deep')], {
      [at('x')]: 'sub/deep',
      [at('sub', 'deep', 'y')]: '../../evil',
      [at('evil')]: '//host/s',
    });
    expect(check.find(at('x', 'y', 'z'))).toMatchObject({ link: at('evil'), target: '//host/s' });
    expect(ops.calls.filter((p) => p.startsWith(at('x') + path.sep))).toEqual([]);
  });

  it('checks a link that leads outside the repository from its drive root, trusting nothing there', () => {
    const outside = path.resolve('/outside');
    const { check, ops } = make([outside, path.join(outside, 'dir')], {
      [at('ext')]: path.join(outside, 'dir'),
      [path.join(outside, 'dir', 'nas')]: '//host/s',
    });
    expect(check.find(at('ext', 'nas', 'x'))).toMatchObject({ link: path.join(outside, 'dir', 'nas') });
    expect(ops.calls).toContain(outside);
  });

  it('checks a path outside the repository too, from its drive root, reading only what is not above a root', () => {
    const outside = path.resolve('/outside');
    const { check, ops } = make([outside, path.join(outside, 'dir')], { [path.join(outside, 'dir', 'nas')]: '//host/s' });
    expect(check.find(path.join(outside, 'dir', 'nas', 'x'))).toMatchObject({ link: path.join(outside, 'dir', 'nas') });
    expect(ops.calls).toEqual([outside, path.join(outside, 'dir'), path.join(outside, 'dir', 'nas')]);
  });

  // The repository by another name: a short name, a stream suffix, or `..` out of a submodule.
  it('checks a path that reaches the repository by another spelling, from its drive root', () => {
    const w = path.dirname(root);
    const alias = path.join(w, 'REPO~1');
    const { check, ops } = make([alias], { [path.join(alias, 'netlink')]: '//host/s' });
    expect(check.find(path.join(alias, 'netlink', 'big.ts'))).toMatchObject({ link: path.join(alias, 'netlink'), target: '//host/s' });
    // The folders above the root are trusted, not read; the alias itself is read.
    expect(ops.calls).toEqual([alias, path.join(alias, 'netlink')]);
  });

  it('checks `..` out of a submodule, trusting only the folders that lead to it', () => {
    const sub = at('sub');
    const { check, ops } = make([sub], { [at('netlink')]: '//host/s' }, { roots: [sub] });
    expect(check.find(path.join(sub, '..', 'netlink', 'big.ts'))).toMatchObject({ link: at('netlink') });
    expect(check.find(path.join(sub, '..'))).toBeNull();
    expect(ops.calls).toEqual([at('netlink')]);
  });

  // A target as stored, `..` and all: path.join would remove the `..` as text.
  const stored = (...parts: string[]): string => parts.join(path.sep);

  it('checks the link before a `..` in a target, which Windows follows first, absolute or relative', () => {
    const links = {
      [at('net')]: '//host/s',
      [at('abs')]: stored(root, 'net', '..', 'x'),
      [at('rel')]: stored('net', '..', 'x'),
      [at('deeper')]: stored('sub', 'net', '..', '..', 'x'),
      [at('sub', 'net')]: '//host/s',
    };
    const { check } = make([at('x'), at('sub')], links);
    expect(check.find(at('abs'))).toMatchObject({ link: at('net'), reason: 'network' });
    expect(check.find(at('rel', 'f.ts'))).toMatchObject({ link: at('net'), reason: 'network' });
    expect(check.find(at('deeper'))).toMatchObject({ link: at('sub', 'net'), reason: 'network' });
  });

  it('does not follow a target whose `..` comes after a link to a local folder: it can lead two places', () => {
    const outside = path.resolve('/outside');
    const { check } = make([at('x'), outside, path.join(outside, 'deep'), path.join(outside, 'x')], {
      [at('hop')]: path.join(outside, 'deep'),
      [at('j')]: stored('hop', '..', 'x'),
    });
    expect(check.find(at('j', 'f.ts'))).toMatchObject({ link: at('j'), reason: 'unchecked', target: expect.stringMatching(/`\.\.` after a link/) });
  });

  it('follows `..` in a target as usual where both readings agree: after plain folders, or leading', () => {
    const { check } = make([at('sub'), at('x'), at('d')], {
      [at('j')]: stored('sub', '.', '..', 'x'),
      [at('d', 'up')]: stored('..', 'x'),
      [at('gone')]: stored('missing', '..', 'nothing'),
    });
    expect(check.inspect(at('j'))).toEqual({ hit: null, last: 'link', real: at('x') });
    expect(check.inspect(at('d', 'up'))).toEqual({ hit: null, last: 'link', real: at('x') });
    expect(check.inspect(at('gone'))).toMatchObject({ hit: null, real: null });
  });

  it.each([
    '\\\\?\\C:\\repo\\net\\..\\x',
    '\\??\\C:\\repo\\.\\x',
    '//./C:/repo/net/../x',
  ])('on Windows, does not follow a device path with `.` or `..` in it: %s', (target) => {
    const { check } = make([], { [at('dev')]: target }, { win32: true });
    expect(check.find(at('dev'))).toMatchObject({ link: at('dev'), reason: 'unchecked', target: 'a device path with `.` or `..` in it' });
  });

  it('does not follow a target whose `..` climbs above the drive root', () => {
    const drive = path.parse(root).root;
    const { check } = make([at('a'), at('x')], {
      [at('a', 'up')]: stored('..', '..', '..', 'UNC', 'host', 's'),
      [at('a', 'abs')]: stored(drive + '..', 'x'),
      [at('a', 'fine')]: stored('..', 'x'),
      [at('a', 'top')]: stored('..', '..', 'nothing-here'),
    });
    expect(check.find(at('a', 'up'))).toMatchObject({ link: at('a', 'up'), reason: 'unchecked', target: '`..` above the drive root' });
    expect(check.find(at('a', 'abs'))).toMatchObject({ reason: 'unchecked', target: '`..` above the drive root' });
    expect(check.inspect(at('a', 'fine'))).toEqual({ hit: null, last: 'link', real: at('x') });
    expect(check.find(at('a', 'top'))).toBeNull();
  });

  it('does not follow a `..` above the drive root reached through a link to the root', () => {
    const drive = path.parse(root).root;
    const { check } = make([at('sub')], {
      [at('sub', 'lnk')]: drive,
      [at('sub', 'one')]: stored('lnk', '..', 'UNC', 'host.invalid', 'share'),
    });
    expect(check.find(at('sub', 'one', 'f'))).toMatchObject({ link: at('sub', 'one'), reason: 'unchecked', target: '`..` above the drive root' });
    expect(check.find(at('sub', 'lnk'))).toBeNull();
  });

  it('refuses a path that would need more entries read than a budget, once per cache window', () => {
    const names = Array.from({ length: 5000 }, (_, i) => `v${i}`);
    const { check, ops } = make([...names.map((n) => at(n)), at('x')], {
      [at('long')]: stored(...names.flatMap((n) => [n, '..']), 'x'),
    });
    expect(check.find(at('long'))).toMatchObject({ reason: 'unchecked', target: 'more than 4096 entries to read for one path' });
    const reads = ops.calls.length;
    expect(reads).toBeLessThan(4_200);
    // Asked again, it answers from the refusal it remembers, without reading again; so for a path under it.
    expect(check.find(at('long'))).toMatchObject({ target: 'more than 4096 entries to read for one path' });
    expect(check.find(at('long', 'x', 'y'))).toMatchObject({ target: 'more than 4096 entries to read for one path' });
    expect(ops.calls.length).toBe(reads);
  });

  /**
   * A crafted tree: n<bits> → n<bits>0/../n<bits>1, so each link's two readings follow both of its
   * children; the leaves lead to a folder. Without a budget, depth d means 2^(d+1) links followed.
   */
  const tree = (depth: number): LinkOps & { calls: number } => {
    const ops = {
      calls: 0,
      lstat(p: string) {
        ops.calls++;
        const name = path.basename(p);
        if (path.dirname(p) !== root) return undefined;
        if (name === 'leaf') return { isSymbolicLink: () => false };
        return /^n[01]*$/.test(name) && name.length <= depth + 1 ? { isSymbolicLink: () => true } : undefined;
      },
      readlink(p: string) {
        const name = path.basename(p);
        return name.length <= depth ? stored(`${name}0`, '..', `${name}1`) : 'leaf';
      },
    };
    return ops;
  };

  it('refuses a path that would make it follow more links than Windows would, instead of hanging', () => {
    const big = tree(20);
    const check = new NetworkLinkCheck(root, big, { win32: false });
    const started = Date.now();
    const hit = check.find(at('n'));
    expect(hit).toMatchObject({ reason: 'unchecked', target: 'more than 256 links for one path' });
    expect(big.calls).toBeLessThan(2_000);
    expect(Date.now() - started).toBeLessThan(2_000);
    // The refusal belongs to that walk, so it is not cached: the links that led to where it ran out (the
    // parent of that link, for one) are read again when met directly.
    const parent = at(path.basename((hit as { link: string }).link).slice(0, -1));
    const before = big.calls;
    check.find(parent);
    expect(big.calls).toBeGreaterThan(before);
    // A tree that needs fewer links is followed to its end.
    expect(new NetworkLinkCheck(root, tree(5), { win32: false }).inspect(at('n'))).toEqual({ hit: null, last: 'link', real: at('leaf') });
  });

  it('keeps a link\'s answer only as long as the oldest answer it was built on', () => {
    let now = 0;
    let hopIsLink = false;
    const check = new NetworkLinkCheck(root, {
      lstat: (p) => {
        if (p === at('hop')) return { isSymbolicLink: () => hopIsLink };
        if (p === at('up') || p === at('up2')) return { isSymbolicLink: () => true };
        return p.startsWith(at('hop')) ? { isSymbolicLink: () => false } : undefined;
      },
      readlink: (p) => (p === at('hop') ? '//host/s' : p === at('up') ? 'hop' : 'up'),
    }, { win32: false, ttlMs: 5000, now: () => now });
    expect(check.find(at('hop'))).toBeNull(); // hop read at 0 s
    now = 4900;
    expect(check.find(at('up'))).toBeNull(); // up, from hop's answer of 0 s
    hopIsLink = true;
    now = 9800;
    // hop's answer is 9.8 s old: up's, built on it, must not still stand.
    expect(check.find(at('up2', 'f'))).toMatchObject({ link: at('hop'), reason: 'network' });
  });

  it('follows a device path without `.` or `..` as before', () => {
    const { check } = make([], { [at('dev')]: '\\\\.\\C:\\charter-no-such-folder\\x' }, { win32: true });
    expect(check.find(at('dev'))?.target).not.toBe('a device path with `.` or `..` in it');
  });

  it('starts from the parent it already knows, so a deep tree is not walked again for each entry', () => {
    const parts = Array.from({ length: 300 }, (_, i) => `d${i}`);
    const dirs = parts.map((_, i) => at(...parts.slice(0, i + 1)));
    // The clock is read once per component visited: a count of the steps taken.
    let steps = 0;
    const { check, ops } = make(dirs, {}, { now: () => steps++ * 0 });
    for (const dir of dirs) check.find(dir);
    // One read and a step or two per folder, not one step per folder per level (45,000 here).
    expect(ops.calls).toHaveLength(dirs.length);
    expect(steps).toBeLessThan(dirs.length * 3);
  });

  it('forgets every answer on clear', () => {
    const { check, ops } = make([at('src')], {});
    check.find(at('src'));
    check.clear();
    check.find(at('src'));
    expect(ops.calls).toEqual([at('src'), at('src')]);
  });

  it('trusts the root and its parents', () => {
    const { check, ops } = make([at('src')], {});
    expect(check.find(root)).toBeNull();
    expect(check.find(path.dirname(root))).toBeNull();
    expect(check.find(at('src'))).toBeNull();
    expect(ops.calls).toEqual([at('src')]);
  });

  it('checks paths under every root: the folder Charter started in and its real path', () => {
    const real = path.resolve('/real/repo');
    const { check } = make([path.join(real, 'src'), at('src')], { [path.join(real, 'src', 'net.ts')]: '//host/s', [at('src', 'net.ts')]: '//host/s' }, { roots: [root, real] });
    expect(check.find(path.join(real, 'src', 'net.ts'))).toMatchObject({ target: '//host/s' });
    expect(check.find(at('src', 'net.ts'))).toMatchObject({ target: '//host/s' });
  });

  // NTFS can tell apart names that differ only in case: in a case-sensitive folder, and for letters it
  // does not fold (Georgian ა/Ა, Cherokee ꭰ/Ꭰ), which JavaScript maps both ways. Only the root's exact
  // spelling is trusted.
  it.each([
    ['plain Latin, in a case-sensitive folder', 'repo', 'REPO'],
    ['Georgian', '\u10D0', '\u1C90'],
    ['Cherokee', '\uAB70', '\u13A0'],
  ])('trusts the root only as spelled (%s)', (_kind, name, other) => {
    const work = path.resolve('/w', name);
    const variant = path.resolve('/w', other);
    const { check, ops } = make([variant], { [path.join(variant, 'net')]: '//host/s' }, { win32: true, roots: [work] });
    expect(check.find(path.join(variant, 'net', 'x'))).toMatchObject({ link: path.join(variant, 'net') });
    expect(ops.calls[0]).toBe(variant);
    // `..` out of a submodule, to a folder whose name differs from the repository's only in case.
    const sub = path.join(work, 'sub');
    const viaSub = make([variant], { [path.join(variant, 'net')]: '//host/s' }, { win32: true, roots: [sub] });
    expect(viaSub.check.find(path.join(sub, '..', '..', other, 'net', 'big.ts'))).toMatchObject({ link: path.join(variant, 'net') });
  });

  it.runIf(process.platform === 'win32')('takes the drive letter in either case: it is always the same drive', () => {
    const { check, ops } = make([at('src')], {}, { win32: true });
    const lower = root.replace(/^[A-Z]:/, (d) => d.toLowerCase());
    expect(check.find(path.join(lower, 'src'))).toBeNull();
    expect(check.find(lower)).toBeNull();
    // Walked from the root as it is spelled: the root itself is not read.
    expect(ops.calls).toEqual([at('src')]);
  });

  it('lets a remembered parent expire with the oldest answer it was built on', () => {
    let now = 0;
    const links = new Map<string, string>();
    const dirs = new Set([at('d0'), at('d0', 'd1'), at('d0', 'd1', 'd2')]);
    const check = new NetworkLinkCheck(root, {
      lstat: (p) => (links.has(p) ? { isSymbolicLink: () => true } : dirs.has(p) ? { isSymbolicLink: () => false } : undefined),
      readlink: (p) => links.get(p) ?? '',
    }, { win32: false, ttlMs: 1000, now: () => now });
    expect(check.find(at('d0'))).toBeNull();
    now = 900;
    expect(check.find(at('d0', 'd1'))).toBeNull(); // from d0's place, remembered at 0
    links.set(at('d0'), '//host/s');
    now = 1500; // past d0's answer, though d1's place was found at 900
    expect(check.find(at('d0', 'd1', 'd2'))).toMatchObject({ link: at('d0') });
  });

  it('forgets remembered parents on clear too', () => {
    const links = new Map<string, string>();
    const dirs = new Set([at('src'), at('src', 'a'), at('src', 'a', 'b')]);
    const check = new NetworkLinkCheck(root, {
      lstat: (p) => (links.has(p) ? { isSymbolicLink: () => true } : dirs.has(p) ? { isSymbolicLink: () => false } : undefined),
      readlink: (p) => links.get(p) ?? '',
    }, { win32: false, ttlMs: 60_000, now: () => 0 });
    expect(check.find(at('src', 'a'))).toBeNull();
    links.set(at('src'), '//host/s');
    check.clear();
    expect(check.find(at('src', 'a', 'b'))).toMatchObject({ link: at('src') });
  });

  it('does not take a folder whose name differs only by the Kelvin sign for the root', () => {
    const work = path.resolve('/w/work');
    const kelvin = path.resolve('/w/wor\u212A');
    const { check, ops } = make([kelvin], { [path.join(kelvin, 'net')]: '//host/s' }, { win32: true, roots: [work] });
    expect(check.find(path.join(kelvin, 'net', 'x'))).toMatchObject({ link: path.join(kelvin, 'net') });
    expect(ops.calls[0]).toBe(kelvin);
  });

  it('keeps names apart that Windows keeps apart: the Kelvin sign is not k', () => {
    const { check } = make([at('kdir'), at('kdir', 'a')], { [at('\u212Adir')]: '\\\\host\\s' }, { win32: true });
    expect(check.find(at('kdir', 'a'))).toBeNull();
    expect(check.find(at('\u212Adir', 'a'))).toMatchObject({ link: at('\u212Adir') });
  });

  it('checks only the parent for calls that act on a link itself', () => {
    const { check } = make([at('src')], { [at('src', 'net.ts')]: '\\\\host\\s' });
    expect(check.find(at('src', 'net.ts'), true)).toBeNull();
    expect(check.find(at('src', 'net.ts', 'x'), true)).not.toBeNull();
  });

  it('treats a loop of links as missing', () => {
    const { check } = make([], { [at('a')]: 'b', [at('b')]: 'a' });
    expect(check.inspect(at('a', 'x'))).toEqual({ hit: null, last: 'missing', real: null });
  });

  it('refuses a chain deeper than Windows follows, wherever the walk meets it', () => {
    const links: Record<string, string> = {};
    for (let i = 0; i < 70; i++) links[at(`l${i}`)] = `l${i + 1}`;
    const { check } = make([at('l70')], links);
    expect(check.find(at('l0'))).toMatchObject({ reason: 'unchecked', target: 'more than 64 links deep' });
    // A link first met deep in the chain keeps its refusal when met directly.
    expect(check.find(at('l10'))).toMatchObject({ reason: 'unchecked' });
    // A chain Windows does follow is followed to its end.
    const short: Record<string, string> = {};
    for (let i = 0; i < 60; i++) short[at(`s${i}`)] = `s${i + 1}`;
    short[at('s60')] = '//host/s';
    expect(make([], short).check.find(at('s0'))).toMatchObject({ link: at('s60'), reason: 'network' });
  });

  it('reads each link once however often other links lead through it', () => {
    // l_i → l_{i-1}/l_{i-1}: walked naively, that is 2^40 steps.
    const links: Record<string, string> = { [at('l0')]: 'd' };
    for (let i = 1; i <= 40; i++) {
      links[at(`l${i}`)] = `l${i - 1}/l${i - 1}`;
      links[at('d', `l${i - 1}`)] = `../l${i - 1}`;
    }
    const { check, ops } = make([at('d')], links);
    expect(check.find(at('l40', 'x'))).toBeNull();
    expect(ops.calls.length).toBeLessThan(500);
  });

  it('does not keep an answer a loop decided: it holds only for the reading that met the loop', () => {
    // A's on-disk reading walks B, whose target leads back to A. Under the text reading, B leads to X/Y,
    // a link to a share. Checking A first must not leave B remembered as missing.
    const { check } = make([at('X')], {
      [at('A')]: stored('B', '..', 'X'),
      [at('B')]: stored('A', 'Y'),
      [at('X', 'Y')]: '//host.invalid/share',
    });
    expect(check.find(at('A', 'f'))).not.toBeNull();
    expect(check.find(at('B', 'f'))).not.toBeNull();
    expect(check.inspect(at('B')).last).not.toBe('missing');
  });

  it('does not keep the answer for a link whose target is missing, so a target created later is checked', () => {
    let xIsLink = false;
    const check = new NetworkLinkCheck(root, {
      lstat: (p) => (p === at('L') ? { isSymbolicLink: () => true } : p === at('X') && xIsLink ? { isSymbolicLink: () => true } : undefined),
      readlink: (p) => (p === at('L') ? stored('X', 'Y') : '//host.invalid/share'),
    }, { win32: false, now: () => 0 });
    expect(check.find(at('L', 'f'))).toBeNull();
    xIsLink = true;
    expect(check.find(at('L', 'f'))).toMatchObject({ link: at('X'), reason: 'network' });
  });

  it('walks a chain of links that lead nowhere once per check, not once per reading', () => {
    // L<i> → L<i+1>/../L<i+1>: both readings of each target walk L<i+1>, so without keeping its answer
    // for the check, the work doubles at each level (2^13 links here, past the budget).
    const links: Record<string, string> = { [at('L12')]: 'nothing-here' };
    for (let i = 0; i < 12; i++) links[at(`L${i}`)] = stored(`L${i + 1}`, '..', `L${i + 1}`);
    const { check, ops } = make([], links);
    expect(check.find(at('L0', 'f'))).toBeNull();
    expect(ops.calls.length).toBeLessThan(100);
    const before = ops.calls.length;
    expect(check.find(at('L0', 'f'))).toBeNull();
    expect(ops.calls.length - before).toBeLessThan(100);
  });

  it('never caches a missing entry, so one created a moment later is seen', () => {
    const existing = new Set([at('src')]);
    const check = new NetworkLinkCheck(root, {
      lstat: (p) => (existing.has(p) ? { isSymbolicLink: () => false } : undefined),
      readlink: () => { throw new Error('not a link'); },
    }, { win32: false, now: () => 0 });
    expect(check.inspect(at('src', 'new')).last).toBe('missing');
    existing.add(at('src', 'new'));
    expect(check.inspect(at('src', 'new')).last).toBe('entry');
  });

  it('refuses an entry it cannot read, and leaves dead ends and invalid paths to the real call', () => {
    const { check } = make([at('src')], {}, { failing: { [at('locked')]: 'EACCES', [at('loop')]: 'ELOOP', [at('bad')]: 'ERR_INVALID_ARG_VALUE' } });
    expect(check.find(at('locked', 'x'))).toMatchObject({ link: at('locked'), target: 'EACCES', reason: 'unchecked' });
    expect(check.inspect(at('loop', 'x'))).toMatchObject({ hit: null, last: 'missing' });
    expect(check.inspect(at('bad'))).toMatchObject({ hit: null, last: 'missing' });
  });

  it('stops at the first missing component, and reads each component once within the cache window', () => {
    let now = 0;
    const { check, ops } = make([at('src'), at('src', 'a')], {}, { ttlMs: 1000, now: () => now });
    check.find(at('src', 'a', 'missing', 'deeper', 'x.ts'));
    expect(ops.calls).toEqual([at('src'), at('src', 'a'), at('src', 'a', 'missing')]);
    ops.calls.length = 0;
    check.find(at('src', 'a'));
    expect(ops.calls).toEqual([]);
    now = 2000;
    check.find(at('src', 'a'));
    expect(ops.calls).toEqual([at('src'), at('src', 'a')]);
  });

  it('keeps the cache bounded', () => {
    const entries = Array.from({ length: 200 }, (_, i) => at(`f${i}`));
    const { check } = make(entries, {}, { maxEntries: 50 });
    for (const entry of entries) check.find(entry);
    expect(check.size).toBeLessThanOrEqual(51);
  });
});

describe('findInTree', () => {
  const root = path.resolve('/repo');

  it('reads each folder once, known by its identity, however many spellings lead to it', () => {
    // Every folder holds `a` and `A`: one folder on NTFS, two spellings. Keyed by spelling, 2^20 walks.
    const depth = (p: string): number => path.relative(root, p).split(path.sep).filter(Boolean).length;
    const reads: string[] = [];
    const check = new NetworkLinkCheck(root, { lstat: () => ({ isSymbolicLink: () => false }), readlink: () => '' }, { win32: false });
    const found = findInTree(root, check, {
      folders: (p) => {
        reads.push(p);
        return depth(p) < 20 ? ['a', 'A'] : [];
      },
      identity: (p) => p.toLowerCase(),
    });
    expect(found).toBeNull();
    expect(reads).toHaveLength(21);
  });

  it('finds a link to a share anywhere in the tree, and falls back to the path when there is no identity', () => {
    const ops = fakeOps([path.join(root, 'a'), path.join(root, 'a', 'b')], { [path.join(root, 'a', 'b', 'net')]: '//host/s' });
    const check = new NetworkLinkCheck(root, ops, { win32: false });
    const tree: Record<string, string[]> = { [root]: ['a'], [path.join(root, 'a')]: ['b'], [path.join(root, 'a', 'b')]: ['net'] };
    const found = findInTree(root, check, { folders: (p) => tree[p] ?? [], identity: () => null });
    expect(found).toMatchObject({ at: path.join(root, 'a', 'b', 'net'), hit: { reason: 'network' } });
  });
});

describe('isPackageInstalled (doctor)', () => {
  it('finds a package in node_modules at or above the folder, and takes only plain package names', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-pkg-'));
    try {
      for (const name of ['plain', '@scope/pkg']) {
        fs.mkdirSync(path.join(tmp, 'node_modules', name), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'node_modules', name, 'package.json'), '{}');
      }
      fs.mkdirSync(path.join(tmp, 'sub', 'deeper'), { recursive: true });
      expect(isPackageInstalled('plain', tmp)).toBe(true);
      expect(isPackageInstalled('@scope/pkg', path.join(tmp, 'sub', 'deeper'))).toBe(true);
      expect(isPackageInstalled('missing', tmp)).toBe(false);
      // Node's own modules count as installed, as they did through require.resolve.
      expect(isPackageInstalled('path', tmp)).toBe(true);
      expect(isPackageInstalled('node:fs', tmp)).toBe(true);
      // Names from a committed config that would make it look somewhere else.
      for (const name of ['\\\\host\\share\\x', '//host/share/x', '../plain', 'node_modules/plain', path.join(tmp, 'node_modules', 'plain'), '.bin', '@scope/../plain', '']) {
        expect(isPackageInstalled(name, tmp)).toBe(false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('also finds what require.resolve found: on NODE_PATH and the global folders, and under Plug\'n\'Play', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-pkg-'));
    try {
      const global = path.join(tmp, 'global');
      fs.mkdirSync(path.join(global, 'everywhere'), { recursive: true });
      fs.writeFileSync(path.join(global, 'everywhere', 'package.json'), '{}');
      expect(isPackageInstalled('everywhere', tmp, { pnp: null, globalPaths: [global] })).toBe(true);
      expect(isPackageInstalled('everywhere', tmp, { pnp: null, globalPaths: [] })).toBe(false);

      // Plug'n'Play has no node_modules: its runtime answers from its own data, and throws for a package
      // that is not a dependency.
      const asked: Array<[string, string]> = [];
      const pnp = {
        resolveToUnqualified(request: string, issuer: string): string | null {
          asked.push([request, issuer]);
          if (request === '@scope/zipped') return path.join(tmp, '.yarn', 'cache', 'zipped.zip', 'node_modules', request);
          throw Object.assign(new Error(`${request} is not a dependency`), { code: 'UNDECLARED_DEPENDENCY' });
        },
      };
      expect(isPackageInstalled('@scope/zipped', tmp, { pnp, globalPaths: [] })).toBe(true);
      expect(isPackageInstalled('undeclared', tmp, { pnp, globalPaths: [] })).toBe(false);
      expect(asked).toEqual([['@scope/zipped', path.resolve(tmp) + path.sep], ['undeclared', path.resolve(tmp) + path.sep]]);
      // A name Plug'n'Play is never asked about.
      expect(isPackageInstalled('../x', tmp, { pnp, globalPaths: [] })).toBe(false);
      expect(asked).toHaveLength(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('guardRoot', () => {
  it('is the nearest folder holding .git, or the start folder', () => {
    const root = path.resolve('/w/repo');
    expect(guardRoot(path.join(root, 'packages', 'x'), (p) => p === path.join(root, '.git'))).toBe(root);
    expect(guardRoot(path.join(root, 'x'), () => false)).toBe(path.join(root, 'x'));
  });

  it('adds the real paths it can find', () => {
    const root = path.resolve('/w/repo');
    const real = path.resolve('/real/repo');
    expect(guardRoots(root, (p) => p === path.join(root, '.git'), [() => real, () => { throw new Error('none'); }])).toEqual([root, real]);
  });
});

describe('installNetworkLinkGuard', () => {
  it('does nothing except on Windows unless forced', () => {
    const before = fs.readFileSync;
    const undo = installNetworkLinkGuard({ platform: 'linux' });
    expect(fs.readFileSync).toBe(before);
    undo();
  });

  it('on Windows, refuses before the real call runs, failing as Node fails for a missing path (links simulated, so it runs anywhere)', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-link-sim-')));
    const cwd = process.cwd();
    fs.mkdirSync(path.join(tmp, '.git'));
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'own.ts'), 'x');
    // packages/remote really is a folder here, so readdir lists it; the stub says it is a link to a share.
    fs.mkdirSync(path.join(tmp, 'packages', 'remote', 'a'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'packages', 'remote', 'a', 'package.json'), '{"name":"a"}');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'x', workspaces: ['packages/remote/*'] }));
    // doctor checks the packages a committed config names: node_modules/evil is a folder here, and a link
    // to a share by the stub. Node's module loader would follow it without asking fs.
    fs.mkdirSync(path.join(tmp, 'node_modules', 'evil'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'node_modules', 'evil', 'package.json'), '{"name":"evil"}');
    fs.mkdirSync(path.join(tmp, '.charter'));
    fs.writeFileSync(path.join(tmp, '.charter', 'config.json'), JSON.stringify({ packages: { evil: { enabled: true } } }));
    const links: Record<string, string> = {
      [path.join(tmp, 'src', 'net.ts')]: '\\\\host.invalid\\s\\net.ts',
      [path.join(tmp, 'packages', 'remote')]: '\\\\host.invalid\\s\\pkgs',
      [path.join(tmp, 'node_modules', 'evil')]: '\\\\host.invalid\\s\\evil',
    };
    const locked = path.join(tmp, 'locked');
    const key = (p: unknown): string | null => {
      if (typeof p !== 'string') return null;
      const abs = path.resolve(p);
      return process.platform === 'win32' ? abs.toLowerCase() : abs;
    };
    const linkOf = (p: unknown): string | undefined => Object.keys(links).find((l) => key(l) === key(p));
    const through = (p: unknown): boolean => {
      const k = key(p);
      return k !== null && Object.keys(links).some((l) => k === key(l) || k.startsWith(`${key(l)}${path.sep}`));
    };
    const real = { lstatSync: fsModule.lstatSync, readlinkSync: fsModule.readlinkSync, readFileSync: fsModule.readFileSync, statSync: fsModule.statSync, readdirSync: fsModule.readdirSync, existsSync: fsModule.existsSync };
    const reached: string[] = [];
    const watch = (name: keyof typeof real) => (p: never, ...rest: never[]) => {
      if (through(p)) reached.push(`${name} ${p}`);
      return (real[name] as (...a: unknown[]) => unknown)(p, ...rest);
    };
    fsModule.lstatSync = ((p: fs.PathLike, o?: object) => {
      if (key(p) === key(locked)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return linkOf(p) !== undefined ? { isSymbolicLink: () => true } : real.lstatSync(p, o as never);
    }) as typeof fs.lstatSync;
    fsModule.readlinkSync = ((p: fs.PathLike) => links[linkOf(p) ?? ''] ?? real.readlinkSync(p)) as typeof fs.readlinkSync;
    fsModule.readFileSync = watch('readFileSync') as typeof fs.readFileSync;
    fsModule.statSync = watch('statSync') as typeof fs.statSync;
    fsModule.readdirSync = watch('readdirSync') as typeof fs.readdirSync;
    fsModule.existsSync = watch('existsSync') as typeof fs.existsSync;
    let undo = (): void => {};
    try {
      process.chdir(tmp);
      const warnings: string[] = [];
      undo = installNetworkLinkGuard({ platform: 'win32', warn: (m) => warnings.push(m) });
      // Windows paths ignore letter case; elsewhere `path` does not, so only Windows tries other cases.
      const cased = (p: string): string => (process.platform === 'win32' ? p.toUpperCase() : p);
      const net = path.join(tmp, 'src', 'net.ts');

      expect(() => fs.readFileSync(cased(net))).toThrow(/is a symbolic link to a network path/);
      expect(() => fs.statSync(cased('src/net.ts'))).toThrow(/ENOENT/);
      expect(fs.statSync('src/net.ts', { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.lstatSync('packages/remote/a', { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.existsSync('src/net.ts')).toBe(false);
      expect(fs.existsSync('packages/remote/a/package.json')).toBe(false);
      expect(fs.readFileSync('src/own.ts', 'utf8')).toBe('x');

      // Callback and promise forms report the refusal the way they report a missing file.
      const viaCallback = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
        expect(() => fs.readFile('src/net.ts', (err) => resolve(err))).not.toThrow();
      });
      // The real file is missing here too, so each check also asks for the guard's own message.
      const refusal = { code: 'ENOENT', message: expect.stringMatching(/network path/) };
      expect(viaCallback).toMatchObject(refusal);
      const pending = fs.promises.readFile('src/net.ts');
      await expect(pending).rejects.toMatchObject(refusal);
      await expect(new Promise((resolve) => fs.exists('src/net.ts', resolve))).resolves.toBe(false);
      if (typeof fs.openAsBlob === 'function') await expect(fs.openAsBlob('src/net.ts')).rejects.toMatchObject(refusal);
      const stream = fs.createReadStream('src/net.ts');
      await expect(new Promise((resolve) => stream.on('error', resolve))).resolves.toMatchObject(refusal);
      await expect(fs.promises.watch('src/net.ts')[Symbol.asyncIterator]().next()).rejects.toMatchObject(refusal);
      expect(() => fs.watch('src/net.ts')).toThrow(/network path/);
      if (typeof (fs as { globSync?: unknown }).globSync === 'function') {
        expect(() => (fs as unknown as { globSync(p: string): string[] }).globSync('**')).toThrow(/fs\.glob is not available/);
      }

      // Errors inside the check: existsSync stays false, and the others fail without reaching the path.
      expect(fs.existsSync('locked/x')).toBe(false);
      expect(() => fs.readFileSync('locked/x')).toThrow(/locked could not be checked .*EACCES/);
      expect(fs.existsSync('bad\0path')).toBe(false);
      expect(() => fs.readFileSync('bad\0path')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }));

      // A program is not started in a folder that leads to a share, nor does Charter move into one.
      const started = childProcess.spawnSync(process.execPath, ['-e', ''], { cwd: path.join(tmp, 'packages', 'remote') });
      expect(started.error).toMatchObject({ code: 'ENOENT' });
      expect(() => process.chdir('packages/remote')).toThrow(/ENOENT/);
      // Win32 drops trailing dots and spaces from these, so `remote.` is `remote`.
      expect(childProcess.spawnSync(process.execPath, ['-e', ''], { cwd: 'packages/remote.' }).error).toMatchObject({ code: 'ENOENT' });
      expect(() => process.chdir('packages/remote. ')).toThrow(/network path/);
      expect(() => fs.mkdtempSync('packages/remote./t-')).toThrow(/network path/);
      const disposable = fs as unknown as { mkdtempDisposableSync?: (p: string) => unknown; promises: { mkdtempDisposable?: (p: string) => Promise<unknown> } };
      if (typeof disposable.mkdtempDisposableSync === 'function') {
        expect(() => disposable.mkdtempDisposableSync?.('packages/remote/t-')).toThrow(/network path/);
      }
      if (typeof disposable.promises.mkdtempDisposable === 'function') {
        await expect(disposable.promises.mkdtempDisposable('packages/remote/t-')).rejects.toMatchObject(refusal);
      }
      expect(process.cwd()).toBe(tmp);

      // Calls that read a whole tree are checked over the whole tree, from the root too.
      expect(() => fs.readdirSync('.', { recursive: true })).toThrow(/network path/);
      await expect(fs.promises.readdir('.', { recursive: true })).rejects.toMatchObject(refusal);
      expect(fs.readdirSync('.')).toContain('packages');
      expect(() => fs.cpSync('.', path.join(os.tmpdir(), `charter-cp-${process.pid}`), { recursive: true })).toThrow(/network path/);

      // The `.native` forms, lutimes under a link, and existsSync reading the last entry afresh.
      expect(() => fs.realpathSync.native('src/net.ts')).toThrow(/network path/);
      expect(() => fs.lutimesSync('packages/remote/a', new Date(), new Date())).toThrow(/network path/);
      fs.writeFileSync('src/new.ts', '');
      expect(fs.existsSync('src/new.ts')).toBe(true);
      fs.unlinkSync('src/new.ts');
      expect(fs.existsSync('src/new.ts')).toBe(false);

      // charter serve starts each request from fresh answers: a folder that has just become a link is seen.
      expect(fs.readFileSync('src/own.ts', 'utf8')).toBe('x');
      links[path.join(tmp, 'src', 'own.ts')] = '\\\\host.invalid\\s\\own.ts';
      const handlers: Array<() => unknown> = [];
      const keep = (...args: unknown[]) => handlers.push(args[args.length - 1] as () => unknown);
      const server = refreshBeforeEachCall({ registerTool: keep, resource: keep, tool: keep, registerResource: keep, prompt: keep, registerPrompt: keep });
      server.registerTool('t', {}, () => fs.readFileSync('src/own.ts', 'utf8'));
      // serve registers its resources with the older `resource` form.
      server.resource('r', 'adf://x', () => fs.readFileSync('src/own.ts', 'utf8'));
      server.tool('t2', () => fs.readFileSync('src/own.ts', 'utf8'));
      server.prompt('p', () => fs.readFileSync('src/own.ts', 'utf8'));
      for (const handler of handlers) {
        // Cached as a plain file; then it becomes a link, and the handler must not answer from the cache.
        delete links[path.join(tmp, 'src', 'own.ts')];
        refreshNetworkLinkGuard();
        expect(fs.readFileSync('src/own.ts', 'utf8')).toBe('x');
        links[path.join(tmp, 'src', 'own.ts')] = '\\\\host.invalid\\s\\own.ts';
        expect(() => handler()).toThrow(/network path/);
      }
      delete links[path.join(tmp, 'src', 'own.ts')];

      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      // The workspace pattern names the linked folder directly: it is skipped, as a missing one is.
      expect(await run(['setup', '--detect-only', '--format', 'json'])).toBe(0);
      // doctor reports the package behind the link as not installed, without following the link.
      const printed: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((m: unknown) => { printed.push(String(m)); });
      await run(['doctor', '--format', 'json']).catch(() => undefined);
      const packages = JSON.parse(printed.find((m) => m.trimStart().startsWith('{')) ?? '{}').checks?.find((c: { name: string }) => c.name === 'packages');
      expect(packages).toMatchObject({ status: 'WARN', details: expect.stringContaining('not installed: evil') });

      expect(reached).toEqual([]);
      expect(warnings).toHaveLength(5);
    } finally {
      undo();
      vi.restoreAllMocks();
      Object.assign(fsModule, real);
      process.chdir(cwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);
});

/**
 * Real links. Creating one needs Developer Mode or administrator on Windows, so this runs where it
 * can (Linux CI). There a `//host` target is a local path, so nothing can be contacted even on failure.
 */
function canSymlink(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-link-probe-'));
  try {
    fs.symlinkSync('//host.invalid/s/x', path.join(dir, 'l'));
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe.runIf(canSymlink())('installNetworkLinkGuard with real links', () => {
  let undo: () => void = () => {};
  const cwd = process.cwd();
  const dirs: string[] = [];
  afterEach(() => {
    undo();
    undo = () => {};
    process.chdir(cwd);
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const tempDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const repo = (workspaces = ['packages/*']): string => {
    const tmp = tempDir('charter-link-guard-');
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
      fs.writeFileSync(path.join(tmp, file), text);
    };
    fs.mkdirSync(path.join(tmp, '.git'));
    write('.ai/core.adf', ['ADF: 0.1', '🎯 ROLE: x', '', '📊 METRICS:', '  own_loc: 1 / 100 [lines]', '  net_loc: 1 / 100 [lines]', ''].join('\n'));
    write('.ai/manifest.adf', ['ADF: 0.1', '🎯 ROLE: x', '', '📦 DEFAULT_LOAD:', '  - core.adf', '  - shared.adf', '', '📊 METRICS:', '  OWN_LOC: src/own.ts', '  NET_LOC: src/net.ts', ''].join('\n'));
    write('src/own.ts', 'export const own = 1;\n');
    write('package.json', JSON.stringify({ name: 'x', workspaces }));
    fs.symlinkSync('//host.invalid/s/net.ts', path.join(tmp, 'src', 'net.ts'));
    fs.symlinkSync('\\\\host.invalid\\s\\shared.adf', path.join(tmp, '.ai', 'shared.adf'));
    fs.mkdirSync(path.join(tmp, 'packages'));
    fs.symlinkSync('//host.invalid/s/pkgs', path.join(tmp, 'packages', 'remote'));
    fs.symlinkSync('src/net.ts', path.join(tmp, 'CLAUDE.md'));
    return tmp;
  };
  const guard = (warnings: string[] = [], cwd?: string): void => {
    undo = installNetworkLinkGuard({ cwd, force: true, platform: 'linux', warn: (m) => warnings.push(m) });
  };

  it('refuses every path through a link to a share, and explains each link once', async () => {
    const tmp = repo();
    process.chdir(tmp);
    const warnings: string[] = [];
    guard(warnings);

    expect(() => fs.readFileSync('src/net.ts')).toThrow(/src[\\/]net\.ts is a symbolic link to a network path \(\/\/host\.invalid\/s\/net\.ts\)/);
    expect(fs.existsSync('packages/remote/a/package.json')).toBe(false);
    await expect(fs.promises.readFile('.ai/shared.adf')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(() => fs.readFileSync('CLAUDE.md')).toThrow(/src[\\/]net\.ts is a symbolic link/);
    expect(fs.readFileSync('src/own.ts', 'utf8')).toBe('export const own = 1;\n');
    // lstat, readlink and lutimes act on the link itself, so they still work on it.
    expect(fs.lstatSync('src/net.ts').isSymbolicLink()).toBe(true);
    expect(() => fs.lutimesSync('src/net.ts', new Date(), new Date())).not.toThrow();
    expect(warnings).toHaveLength(3);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The linked default module is treated as missing: exit 2, as for a module that is not there.
    expect(await run(['adf', 'evidence', '--auto-measure', '--format', 'json'])).toBe(2);
    expect(await run(['setup', '--detect-only', '--format', 'json'])).toBe(0);
    fs.writeFileSync('.ai/manifest.adf', fs.readFileSync('.ai/manifest.adf', 'utf8').replace('  - shared.adf\n', ''));
    expect(await run(['adf', 'evidence', '--auto-measure', '--format', 'json'])).toBe(0);
    expect(warnings).toHaveLength(3);
  }, 30_000);

  it('skips a workspace pattern that names the linked folder directly', async () => {
    process.chdir(repo(['packages/remote/*']));
    guard();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run(['setup', '--detect-only', '--format', 'json'])).toBe(0);
  }, 30_000);

  it('resolves a link inside a linked folder from where it really is', () => {
    const tmp = repo();
    fs.mkdirSync(path.join(tmp, 'sub', 'deep'), { recursive: true });
    fs.symlinkSync('sub/deep', path.join(tmp, 'x'));
    fs.symlinkSync('../../evil', path.join(tmp, 'sub', 'deep', 'y'));
    fs.symlinkSync('//host.invalid/s', path.join(tmp, 'evil'));
    process.chdir(tmp);
    guard();
    expect(() => fs.readFileSync('x/y/z')).toThrow(/evil is a symbolic link to a network path/);
    expect(fs.existsSync('x/y/z')).toBe(false);
  });

  it('checks a link that leads outside the repository, all the way down', () => {
    const tmp = repo();
    const outside = tempDir('charter-link-outside-');
    fs.symlinkSync('//host.invalid/s', path.join(outside, 'nas'));
    fs.symlinkSync(outside, path.join(tmp, 'src', 'ext'));
    process.chdir(tmp);
    guard();
    expect(() => fs.readFileSync('src/ext/nas/x')).toThrow(/is a symbolic link to a network path/);
  });

  it('leaves a repository that is itself behind a link alone, and checks paths under its real path too', () => {
    const tmp = repo();
    const outside = tempDir('charter-link-outside-');
    fs.symlinkSync(tmp, path.join(outside, 'via-link'));
    process.chdir(path.join(outside, 'via-link'));
    // Linux reports the real path as the working folder; Windows keeps the linked one, as given here.
    guard([], path.join(outside, 'via-link'));
    expect(fs.readFileSync('src/own.ts', 'utf8')).toBe('export const own = 1;\n');
    expect(() => fs.readFileSync(path.join(tmp, 'src', 'net.ts'))).toThrow(/is a symbolic link to a network path/);
    expect(() => fs.readFileSync(path.join(outside, 'via-link', 'src', 'net.ts'))).toThrow(/is a symbolic link to a network path/);
  });

  it('fails as Node fails for loops, and keeps every form of call asynchronous', async () => {
    const tmp = repo();
    fs.symlinkSync('loop-b', path.join(tmp, 'loop-a'));
    fs.symlinkSync('loop-a', path.join(tmp, 'loop-b'));
    process.chdir(tmp);
    guard();
    expect(fs.existsSync('loop-a/x')).toBe(false);
    expect(fs.existsSync('src/net.ts')).toBe(false);
    expect(fs.statSync('packages/remote/a', { throwIfNoEntry: false })).toBeUndefined();
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => fs.stat('packages/remote', (e) => resolve(e)));
    expect(err).toMatchObject({ code: 'ENOENT' });
    await expect(fs.promises.stat('packages/remote/a')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('checks paths outside the repository: `..` out of a submodule, and another clone named on the command line', async () => {
    const tmp = repo();
    fs.mkdirSync(path.join(tmp, 'sub', '.git'), { recursive: true });
    const other = repo();
    fs.rmSync(path.join(other, '.ai', 'manifest.adf'));
    fs.symlinkSync('//host.invalid/s/manifest.adf', path.join(other, '.ai', 'manifest.adf'));
    process.chdir(path.join(tmp, 'sub'));
    const warnings: string[] = [];
    guard(warnings, path.join(tmp, 'sub'));
    expect(() => fs.readFileSync('../src/net.ts')).toThrow(/is a symbolic link to a network path/);
    expect(fs.readFileSync('../src/own.ts', 'utf8')).toBe('export const own = 1;\n');
    expect(() => fs.readFileSync(path.join(other, '.ai', 'manifest.adf'))).toThrow(/is a symbolic link to a network path/);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The linked manifest is treated as missing, as for a clone without one.
    await expect(run(['adf', 'evidence', '--ai-dir', path.join(other, '.ai'), '--format', 'json'])).rejects.toThrow(/manifest\.adf not found/);
    expect(warnings.some((w) => w.includes('manifest.adf is a symbolic link to a network path'))).toBe(true);
  }, 30_000);

  it('refuses to copy a folder holding a link to a share, and does not start programs or move into one', () => {
    const tmp = repo();
    process.chdir(tmp);
    guard();
    expect(() => fs.cpSync('src', 'copy', { recursive: true, dereference: true })).toThrow(/src[\\/]net\.ts is a symbolic link/);
    expect(fs.existsSync('copy')).toBe(false);
    expect(() => fs.cpSync('.ai/core.adf', 'core-copy.adf')).not.toThrow();
    expect(childProcess.spawnSync(process.execPath, ['-e', ''], { cwd: 'packages/remote' }).error).toMatchObject({ code: 'ENOENT' });
    expect(() => childProcess.execFileSync(process.execPath, ['-e', ''], { cwd: path.join(tmp, 'packages', 'remote') })).toThrow(/ENOENT/);
    expect(childProcess.spawnSync(process.execPath, ['-e', ''], { cwd: 'src' }).status).toBe(0);
    expect(() => process.chdir('packages/remote')).toThrow(/ENOENT/);
  });

  it('checks the link before a `..` in a target, which the OS follows first', () => {
    const tmp = repo();
    fs.symlinkSync('//host.invalid/s', path.join(tmp, 'hop'));
    fs.symlinkSync(['hop', '..', 'src'].join(path.sep), path.join(tmp, 'up'));
    process.chdir(tmp);
    guard();
    expect(() => fs.readdirSync('up')).toThrow(/hop is a symbolic link to a network path/);
  });

  it('keeps the promisified forms of exec, execFile and exists, and guards them', async () => {
    process.chdir(repo());
    guard();
    const execFile = promisify(childProcess.execFile);
    await expect(execFile(process.execPath, ['-e', 'process.stdout.write("ok")'], { cwd: 'src' })).resolves.toMatchObject({ stdout: 'ok', stderr: '' });
    await expect(execFile(process.execPath, ['-e', ''], { cwd: 'packages/remote' })).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(promisify(childProcess.exec)('exit 0', { cwd: 'packages/remote' })).rejects.toBeTruthy();
    await expect(promisify(fs.exists)('src/net.ts')).resolves.toBe(false);
    await expect(promisify(fs.exists)('src/own.ts')).resolves.toBe(true);
  });
});

/**
 * A junction whose stored target is exactly `target`, `..` and all. mklink and Node normalise a target
 * before storing it; git stores a symbolic link's target as committed. Junctions need no Developer Mode.
 */
function rawJunction(link: string, target: string): void {
  const script = String.raw`
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class RawJunction {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern SafeFileHandle CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] inb, int inl, IntPtr outb, int outl, out int ret, IntPtr ov);
  public static void Make(string link, string target) {
    Directory.CreateDirectory(link);
    using (var h = CreateFileW(link, 0x40000000, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
      if (h.IsInvalid) throw new System.ComponentModel.Win32Exception();
      byte[] s = System.Text.Encoding.Unicode.GetBytes(target);
      byte[] b = new byte[16 + s.Length + 4];
      BitConverter.GetBytes(0xA0000003u).CopyTo(b, 0);
      BitConverter.GetBytes((ushort)(8 + s.Length + 4)).CopyTo(b, 4);
      BitConverter.GetBytes((ushort)s.Length).CopyTo(b, 10);
      BitConverter.GetBytes((ushort)(s.Length + 2)).CopyTo(b, 12);
      s.CopyTo(b, 16);
      int r;
      if (!DeviceIoControl(h, 0x000900A4, b, b.Length, IntPtr.Zero, 0, out r, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    }
  }
}
'@
[RawJunction]::Make($env:CHARTER_TEST_LINK, $env:CHARTER_TEST_TARGET)
`;
  childProcess.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, CHARTER_TEST_LINK: link, CHARTER_TEST_TARGET: target },
    stdio: 'pipe',
    timeout: 60_000,
  });
}

describe.runIf(process.platform === 'win32')('installNetworkLinkGuard with a junction whose target has `..` after a link', () => {
  it('does not follow it: Windows follows the inner link first, so the target is not where its text says', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-dotdot-')));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-dotdot-out-')));
    try {
      fs.mkdirSync(path.join(tmp, '.git'));
      fs.mkdirSync(path.join(tmp, 'x'));
      fs.mkdirSync(path.join(outside, 'deep', 'inner'), { recursive: true });
      fs.mkdirSync(path.join(outside, 'deep', 'x'));
      fs.symlinkSync(path.join(outside, 'deep', 'inner'), path.join(tmp, 'hop'), 'junction');
      rawJunction(path.join(tmp, 'j'), `\\??\\${tmp}\\hop\\..\\x`);
      // The stored target keeps its `..`, as a committed symbolic link's does.
      expect(fs.readlinkSync(path.join(tmp, 'j'))).toBe(`${tmp}\\hop\\..\\x`);
      const warnings: string[] = [];
      const undo = installNetworkLinkGuard({ cwd: tmp, warn: (m) => warnings.push(m) });
      try {
        expect(() => fs.readdirSync(path.join(tmp, 'j'))).toThrow(/could not be checked for a link to a network path \(`\.\.` after a link/);
        expect(fs.readdirSync(path.join(tmp, 'hop'))).toEqual([]);
      } finally {
        undo();
      }
      expect(warnings).toHaveLength(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }, 60_000);
});
