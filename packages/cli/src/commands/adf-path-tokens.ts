/**
 * Path-token derivation for `charter adf context --files`.
 *
 * Splits a file path into its own name tokens
 * (`packages/adf/src/manifest.ts` -> `adf`, `manifest`) so the existing
 * trigger matcher can route modules from what the file is actually called,
 * not only from generic extension and directory signals.
 *
 * Over-triggering is the main risk, so two guards apply:
 * - Each path is first made relative to the repo root, for path tokens and
 *   for the extension/directory signals alike. The directories the checkout
 *   happens to sit in (`C:\Users\...`, `/home/...`, an `api/` or `test/`
 *   folder above the repo) never become keywords, and a path outside the
 *   repo contributes no tokens and no directory signals.
 * - Generic scaffolding segments (packages, src, lib, dist, index, test dirs,
 *   extensions, ...) are dropped.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SAFE_GIT_CONFIG, safeGitEnv } from '../git-safe';

/**
 * Generic path segments that say nothing about the domain of a file.
 * Kept deliberately small: anything listed here can never route a module
 * from a path, so only add words that appear in most repos' layouts.
 * Relativizing to the repo root is the main guard against checkout-root
 * words; the few listed under "checkout roots" are a backstop. Words that
 * are also common domain names (users, projects, workspace, code) are left
 * out on purpose, since `src/users/` is a real signal inside a repo.
 */
export const GENERIC_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  // layout roots
  'packages', 'package', 'apps', 'src', 'lib', 'libs', 'dist', 'build', 'out',
  'bin', 'vendor', 'internal', 'pkg',
  // checkout roots
  'home', 'documents', 'desktop', 'repo', 'repos',
  // entry points
  'index', 'main', 'mod',
  // test scaffolding
  'test', 'tests', 'spec', 'specs', 'e2e', 'fixtures', 'fixture', 'mocks', 'mock',
  // extensions and declaration markers
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'd', 'json', 'md', 'mdx',
  'yml', 'yaml', 'toml', 'txt', 'map',
]);

export interface PathTokenOptions {
  /** Repo root that paths are made relative to. Defaults to `cwd`. */
  root?: string;
  /** Directory relative paths are resolved against. Defaults to `process.cwd()`. */
  cwd?: string;
  /**
   * Directory holding the `.ai/` dir, which manifest METRICS paths are
   * written from. A relative path missing under `cwd` is looked up here
   * before the repo root. Defaults to `root`.
   */
  project?: string;
}

const WIN_DRIVE = /^[a-zA-Z]:([\\/]|$)/;
const MSYS_DRIVE = /^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)/;

/**
 * On Windows, the Windows spelling of a Git Bash / MSYS (`/c/Users/...`) or
 * Cygwin (`/cygdrive/c/Users/...`) drive path: `C:\Users\...`. Any other
 * path, and every path on other platforms, is returned unchanged.
 */
export function fromMsysPath(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return p;
  const m = MSYS_DRIVE.exec(p);
  if (!m) return p;
  return `${m[1].toUpperCase()}:\\${p.slice(m[0].length).split('/').filter(Boolean).join('\\')}`;
}

/** The directory holding the `.ai/` dir: `aiDir` resolved against `cwd`, then its parent. */
export function aiParentDir(aiDir: string, cwd: string = process.cwd()): string {
  return path.dirname(path.resolve(cwd, aiDir));
}

function isWindowsStyle(p: string): boolean {
  return WIN_DRIVE.test(p) || p.includes('\\');
}

/**
 * Resolve symlinks and junctions so a checkout
 * reached through a link compares equal to the real path git reports. A path
 * that does not exist keeps its missing tail on top of its deepest existing
 * ancestor's real path.
 */
function canonicalPath(p: string): string {
  const abs = path.resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch {
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {
        const parent = path.dirname(cur);
        if (parent === cur) return abs;
        tail.unshift(path.basename(cur));
        cur = parent;
      }
    }
  }
}

/**
 * Make one file path relative to the repo root, with `/` separators.
 * Returns null when the path lies outside the root (it then contributes no
 * tokens or directory signals). Handles Windows drive letters, backslashes,
 * `./`, `../`, Git Bash / MSYS drive paths on Windows (`/c/Users/...`), and
 * roots reached through a symlink or junction.
 *
 * A relative path is resolved against `cwd`. When no such file exists there,
 * it is looked up under `project` (the directory holding `.ai/`, which
 * METRICS paths are written from), then under the root (a repo-relative
 * path passed from a subdirectory), and the first base it exists under is
 * used. A file that does not exist yet is read from the first of those bases
 * that holds its first segment when `cwd` does not
 * (`packages/adf/src/new-file.ts` from `packages/cli`); it may also be a new
 * file under `cwd`, which `relativizeFileReadings` reports as a second
 * reading. When `cwd` itself is outside the root, a path that resolves from
 * it into the root (from a directory above the repo) is read that way;
 * otherwise `cwd` is ignored: the path is read from `project`, else the
 * root, where it (or its first segment) exists, and from `project` otherwise
 * (unless it climbs out with `../`).
 */
export function relativizeFilePath(filePath: string, root: string, cwd: string = root, project: string = root): string | null {
  return relativizeFileReadings(filePath, root, cwd, project)[0] ?? null;
}

/**
 * Every repo-relative reading of `filePath`; empty when it lies outside the
 * root. Normally one: what `relativizeFilePath` returns. A file that exists
 * nowhere yet, whose first segment exists under the `.ai/` parent or the
 * root but not under `cwd`, has two: the repo-relative reading first (used
 * for labels, contract, tests and freshness), then the cwd-relative one.
 * Routing and ceilings use both (#460), so the ambiguity can only add
 * modules to the answer, never drop one.
 */
export function relativizeFileReadings(filePath: string, root: string, cwd: string = root, project: string = root): string[] {
  filePath = fromMsysPath(filePath);
  const flavor = isWindowsStyle(filePath) || isWindowsStyle(root) || isWindowsStyle(cwd) ? path.win32 : path.posix;
  // Only touch the filesystem when the paths are in this host's own format.
  const native = (flavor === path.win32) === (process.platform === 'win32');
  const inside = (rel: string): boolean =>
    rel !== '' && rel !== '.' && rel !== '..' &&
    !rel.startsWith('../') && !rel.startsWith('..\\') && !flavor.isAbsolute(rel);
  /** `abs` relative to the root: '' for the root itself, null when outside. */
  const fromRoot = (abs: string): string | null => {
    const rel = flavor.relative(root, abs);
    if (rel === '' || inside(rel)) return rel;
    if (!native) return null;
    const real = path.relative(canonicalPath(root), canonicalPath(abs));
    return real === '' || inside(real) ? real : null;
  };
  const clean = (rel: string | null): string | null =>
    rel === null || !inside(rel) ? null : rel.split(/[\\/]+/).filter(s => s && s !== '.').join('/');
  const list = (...rels: Array<string | null>): string[] =>
    [...new Set(rels.filter((r): r is string => r !== null))];

  if (flavor.isAbsolute(filePath)) return list(clean(fromRoot(filePath)));

  const bases = [...new Set([project, root])];
  const under = (base: string): string => flavor.resolve(base, filePath);
  const first = filePath.split(/[\\/]+/).find(s => s && s !== '.');
  const startsAt = (base: string): boolean => first !== undefined && first !== '..' && fs.existsSync(flavor.resolve(base, first));

  const fromCwd = flavor.resolve(cwd, filePath);
  if (fromRoot(cwd) === null) {
    // From a cwd above the root, a path that reaches into it means that file.
    const rel = clean(fromRoot(fromCwd));
    if (rel !== null) return [rel];
    // A path that resolves outside the repo from a cwd outside it (an MCP
    // server started elsewhere) says nothing about which file is meant, even
    // when that cwd holds the same path (#460): read it from the `.ai/`
    // parent, else the root, where it exists or where its first segment
    // does; otherwise from the `.ai/` parent.
    const base = (native ? bases.find(b => fs.existsSync(under(b))) ?? bases.find(startsAt) : undefined) ?? project;
    return list(clean(fromRoot(under(base))));
  }

  if (native && !fs.existsSync(fromCwd)) {
    const existing = bases.find(b => fs.existsSync(under(b)));
    if (existing !== undefined) {
      const rel = clean(fromRoot(under(existing)));
      if (rel !== null) return [rel];
    }
    const holdsFirst = (base: string): boolean => startsAt(base) && !fs.existsSync(flavor.resolve(cwd, first ?? ''));
    const guess = existing === undefined ? bases.find(holdsFirst) : undefined;
    if (guess !== undefined) {
      // A new file: repo-relative is likelier, but a new file under cwd is possible too.
      const rel = clean(fromRoot(under(guess)));
      if (rel !== null) return list(rel, clean(fromRoot(fromCwd)));
    }
  }
  // From a cwd inside the root, a path that resolves outside it is a real escape.
  return list(clean(fromRoot(fromCwd)));
}

/**
 * Absolute path of a file under `root`, spelled from `root` plus the on-disk
 * casing below it, so `c:/repo/X.ts`, `C:\repo\x.ts` and `x.ts` all map to the
 * key a directory walk of `root` produced. Null when the path is outside the
 * root. Uses `relativizeFilePath`, so the same inputs are accepted (#467).
 */
export function canonicalRepoFile(filePath: string, root: string, cwd: string = root, project: string = root): string | null {
  const rel = relativizeFilePath(filePath, root, cwd, project);
  if (rel === null) return null;
  const abs = path.join(root, rel);
  try {
    const real = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(abs));
    if (real && !real.startsWith('..') && !path.isAbsolute(real)) return path.join(root, real);
  } catch {
    // Missing file: keep the spelling as given below the root.
  }
  return abs;
}


const rootCache = new Map<string, string>();

/**
 * The repo root for path relativizing: `git rev-parse --show-toplevel` run
 * from the directory that holds the `.ai/` dir, falling back to that
 * directory itself. Memoized per directory, so git is spawned at most once
 * per `.ai/` location in a process (including a long-running `charter serve`).
 */
export function resolvePathTokenRoot(aiDir: string, cwd: string = process.cwd()): string {
  const aiParent = aiParentDir(aiDir, cwd);
  const cached = rootCache.get(aiParent);
  if (cached !== undefined) return cached;
  let root = aiParent;
  try {
    const top = execFileSync('git', [...SAFE_GIT_CONFIG, 'rev-parse', '--show-toplevel'], {
      cwd: aiParent,
      env: safeGitEnv(),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    if (top) root = path.resolve(top);
  } catch {
    // Not a git checkout (or git is missing): the .ai/ dir's parent is the root.
  }
  rootCache.set(aiParent, root);
  return root;
}

/** Test hook: forget memoized repo roots. */
export function clearPathTokenRootCache(): void {
  rootCache.clear();
}

/** Split one path segment into lowercase word tokens (kebab, snake, dot, camelCase). */
function splitSegment(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .map(t => t.toLowerCase())
    .filter(t => t.length > 1 && !/^\d+$/.test(t));
}

/** Path tokens from already repo-relative paths; null entries are skipped. */
export function tokensFromRelativePaths(relPaths: Array<string | null>): string[] {
  const tokens: string[] = [];
  for (const rel of relPaths) {
    if (rel === null) continue;
    for (const segment of rel.split('/')) {
      if (segment === 'node_modules') continue;
      for (const token of splitSegment(segment)) {
        if (!GENERIC_PATH_SEGMENTS.has(token)) tokens.push(token);
      }
    }
  }
  return [...new Set(tokens)];
}

/**
 * Derive routing tokens from the file paths' own segments, after making each
 * path relative to the repo root (see `relativizeFileReadings`: a path with
 * two readings contributes the tokens of both).
 * Returns deduplicated lowercase tokens with generic segments removed.
 */
export function filePathToTokens(filePaths: string[], options: PathTokenOptions = {}): string[] {
  return tokensFromRelativePaths(fileReadings(filePaths, options).flat());
}

/**
 * Extract keywords from file paths using extension and directory signals.
 * Maps file system structure to domain keywords for module resolution.
 * Callers pass repo-relative paths (see `filePathRoutingKeywords`) so the
 * directories above the checkout never produce signals.
 */
export function filePathToKeywords(filePaths: string[]): string[] {
  const keywords: string[] = [];
  for (const fp of filePaths) {
    const ext = path.extname(fp).slice(1).toLowerCase();
    const dir = path.dirname(fp).toLowerCase();

    // Extension signals
    if (['tsx', 'jsx'].includes(ext)) keywords.push('react', 'ui', 'frontend');
    if (['css', 'scss', 'sass', 'less'].includes(ext)) keywords.push('css', 'ui', 'frontend');
    if (['prisma'].includes(ext)) keywords.push('db', 'backend');
    if (['sql'].includes(ext)) keywords.push('db', 'migration');
    if (ext === 'toml' && fp.includes('wrangler')) keywords.push('deploy', 'cloudflare');

    // Directory signals
    if (/\b(component|ui|widget|page|layout|view)\b/.test(dir)) keywords.push('frontend', 'ui');
    if (/\b(api|server|handler|route|middleware|controller)\b/.test(dir)) keywords.push('api', 'backend');
    if (/\b(test|spec|__tests__|e2e)\b/.test(dir)) keywords.push('test', 'qa');
    if (/\b(deploy|infra|docker|ci|\.github)\b/.test(dir)) keywords.push('deploy', 'infra');
    if (/\b(auth|session|permission)\b/.test(dir)) keywords.push('auth', 'security');
  }
  return [...new Set(keywords)];
}

/**
 * Every routing keyword `--files` contributes: extension and directory
 * signals plus path tokens, all taken from the repo-relative path. A path
 * outside the repo keeps only its extension signals (its file name alone).
 * A path with two readings (`relativizeFileReadings`) routes on both. Each
 * path is relativized once.
 */
export function filePathRoutingKeywords(filePaths: string[], options: PathTokenOptions = {}): string[] {
  const readings = fileReadings(filePaths, options);
  const relPaths = readings.flat();
  const forSignals = readings.flatMap((rels, i) => rels.length > 0 ? rels : [filePaths[i].split(/[\\/]+/).pop() ?? '']);
  return [...new Set([...filePathToKeywords(forSignals), ...tokensFromRelativePaths(relPaths)])];
}

/** `relativizeFileReadings` over a list: `cwd` defaults to `process.cwd()`, `root` to `cwd`, `project` to `root`. */
function fileReadings(filePaths: string[], options: PathTokenOptions): string[][] {
  const cwd = options.cwd ?? process.cwd();
  const root = options.root ?? cwd;
  return filePaths.map(fp => relativizeFileReadings(fp, root, cwd, options.project ?? root));
}

/**
 * All routing keywords for `--files` (CLI) and `files` (MCP), so both
 * transports resolve the same modules. Resolves the repo root from the
 * `.ai/` dir (memoized) unless the caller already has it.
 */
export function fileRoutingKeywords(
  filePaths: string[],
  aiDir: string,
  cwd: string = process.cwd(),
  root: string = resolvePathTokenRoot(aiDir, cwd),
): string[] {
  return filePathRoutingKeywords(filePaths, { root, cwd, project: aiParentDir(aiDir, cwd) });
}
