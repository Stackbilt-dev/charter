/**
 * On Windows, opening a path that passes through a symbolic link to `\\host\share` contacts that host,
 * which can send the user's NTLM credentials to it. A cloned repository can commit such a link under a
 * name that looks local (`src/a.ts`, `.ai`), so the checks on path text in untrusted-path.ts cannot see
 * it. Charter touches files in hundreds of places, so this guard wraps Node's `fs` (and the `cwd` of the
 * programs it starts) once, at startup. Every path inside the repository is walked as Windows walks it,
 * one component at a time: a component that is a link is followed only once its own target has been
 * checked the same way, so the OS is never asked to follow a link the guard has not seen. A path that
 * leads to a network path is refused before the OS can follow it.
 *
 * The repository root (the folder Charter started in, and its real path) and the folders above it are
 * trusted, so a repository that itself lives on a share, or behind the user's own link, still works.
 * They are trusted only as spelled (bar the drive letter's case): NTFS can tell apart names that differ
 * only in case (in a case-sensitive folder, or for letters such as Georgian ones that it does not fold),
 * so another spelling may be another folder. Everything else is checked. A path under a root by its
 * spelling is walked from that root; any other path, however it is spelled (a short name such as
 * `REPO~1`, `repo::$INDEX_ALLOCATION`, a change of case, `..` out of a submodule, `--ai-dir ../other`),
 * is walked from its drive's root, so it cannot reach the repository by another name unchecked. Link
 * targets are walked the same way. Node and Win32 remove `..` from a path as text before the OS sees it,
 * but a link's target is read by the kernel, which may follow a link before a `..`; so a `..` after a name
 * in a target is checked both ways (see `follow`).
 *
 * Mapped drive letters (`Z:\`) are treated as local: the user mapped them to a server they chose, so a
 * link to one cannot send credentials to a host the attacker picks.
 */
// The modules themselves, not namespace copies: `import * as fs` elsewhere reads their properties live.
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getSystemErrorMap, promisify } from 'node:util';

/** An entry the guard refuses, and why. */
export interface NetworkLink {
  /** The entry: a link, or a component that could not be read. */
  link: string;
  /** Where the link points, as stored, or why the entry could not be checked. */
  target: string;
  /** `network`: a link to a network path. `unchecked`: the guard could not see where it leads, so it is not followed either. */
  reason: 'network' | 'unchecked';
}

/** The two operations the check needs. Neither follows the link it is given. */
export interface LinkOps {
  /** The entry's own stats, or undefined if there is none. May throw on other errors. */
  lstat(p: string): { isSymbolicLink(): boolean } | undefined;
  readlink(p: string): string;
}

/**
 * A link target that stays on this machine, as a path to resolve from the link's folder; null for any
 * other target. On Windows only a relative path or a drive path (`C:\x`, `\\?\C:\x`, `\??\C:\x`) is
 * local. Anything else, including UNC (`\\host\share`, `\\?\UNC\`), device paths (`\Device\Mup\`,
 * `\\?\GLOBALROOT\`, `\\?\Volume{…}`), a path rooted on the current drive (`\x`) and a drive-relative
 * path (`C:x`), counts as network. Elsewhere only `//host` and `\\host` count as network.
 */
export function localLinkTarget(target: string, win32: boolean): string | null {
  if (!win32) return /^[\\/]{2}/.test(target) ? null : target;
  const t = target.replace(/\//g, '\\');
  const device = /^\\(?:\\[?.]|\?\?)\\([a-z]:\\.*)$/is.exec(t);
  if (device) return device[1];
  if (/^[a-z]:\\/i.test(t)) return t;
  if (t.startsWith('\\') || /^[a-z]:/i.test(t)) return null;
  return t;
}

/**
 * How deep a chain of links is followed. Windows stops after 63 reparses in one open, so a deeper chain
 * fails there too. A deeper chain is refused rather than treated as missing, and the refusal is kept, so a
 * walk that meets the same link less deep within the cache window is refused too (which fails closed).
 */
const MAX_LINK_DEPTH = 64;
/**
 * How many links one check may follow in all. Windows follows at most 63 in one open; the guard walks
 * some targets two ways, so it allows more, but not the exponential number a crafted tree could need.
 */
const MAX_LINKS_PER_PATH = 256;
const TOO_MANY_LINKS = `more than ${MAX_LINKS_PER_PATH} links for one path`;
/** How many entries one check may read from disk in all: a long target can name thousands. */
const MAX_READS_PER_PATH = 4096;
const TOO_MANY_READS = `more than ${MAX_READS_PER_PATH} entries to read for one path`;
/** Refusals for running out of a budget: they belong to the walk that ran out, not to an entry. */
const overBudget = new WeakSet<NetworkLink>();
/** lstat errors that mean the OS cannot get past this component either. */
const DEAD_END = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG']);

/** What is at the end of a checked path: nothing, an entry that is not a link, a link, or a root or a folder above one. */
export type LastEntry = 'missing' | 'entry' | 'link' | 'trusted';

/** The answer for a path: the refused entry on the way, what is at the end, and where it really is. */
export interface Inspection {
  hit: NetworkLink | null;
  last: LastEntry;
  /** The path with every link on the way replaced by where it leads; null if missing or refused. */
  real: string | null;
}

interface Entry {
  at: number;
  link: boolean;
  hit: NetworkLink | null;
  /** Where the entry really is: itself, or, for a link, where it leads. Null if it leads nowhere. */
  real: string | null;
}

/**
 * Checks paths under one or more roots. The answer for each entry that exists is cached for `ttlMs`, by
 * its exact spelling; a missing entry is never cached, so a file Charter creates is seen at once.
 */
export class NetworkLinkCheck {
  private readonly cache = new Map<string, Entry>();
  /** Where each path already inspected really is, so a walk over a tree starts from the parent's place. */
  private readonly places = new Map<string, { at: number; real: string }>();
  /** Links whose targets are being walked: meeting one again means a loop. */
  private readonly resolving = new Set<string>();
  private readonly roots: string[] = [];
  /** The roots and every folder above them, as spelled: trusted, never read. */
  private readonly trusted = new Set<string>();
  private longestTrusted = 0;
  /** How many more links the current `inspect` may follow before it refuses the path. */
  private linksLeft = MAX_LINKS_PER_PATH;
  /** How many more entries the current `inspect` may read from disk. */
  private readsLeft = MAX_READS_PER_PATH;
  /** Paths refused for running out of a budget, so each is walked once per cache window, not per call. */
  private readonly overBudgetPaths = new Map<string, { at: number; hit: NetworkLink }>();
  /** When the oldest cached answer the current resolution used was found: its answer is no fresher. */
  private oldest = 0;
  /** How many loops (links met again while being resolved) the walks so far have met. */
  private loopsMet = 0;
  /**
   * Links that led nowhere in the current `inspect`, without meeting a loop: kept for that one check, so
   * both readings of a chain of such links walk each once, but never across calls, so a target created
   * later is seen at once.
   */
  private readonly missingThisCheck = new Map<string, Entry>();

  constructor(
    roots: string | readonly string[],
    private readonly ops: LinkOps,
    private readonly options: { win32: boolean; ttlMs?: number; now?: () => number; maxEntries?: number },
  ) {
    for (const root of typeof roots === 'string' ? [roots] : roots) {
      const abs = this.plain(path.resolve(root));
      if (!this.roots.some((r) => this.key(r) === this.key(abs))) this.roots.push(abs);
      for (let dir = abs; ; dir = path.dirname(dir)) {
        this.trusted.add(this.key(dir));
        this.longestTrusted = Math.max(this.longestTrusted, dir.length);
        if (path.dirname(dir) === dir) break;
      }
    }
  }

  /** Forgets every cached answer (`charter serve` does, before each request). */
  clear(): void {
    this.cache.clear();
    this.places.clear();
    this.overBudgetPaths.clear();
  }

  /** How many entries are cached. */
  get size(): number {
    return this.cache.size;
  }

  /**
   * The first refused entry on the way to `p`, or null. `p` itself is checked too, unless `parentOnly`
   * (for calls such as lstat and unlink, which act on a link without following it).
   */
  find(p: string, parentOnly = false): NetworkLink | null {
    return this.inspect(p, { parentOnly }).hit;
  }

  /**
   * `find`, and what is at the end of the path. With `fresh`, the last entry is read from disk, not from
   * the cache, so `last` is current (existsSync answers from it).
   */
  inspect(p: string, options: { parentOnly?: boolean; fresh?: boolean } = {}): Inspection {
    if (this.cache.size > (this.options.maxEntries ?? 20_000)) this.clear();
    let abs = this.plain(path.resolve(p));
    if (options.parentOnly) abs = path.dirname(abs);
    if (this.isTrusted(abs)) return { hit: null, last: 'trusted', real: abs };
    const fresh = options.fresh === true;
    const now = this.now();
    // A path refused for running out of a budget, or one under it, is refused again without a walk.
    for (let dir = abs; this.overBudgetPaths.size > 0; dir = path.dirname(dir)) {
      const refused = this.overBudgetPaths.get(dir);
      if (refused && now - refused.at < this.ttl()) return { hit: refused.hit, last: 'link', real: null };
      if (refused) this.overBudgetPaths.delete(dir);
      if (path.dirname(dir) === dir) break;
    }
    this.linksLeft = MAX_LINKS_PER_PATH;
    this.readsLeft = MAX_READS_PER_PATH;
    this.missingThisCheck.clear();
    this.oldest = now;
    // Start from where the parent really is, when an earlier call found it: one step per entry in a tree.
    const parent = path.dirname(abs);
    const known = parent === abs ? undefined : this.places.get(parent);
    const fromKnown = known !== undefined && now - known.at < this.ttl();
    if (fromKnown) this.oldest = known.at;
    const result = fromKnown
      ? this.walk(known.real, [abs.slice(parent.length).replace(/^[\\/]+/, '')], fresh, 0)
      : this.walkFrom(abs, fresh, 0);
    // The place is only as fresh as the oldest answer it was found from, so a chain of them expires.
    if (result.hit === null && result.real !== null) this.places.set(abs, { at: this.oldest, real: result.real });
    if (result.hit !== null && overBudget.has(result.hit)) this.overBudgetPaths.set(abs, { at: now, hit: result.hit });
    return result;
  }

  /** `p` relative to the root it is under, for messages; else `p`. */
  describe(p: string): string {
    const under = this.under(p);
    return under !== null && under.parts.length > 0 ? under.parts.join(path.sep) : p;
  }

  /** The spelling paths are compared by: as written, except a drive letter, which is always one drive. */
  private key(s: string): string {
    return this.options.win32 ? s.replace(/^[a-z](?=:)/, (d) => d.toUpperCase()) : s;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private ttl(): number {
    return this.options.ttlMs ?? 5000;
  }

  /** A root or a folder above one. */
  private isTrusted(abs: string): boolean {
    return abs.length <= this.longestTrusted && this.trusted.has(this.key(abs));
  }

  /** `\\?\C:\x` and `\\.\C:\x` as `C:\x`, `\\?\UNC\h\s` as `\\h\s`, so they match the roots. */
  private plain(abs: string): string {
    if (!this.options.win32) return abs;
    const m = /^\\\\[?.]\\(?:([a-z]:\\.*)|unc\\(.*))$/is.exec(abs);
    return m ? (m[1] ?? `\\\\${m[2]}`) : abs;
  }

  /** The root `abs` is at or under, and the components below it. */
  private under(abs: string): { base: string; parts: string[] } | null {
    const a = this.key(abs);
    for (const root of this.roots) {
      const r = this.key(root);
      if (a === r) return { base: root, parts: [] };
      const prefix = r.endsWith(path.sep) ? r : r + path.sep;
      // key keeps every character's length, so the prefix length applies to `abs` too.
      if (a.startsWith(prefix)) return { base: root, parts: abs.slice(prefix.length).split(path.sep).filter((part) => part !== '') };
    }
    return null;
  }

  /**
   * Walks `parts` from `base`, which is a real place (no link on the way to it is left unchecked). The
   * roots and the folders above them are taken as they are; every other component is read.
   */
  private walk(base: string, parts: string[], fresh: boolean, depth: number): Inspection {
    let current = base;
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      const next = path.join(current, parts[i]);
      if (this.isTrusted(next)) {
        current = next;
        if (last) return { hit: null, last: 'trusted', real: current };
        continue;
      }
      const entry = this.component(next, depth, fresh && last);
      if (entry === undefined) return { hit: null, last: 'missing', real: null };
      if (entry.hit !== null) return { hit: entry.hit, last: 'link', real: null };
      if (entry.real === null) return { hit: null, last: 'missing', real: null };
      current = entry.real;
      if (last) return { hit: null, last: entry.link ? 'link' : 'entry', real: current };
    }
    return { hit: null, last: 'entry', real: current };
  }

  /**
   * Walks an absolute path: from the root it is under by its spelling, else from its drive's root, so a
   * path that reaches the repository by another name is checked all the way.
   */
  private walkFrom(abs: string, fresh: boolean, depth: number): Inspection {
    const under = this.under(abs);
    const base = under?.base ?? path.parse(abs).root;
    const parts = under?.parts ?? abs.slice(base.length).split(path.sep).filter((part) => part !== '');
    if (parts.length === 0) return { hit: null, last: 'trusted', real: base };
    return this.walk(base, parts, fresh, depth);
  }

  /** The answer for one entry, whose parent is a real place; undefined if it does not exist. */
  private component(p: string, depth: number, fresh: boolean): Entry | undefined {
    const now = this.now();
    const cached = fresh ? undefined : this.cache.get(p);
    if (cached && now - cached.at < this.ttl()) {
      this.oldest = Math.min(this.oldest, cached.at);
      return cached;
    }
    const ledNowhere = fresh ? undefined : this.missingThisCheck.get(p);
    if (ledNowhere) return ledNowhere;
    // A link met again while its own target is being walked: a loop, which the OS cannot follow either.
    // Its answer, missing, holds only for the reading that met the loop: like every link answer that ends
    // missing, nothing built on it is kept (see the end of this function).
    if (this.resolving.has(p)) {
      this.loopsMet++;
      return { at: now, link: true, hit: null, real: null };
    }

    const unchecked = (target: string, link: boolean): Entry => this.remember(p, { at: now, link, hit: { link: p, target, reason: 'unchecked' }, real: null });
    const budgetSpent = (target: string): Entry => {
      const hit: NetworkLink = { link: p, target, reason: 'unchecked' };
      overBudget.add(hit);
      return { at: now, link: true, hit, real: null };
    };
    if (this.readsLeft <= 0) return budgetSpent(TOO_MANY_READS);
    this.readsLeft--;
    let stats: { isSymbolicLink(): boolean } | undefined;
    try {
      stats = this.ops.lstat(p);
    } catch (error) {
      const code = String((error as NodeJS.ErrnoException | undefined)?.code ?? '');
      // Invalid arguments are left to the real call, which rejects them as Node always does.
      if (!DEAD_END.has(code) && !code.startsWith('ERR_')) return unchecked(code || 'unreadable', false);
      stats = undefined;
    }
    if (stats === undefined) {
      this.cache.delete(p);
      return undefined;
    }
    if (!stats.isSymbolicLink()) return this.remember(p, { at: now, link: false, hit: null, real: p });

    let target: string;
    try {
      target = this.ops.readlink(p);
    } catch (error) {
      return unchecked(String((error as NodeJS.ErrnoException | undefined)?.code ?? 'unreadable link'), true);
    }
    if (target === '') return unchecked('empty link', true);
    const local = localLinkTarget(target, this.options.win32);
    if (local === null) return this.remember(p, { at: now, link: true, hit: { link: p, target, reason: 'network' }, real: null });
    if (depth >= MAX_LINK_DEPTH) return unchecked(`more than ${MAX_LINK_DEPTH} links deep`, true);
    // Nothing normalises a device path: how the kernel reads `.` or `..` in one is not the guard's to guess.
    if (this.options.win32 && /^(?:[\\/]{2}[?.]|\\\?\?)[\\/]/.test(target) && /[\\/]\.{1,2}(?=[\\/]|$)/.test(target.slice(3))) {
      return unchecked('a device path with `.` or `..` in it', true);
    }

    // Windows follows at most 63 links in one open. Spellings that differ only in case are cached apart,
    // so a crafted tree could make the walk follow exponentially many: past the budget, refuse the path.
    // The refusal depends on the walk, so it is not cached (see `remember`).
    if (this.linksLeft <= 0) return budgetSpent(TOO_MANY_LINKS);
    this.linksLeft--;

    this.resolving.add(p);
    const loopsBefore = this.loopsMet;
    // The link's answer is only as fresh as the oldest cached answer its target's walk used.
    const outer = this.oldest;
    this.oldest = now;
    let to: Inspection | 'unclear' | 'above root';
    let builtAt: number;
    try {
      to = this.follow(p, local, depth + 1);
    } finally {
      builtAt = this.oldest;
      this.oldest = Math.min(outer, builtAt);
      this.resolving.delete(p);
    }
    if (to === 'unclear') return unchecked('`..` after a link, which can lead to two places', true);
    if (to === 'above root') return unchecked('`..` above the drive root', true);
    const entry: Entry = { at: builtAt, link: true, hit: to.hit, real: to.hit === null && to.last !== 'missing' ? to.real : null };
    // A refusal is kept. A link that leads nowhere is not, so a target created later is seen at once, as
    // for any missing entry. That includes every answer a loop decided: a walk that meets one ends missing.
    // One that met no loop holds for the rest of this check, whichever reading meets the link again. (One
    // that met a loop is left out to keep that reasoning local, though within one check it would hold too:
    // a refusal anywhere in a walk refuses the whole path.)
    if (entry.hit === null && entry.real === null) {
      if (this.loopsMet === loopsBefore) this.missingThisCheck.set(p, entry);
      return entry;
    }
    return this.remember(p, entry);
  }

  /**
   * Where a link's local target leads. A `..` after a name in a target can be read two ways: as text, as
   * Win32 reads a path, or on disk after following the name if it is a link, as the kernel may read a
   * link's target. Both readings are walked when they can differ. The link is refused if either is, and
   * is not followed (`unclear`) if they lead to different places, since the guard cannot tell which one
   * Windows takes. They differ only when a link comes before a `..`.
   */
  private follow(link: string, local: string, depth: number): Inspection | 'unclear' | 'above root' {
    const root = path.isAbsolute(local) ? path.parse(local).root : '';
    const parts = local.slice(root.length).split(path.sep === '\\' ? /[\\/]+/ : /\/+/).filter((part) => part !== '' && part !== '.');
    // A `..` above the drive root is dropped as text; whether Windows drops it too, rather than climbing
    // into the namespace above the drive (`\??\UNC\…`), is not the guard's to guess. No repository needs one.
    const from = path.dirname(link);
    let level = root === '' ? from.slice(path.parse(from).root.length).split(path.sep).filter((part) => part !== '').length : 0;
    for (const part of parts) {
      level += part === '..' ? -1 : 1;
      if (level < 0) return 'above root';
    }
    const asText = this.walkFrom(this.plain(path.resolve(from, local)), false, depth);
    const firstName = parts.findIndex((part) => part !== '..');
    if (asText.hit !== null || firstName === -1 || !parts.includes('..', firstName)) return asText;

    // On disk: walk each run of names from a real place, then step up from where the run really led.
    let current = root === '' ? path.dirname(link) : this.plain(path.resolve(root));
    let onDisk: Inspection = { hit: null, last: 'entry', real: current };
    for (let i = 0; i < parts.length;) {
      if (parts[i] === '..') {
        // At a drive's root, after a link to it: the same `..` above the root that the text check refuses.
        if (path.dirname(current) === current) return 'above root';
        current = path.dirname(current);
        onDisk = { hit: null, last: 'entry', real: current };
        i++;
        continue;
      }
      const end = parts.indexOf('..', i) === -1 ? parts.length : parts.indexOf('..', i);
      onDisk = this.walk(current, parts.slice(i, end), false, depth);
      if (onDisk.hit !== null) return onDisk;
      if (onDisk.real === null) break;
      current = onDisk.real;
      i = end;
    }
    const there = (r: Inspection): string | null => (r.last === 'missing' || r.real === null ? null : this.key(r.real));
    return there(onDisk) === there(asText) ? asText : 'unclear';
  }

  private remember(p: string, entry: Entry): Entry {
    // A refusal for running out of a budget belongs to the walk that ran out, not to the entry.
    if (entry.hit === null || !overBudget.has(entry.hit)) this.cache.set(p, entry);
    return entry;
  }
}

/** The root to guard: the nearest folder at or above `cwd` that holds `.git`, else `cwd`. */
export function guardRoot(cwd: string, exists: (p: string) => boolean): string {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (exists(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return path.resolve(cwd);
  }
}

/** The roots to guard: `guardRoot`, and its real paths, which Charter also uses (from git, realpath). */
export function guardRoots(cwd: string, exists: (p: string) => boolean, realpaths: Array<(p: string) => string>): string[] {
  const root = guardRoot(cwd, exists);
  const roots = [root];
  for (const realpath of realpaths) {
    try {
      roots.push(realpath(root));
    } catch {
      // No real path: the logical one is guarded.
    }
  }
  return roots;
}

/** What `findInTree` reads. */
export interface TreeOps {
  /** The names of the folders and links in a folder. May throw. */
  folders(p: string): string[];
  /** Which folder `p` is, however it is spelled (device and file ID); null if unknown. May throw. */
  identity(p: string): string | null;
}

/**
 * The first refused entry in a folder's tree, links to local folders followed (as `cp` and a recursive
 * `readdir` follow them). Each folder is read once, known by its identity rather than its spelling, so
 * links to the same folder by different spellings (`..\TREE`, `..\tree`) cannot make the walk grow.
 */
export function findInTree(start: string, check: NetworkLinkCheck, ops: TreeOps): { at: string; hit: NetworkLink } | null {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const at = stack.pop() as string;
    const { hit, real } = check.inspect(at);
    if (hit) return { at: hit.link, hit };
    if (real === null) continue;
    let names: string[];
    try {
      const id = ops.identity(real) ?? `path:${real}`;
      if (seen.has(id)) continue;
      seen.add(id);
      names = ops.folders(real);
    } catch {
      continue; // Not a folder, or unreadable: nothing below it to follow.
    }
    for (const name of names) stack.push(path.join(real, name));
  }
  return null;
}

interface Spec {
  /** Argument positions that hold paths. */
  args: number[];
  /** The call acts on a link itself, so only the folders above it are checked. */
  parentOnly?: boolean;
  /** Argument position of a folder whose whole tree is read (cp). */
  tree?: number;
  /** Argument position of options that make the call read the whole tree when `recursive` (readdir, opendir). */
  recursive?: number;
}

/** The fs functions that take paths (sync, callback and promise forms). */
const PATH_FUNCTIONS: Record<string, Spec> = {
  access: { args: [0] }, appendFile: { args: [0] }, chmod: { args: [0] }, chown: { args: [0] },
  copyFile: { args: [0, 1] }, cp: { args: [0, 1], tree: 0 }, exists: { args: [0] }, lchmod: { args: [0], parentOnly: true },
  lchown: { args: [0], parentOnly: true }, link: { args: [0, 1] }, lstat: { args: [0], parentOnly: true },
  lutimes: { args: [0], parentOnly: true }, mkdir: { args: [0] }, mkdtemp: { args: [0] }, mkdtempDisposable: { args: [0] }, open: { args: [0] },
  opendir: { args: [0], recursive: 1 }, readdir: { args: [0], recursive: 1 }, readFile: { args: [0] }, readlink: { args: [0], parentOnly: true },
  realpath: { args: [0] }, rename: { args: [0, 1], parentOnly: true }, rm: { args: [0], parentOnly: true },
  rmdir: { args: [0] }, stat: { args: [0] }, statfs: { args: [0] }, symlink: { args: [1], parentOnly: true },
  truncate: { args: [0] }, unlink: { args: [0], parentOnly: true }, utimes: { args: [0] }, writeFile: { args: [0] },
};
const CHILD_PROCESS_FUNCTIONS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

function pathOf(arg: unknown): string | null {
  if (typeof arg === 'string') return arg;
  if (Buffer.isBuffer(arg)) return arg.toString();
  if (arg instanceof URL) return arg.protocol === 'file:' ? fileURLToPath(arg) : null;
  return null;
}

function isOptions(arg: unknown): arg is Record<string, unknown> {
  return arg !== null && typeof arg === 'object' && !Array.isArray(arg);
}

/** An async iterable whose first step fails, as `fs.promises.watch` on a missing path does. */
function failingIterable(error: Error): AsyncIterableIterator<never> {
  const it: AsyncIterableIterator<never> = {
    next: () => Promise.reject(error),
    return: () => Promise.resolve({ done: true, value: undefined as never }),
    [Symbol.asyncIterator]: () => it,
  };
  return it;
}

const ENOENT_ERRNO = (() => {
  for (const [errno, [name]] of getSystemErrorMap()) if (name === 'ENOENT') return errno;
  return -2;
})();

type AnyFn = ((...args: unknown[]) => unknown) & { native?: AnyFn; [promisify.custom]?: AnyFn };

/**
 * Wraps `fs`, `fs.promises`, `process.chdir` and the `cwd` of `child_process` so that a path inside the
 * repository that leads to a network path is refused. A refused call fails as Node fails for a missing
 * path (`ENOENT`, through the callback or the promise for those forms; `existsSync` returns false and
 * `statSync` with `throwIfNoEntry: false` returns undefined), so commands skip it as they skip a missing
 * file. A program started in a refused folder fails to start, as in a missing one. The first refusal of
 * each entry is explained on stderr. `fs.glob` is refused outright: it walks folders without these
 * wrappers. Does nothing except on Windows, unless `force`. Returns a function that undoes it.
 */
export function installNetworkLinkGuard(options: { cwd?: string; platform?: string; force?: boolean; warn?: (message: string) => void } = {}): () => void {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32' && !options.force) return () => {};
  const win32 = platform === 'win32';
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const { lstatSync, readlinkSync, existsSync, readdirSync, realpathSync } = fs;
  const ops: LinkOps = {
    lstat: (p) => lstatSync(p, { throwIfNoEntry: false }),
    readlink: (p) => readlinkSync(p),
  };
  const roots = guardRoots(options.cwd ?? process.cwd(), (p) => existsSync(p), [(p) => realpathSync.native(p), (p) => realpathSync(p)]);
  const check = new NetworkLinkCheck(roots, ops, { win32 });
  active = check;
  const warned = new Set<string>();
  const warn = options.warn ?? ((message: string) => process.stderr.write(`${message}\n`));

  const refusal = (name: string, p: string, hit: NetworkLink): Error => {
    const shown = check.describe(hit.link);
    const why = hit.reason === 'network'
      ? `${shown} is a symbolic link to a network path (${hit.target})`
      : `${shown} could not be checked for a link to a network path (${hit.target})`;
    // One message per link however it is spelled: this only decides what to print, not what to trust.
    const key = win32 ? hit.link.toLowerCase() : hit.link;
    if (!warned.has(key)) {
      warned.add(key);
      warn(`Warning: ${why}, so Charter does not open it or anything under it. Use a path in the repository.`);
    }
    return Object.assign(new Error(`ENOENT: ${why}, which Charter does not follow, ${name} '${p}'`), {
      code: 'ENOENT', errno: ENOENT_ERRNO, syscall: name, path: p,
    });
  };

  const treeOps: TreeOps = {
    folders: (p) => readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name),
    identity: (p) => {
      const { dev, ino } = lstatSync(p, { bigint: true });
      return ino ? `${dev}:${ino}` : null;
    },
  };
  const treeHit = (start: string) => findInTree(start, check, treeOps);

  /**
   * `p`, and on Windows `p` as Win32 opens it when a call does not pass it through unchanged (the
   * working folder of `chdir` and of programs, `mkdtemp`): trailing dots and spaces are dropped from
   * each name, so `dir.` is `dir`.
   */
  const spellings = (p: string): string[] => {
    if (!win32 || !/[. ](?=[\\/]|$)/.test(p)) return [p];
    const trimmed = path.resolve(p).split(path.sep).map((part) => (/^\.+$/.test(part) ? part : part.replace(/[. ]+$/, '') || part)).join(path.sep);
    return trimmed === path.resolve(p) ? [p] : [p, trimmed];
  };

  const refused = (name: string, args: unknown[], spec: Spec): Error | null => {
    const paths = (i: number): string[] => {
      try {
        const p = pathOf(args[i]);
        return p === null ? [] : spellings(p);
      } catch {
        return []; // An invalid file URL: the real call rejects it.
      }
    };
    for (const i of spec.args) {
      for (const p of paths(i)) {
        const hit = check.find(p, spec.parentOnly);
        if (hit) return refusal(name, p, hit);
      }
    }
    // Calls that read a whole tree follow the links inside it, beyond these wrappers: check it first.
    const opts = spec.recursive === undefined ? undefined : args[spec.recursive];
    const tree = spec.tree ?? (isOptions(opts) && opts.recursive ? spec.args[0] : undefined);
    if (tree !== undefined) {
      for (const p of paths(tree)) {
        const found = treeHit(path.resolve(p));
        if (found) return refusal(name, found.at, found.hit);
      }
    }
    return null;
  };

  /**
   * Replaces `target[name]` with `wrap(original)`, and its `.native` form too. A `util.promisify`
   * form the original carries is kept: as is when it calls the patched function (`fs.exists`), else
   * wrapped too (`exec` and `execFile` call the function they were made for).
   */
  const patch = (target: Record<string, unknown>, name: string, wrap: (original: AnyFn) => AnyFn, promised: 'keep' | 'wrap' = 'keep'): void => {
    const original = target[name] as AnyFn | undefined;
    if (typeof original !== 'function') return;
    originals.push([target, name, original]);
    const wrapped = wrap(original);
    if (typeof original.native === 'function') wrapped.native = wrap(original.native);
    const custom = original[promisify.custom];
    if (typeof custom === 'function') wrapped[promisify.custom] = promised === 'wrap' ? wrap(custom) : custom;
    target[name] = wrapped;
  };
  const fsTarget = fs as unknown as Record<string, unknown>;
  const promisesTarget = fs.promises as unknown as Record<string, unknown>;

  for (const [name, spec] of Object.entries(PATH_FUNCTIONS)) {
    patch(fsTarget, `${name}Sync`, (original) => function (this: unknown, ...args: unknown[]) {
      if (name === 'exists') {
        // Node's existsSync never throws. The check has just read the entry, so answer from that unless
        // it is a link (checked, so safe to follow) or a trusted folder.
        try {
          const p = pathOf(args[0]);
          if (p !== null) {
            const { hit, last } = check.inspect(p, { fresh: true });
            if (hit) {
              refusal('existsSync', p, hit);
              return false;
            }
            if (last === 'missing') return false;
            if (last === 'entry') return true;
            // A link, checked, or a trusted folder: the real call answers.
          }
          return original.apply(this, args);
        } catch {
          return false;
        }
      }
      const error = refused(`${name}Sync`, args, spec);
      if (!error) return original.apply(this, args);
      if ((name === 'stat' || name === 'lstat') && isOptions(args[1]) && args[1].throwIfNoEntry === false) return undefined;
      throw error;
    } as AnyFn);
    patch(fsTarget, name, (original) => function (this: unknown, ...args: unknown[]) {
      const error = refused(name, args, spec);
      if (!error) return original.apply(this, args);
      const callback = args[args.length - 1];
      // Without a callback Node rejects the call before touching the path; so does this.
      if (typeof callback !== 'function') throw error;
      process.nextTick(() => (name === 'exists' ? callback(false) : callback(error)));
      return undefined;
    } as AnyFn);
    patch(promisesTarget, name, (original) => async function (this: unknown, ...args: unknown[]) {
      const error = refused(name, args, spec);
      if (error) throw error;
      return original.apply(this, args);
    } as AnyFn);
  }

  patch(fsTarget, 'openAsBlob', (original) => async function (this: unknown, ...args: unknown[]) {
    const error = refused('openAsBlob', args, { args: [0] });
    if (error) throw error;
    return original.apply(this, args);
  } as AnyFn);
  // A missing file gives a stream that fails once it starts, not a throw.
  patch(fsTarget, 'createReadStream', (original) => function (this: unknown, ...args: unknown[]) {
    const error = refused('open', args, { args: [0] });
    if (!error) return original.apply(this, args);
    const stream = new Readable({ read() {} });
    process.nextTick(() => stream.destroy(error));
    return stream;
  } as AnyFn);
  patch(fsTarget, 'createWriteStream', (original) => function (this: unknown, ...args: unknown[]) {
    const error = refused('open', args, { args: [0] });
    if (!error) return original.apply(this, args);
    const stream = new Writable({ write(_chunk, _encoding, done) { done(); } });
    process.nextTick(() => stream.destroy(error));
    return stream;
  } as AnyFn);
  patch(fsTarget, 'watch', (original) => function (this: unknown, ...args: unknown[]) {
    const error = refused('watch', args, { args: [0] });
    if (error) throw error;
    return original.apply(this, args);
  } as AnyFn);
  // watchFile on a missing file polls without failing; a refused one is never polled.
  patch(fsTarget, 'watchFile', (original) => function (this: unknown, ...args: unknown[]) {
    if (!refused('watchFile', args, { args: [0] })) return original.apply(this, args);
    const watcher: EventEmitter & { ref(): unknown; unref(): unknown } = Object.assign(new EventEmitter(), { ref: () => watcher, unref: () => watcher });
    return watcher;
  } as AnyFn);
  patch(promisesTarget, 'watch', (original) => function (this: unknown, ...args: unknown[]) {
    const error = refused('watch', args, { args: [0] });
    return error ? failingIterable(error) : original.apply(this, args);
  } as AnyFn);

  // glob reads folders with Node's internals, which these wrappers do not see.
  const globError = (): Error => Object.assign(
    new Error('fs.glob is not available in Charter on Windows: it can follow a link to a network path that Charter cannot check. Walk the folder with readdir instead.'),
    { code: 'ERR_CHARTER_GLOB' },
  );
  patch(fsTarget, 'globSync', () => function () {
    throw globError();
  } as AnyFn);
  patch(fsTarget, 'glob', () => function (...args: unknown[]) {
    const callback = args[args.length - 1];
    if (typeof callback !== 'function') throw globError();
    process.nextTick(() => callback(globError()));
  } as AnyFn);
  patch(promisesTarget, 'glob', () => function () {
    return failingIterable(globError());
  } as AnyFn);

  // A program started in a folder that leads to a share would make Windows contact it. Start it in a
  // folder that does not exist instead, so each API fails as it does for a missing `cwd`.
  let missingCount = 0;
  const missingDir = (): string => {
    for (;;) {
      const dir = path.join(roots[0], `.charter-refused-network-link-${process.pid}-${++missingCount}`);
      if (!existsSync(dir)) return dir;
    }
  };
  for (const name of CHILD_PROCESS_FUNCTIONS) {
    patch(childProcess as unknown as Record<string, unknown>, name, (original) => function (this: unknown, ...args: unknown[]) {
      const at = args.findIndex((arg, i) => i > 0 && isOptions(arg));
      if (at !== -1) {
        const opts = args[at] as Record<string, unknown>;
        if (refused(name, [opts.cwd], { args: [0] })) {
          args = [...args];
          args[at] = { ...opts, cwd: missingDir() };
        }
      }
      return original.apply(this, args);
    } as AnyFn, 'wrap');
  }
  patch(process as unknown as Record<string, unknown>, 'chdir', (original) => function (this: unknown, ...args: unknown[]) {
    const error = refused('chdir', args, { args: [0] });
    if (error) throw error;
    return original.apply(this, args);
  } as AnyFn);
  syncBuiltinESMExports();

  return () => {
    for (const [target, name, original] of originals.reverse()) target[name] = original;
    syncBuiltinESMExports();
    if (active === check) active = null;
  };
}

/** The check the installed guard uses, if any. */
let active: NetworkLinkCheck | null = null;

/** Forgets the installed guard's cached answers, so the next call reads the disk again. */
export function refreshNetworkLinkGuard(): void {
  active?.clear();
}

/**
 * Makes every tool, resource and prompt handler registered on `server` start from fresh answers: a long-running
 * `charter serve` must not follow, from its cache, a folder that a `git pull` has just turned into a link.
 */
export function refreshBeforeEachCall<T extends object>(server: T): T {
  const target = server as unknown as Record<string, unknown>;
  // The older `tool`/`resource`/`prompt` forms too: serve registers its resources with `resource`.
  for (const name of ['tool', 'registerTool', 'resource', 'registerResource', 'prompt', 'registerPrompt']) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = function (this: unknown, ...args: unknown[]) {
      const handler = args[args.length - 1];
      if (typeof handler === 'function') {
        args[args.length - 1] = function (this: unknown, ...callArgs: unknown[]) {
          refreshNetworkLinkGuard();
          return handler.apply(this, callArgs);
        };
      }
      return original.apply(this, args);
    };
  }
  return server;
}
