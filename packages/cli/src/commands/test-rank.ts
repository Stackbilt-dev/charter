/**
 * First-test ranking (#444): "what should I run first?" for a seed file.
 *
 * Import distance answers that badly: a re-export barrel makes dozens of
 * tests look equally close, and a test that exercises the seed's code
 * through a re-export (`bundler.test.ts` importing `resolveModules` from
 * `../bundler`, which re-exports it from `./manifest`) looks further away
 * than a test that imports the seed but never touches the code in question.
 *
 * Ranking, strongest evidence first:
 *   1. symbol     - the test imports one of the seed's exported symbols, by
 *                   name, from a module that reaches the seed (or from the
 *                   seed's own package name). Ordered by reference count.
 *   2. import     - the test imports the seed directly but none of its
 *                   exported symbols by name.
 *   3. transitive - the test reaches the seed only through other modules.
 *                   Capped; the rest are collapsed into a count.
 * When there is no direct evidence (tiers 1-2), `unknown` says so instead of
 * passing transitive candidates off as an answer.
 *
 * Pure and local: regex scanning over the files on disk, reusing the
 * @stackbilt/blast import graph. No network, no type checker.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildGraph, resolveSpecifier, DEFAULT_MAX_DEPTH } from '@stackbilt/blast';
import type { DependencyGraph } from '@stackbilt/blast';
import { canonicalRepoFile } from './adf-path-tokens';
import { quoteArg, shownPath } from './shell-quote';

export type FirstTestTier = 'seed' | 'symbol' | 'import' | 'transitive';

export interface FirstTestCandidate {
  /** repo-relative path, forward slashes */
  file: string;
  /** 1-based position in the ranking */
  rank: number;
  tier: FirstTestTier;
  /** human-readable evidence, e.g. "calls parseManifest (16), resolveModules (7)" */
  reason: string;
  /** per-symbol reference counts (symbol tier only) */
  refs?: Record<string, number>;
  /** import distance from the seed (1 = imports it directly) */
  depth: number | null;
  /**
   * Ready-to-run command, the file double-quoted when it has a space; null when
   * the file name cannot be put in a command that every shell reads alike.
   */
  command: string | null;
  /** set only when `command` is null: why no command is given */
  commandNote?: string;
}

export interface FirstTestRanking {
  /** repo-relative seed paths */
  seeds: string[];
  /** exported symbols the ranking searched for */
  symbols: string[];
  candidates: FirstTestCandidate[];
  /** transitive candidates beyond the cap, collapsed */
  collapsed: { count: number; maxDepth: number; note: string } | null;
  /** set when direct evidence ran out; null when there is a direct answer */
  unknown: string | null;
}

export interface RankFirstTestsOptions {
  /** restrict symbol evidence to these exported names */
  symbols?: string[];
  /** reuse a prebuilt graph of `root` (skips the scan) */
  graph?: DependencyGraph;
  /** max import distance for transitive candidates (default: blast's 3) */
  maxDepth?: number;
  /** transitive candidates listed before collapsing (default: 3) */
  transitiveCap?: number;
}

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
// Matches what test runners collect (`*.test.ts`, `*.spec.js`, ...); a plain
// helper or fixture inside `__tests__/` is not itself a runnable test.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const DEFAULT_TRANSITIVE_CAP = 3;
// Reach used to validate symbol evidence: a test importing the symbol from a
// module this many hops above the seed still counts as calling the seed's code.
const SYMBOL_REACH = 8;

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

/** True for a file the import graph can contain (by extension). */
export function isGraphSource(file: string): boolean {
  return EXTENSIONS.includes(path.extname(file));
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

/** Exported value/type names declared or re-exported by name in `source`. */
export function extractExportedSymbols(source: string): string[] {
  const src = stripComments(source);
  const out = new Set<string>();
  const decl =
    /\bexport\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g;
  for (const m of src.matchAll(decl)) out.add(m[1]);
  for (const m of src.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default') out.add(name);
    }
  }
  return [...out];
}

interface ImportBinding {
  specifier: string;
  /** exported name -> local name */
  named: Map<string, string>;
  namespace: string | null;
}

function extractImportBindings(src: string): ImportBinding[] {
  const out: ImportBinding[] = [];
  const re = /\bimport\s+(?:type\s+)?([\w$\s,{}*]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) {
    const clause = m[1];
    const named = new Map<string, string>();
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const [imported, local] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).map((s) => s.trim());
        if (imported) named.set(imported, local || imported);
      }
    }
    const ns = clause.match(/\*\s*as\s+([\w$]+)/);
    out.push({ specifier: m[2], named, namespace: ns ? ns[1] : null });
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countRefs(src: string, token: string): { count: number; called: boolean } {
  const re = new RegExp(`(?<![\\w$])${escapeRe(token)}(?![\\w$])(\\s*\\()?`, 'g');
  let count = 0;
  let called = false;
  for (const m of src.matchAll(re)) {
    count++;
    if (m[1]) called = true;
  }
  return { count, called };
}

function findPackage(file: string, root: string): { name: string; dir: string } | null {
  let dir = path.dirname(file);
  while (dir.startsWith(root)) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        const name = (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { name?: string }).name;
        return name ? { name, dir } : null;
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Reverse BFS: file -> import distance from the nearest seed (seeds = 0). */
function reverseDepths(graph: DependencyGraph, seeds: string[], limit: number): Map<string, number> {
  const depth = new Map<string, number>(seeds.map((s) => [s, 0]));
  let frontier = seeds;
  for (let d = 1; d <= limit && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const f of frontier) {
      for (const importer of graph.importedBy.get(f) ?? []) {
        if (depth.has(importer)) continue;
        depth.set(importer, d);
        next.push(importer);
      }
    }
    frontier = next;
  }
  return depth;
}

function toRel(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

/** Why a test has no command, as text answers say it after the reason. */
export const NO_COMMAND = 'its file name has characters some shells or the test runner read specially';
/** The same as a candidate's `commandNote`. */
const NO_COMMAND_NOTE = 'Not shown as a command: the file name has characters some shells or the test runner read specially.';

/**
 * The command that runs `relFile`, or null when no command can run it the
 * same way in bash, PowerShell and cmd (#448). A path of safe characters is
 * printed as is, and one with a space is double-quoted. Any other name (a
 * curly quote, `&`, `%`, `$`, a line break, ...) gets no command, and nor
 * does one starting with `-`, which vitest would read as an option.
 */
export function firstTestCommand(relFile: string): string | null {
  const q = quoteArg(relFile);
  return q.posixOnly || relFile.startsWith('-') ? null : `pnpm exec vitest run ${q.text}`;
}

/**
 * Rank the test files to run first for a change to `files`.
 * `files` may be absolute or relative to `root`.
 */
export function rankFirstTests(root: string, files: string[], opts: RankFirstTestsOptions = {}): FirstTestRanking {
  const absRoot = path.resolve(root);
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const cap = opts.transitiveCap ?? DEFAULT_TRANSITIVE_CAP;
  // Seeds must match the graph's keys exactly: `path.resolve` keeps a
  // lowercase drive letter or other casing, the directory walk does not (#467).
  const seeds = files
    .map((f) => canonicalRepoFile(f, absRoot) ?? path.resolve(absRoot, f))
    .filter((f) => fs.existsSync(f));
  const seedsRel = seeds.map((s) => toRel(absRoot, s));

  if (seeds.length === 0) {
    return { seeds: files, symbols: [], candidates: [], collapsed: null, unknown: 'seed file not found' };
  }
  // A seed the import graph cannot contain (YAML, Markdown, ...) has no
  // import evidence; say so without paying for the repo scan.
  if (!seeds.some(isGraphSource)) {
    return { seeds: seedsRel, symbols: [], candidates: [], collapsed: null, unknown: 'not a source file the import graph covers' };
  }
  const graph = opts.graph ?? buildGraph(absRoot);

  const exported = new Set<string>();
  for (const seed of seeds) {
    try {
      for (const s of extractExportedSymbols(fs.readFileSync(seed, 'utf8'))) exported.add(s);
    } catch {
      /* unreadable seed: no symbol evidence */
    }
  }
  const symbols = opts.symbols ? opts.symbols.filter((s) => exported.has(s)) : [...exported];
  const depths = reverseDepths(graph, seeds, Math.max(maxDepth, SYMBOL_REACH));

  // Bare-specifier imports of the seed's own package count when the package
  // entry reaches the seed (e.g. `import { resolveModules } from '@stackbilt/adf'`).
  const pkgEntries = new Map<string, number>();
  for (const seed of seeds) {
    const pkg = findPackage(seed, absRoot);
    if (!pkg) continue;
    const entry = resolveSpecifier(pkg.dir, seed, absRoot, EXTENSIONS, {});
    const d = entry ? depths.get(entry) : undefined;
    if (d !== undefined) pkgEntries.set(pkg.name, d);
  }
  const bareDepth = (spec: string): number | undefined => {
    for (const [name, d] of pkgEntries) {
      if (spec === name || spec.startsWith(name + '/')) return d;
    }
    return undefined;
  };

  type Scored = { abs: string; tier: FirstTestTier; depth: number | null; total: number; refs: Record<string, number>; called: Set<string> };
  const scored: Scored[] = [];
  for (const file of graph.imports.keys()) {
    if (!isTestFile(file)) continue;
    const graphDepth = depths.get(file);
    if (seeds.includes(file)) {
      scored.push({ abs: file, tier: 'seed', depth: 0, total: 0, refs: {}, called: new Set() });
      continue;
    }
    let src: string | null = null;
    let viaPackage: number | undefined;
    if (graphDepth === undefined && pkgEntries.size > 0) {
      try {
        src = stripComments(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      if (!extractImportBindings(src).some((b) => bareDepth(b.specifier) !== undefined)) continue;
    } else if (graphDepth === undefined) {
      continue;
    }
    if (src === null) {
      try {
        src = stripComments(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
    }

    const refs: Record<string, number> = {};
    const called = new Set<string>();
    let total = 0;
    for (const binding of extractImportBindings(src)) {
      const resolved = resolveSpecifier(binding.specifier, file, absRoot, EXTENSIONS, {});
      let d = resolved ? depths.get(resolved) : undefined;
      if (d === undefined && !resolved) {
        d = bareDepth(binding.specifier);
        if (d !== undefined) viaPackage = Math.min(viaPackage ?? Infinity, d + 1);
      }
      if (d === undefined) continue;
      for (const sym of symbols) {
        const tokens: string[] = [];
        const local = binding.named.get(sym);
        if (local) tokens.push(local);
        if (binding.namespace) tokens.push(`${binding.namespace}.${sym}`);
        for (const token of tokens) {
          const { count, called: isCall } = countRefs(src, token);
          if (count === 0) continue;
          refs[sym] = (refs[sym] ?? 0) + count;
          total += count;
          if (isCall) called.add(sym);
        }
      }
    }
    const depth = graphDepth ?? viaPackage ?? null;
    if (total > 0) scored.push({ abs: file, tier: 'symbol', depth, total, refs, called });
    else if (depth === 1) scored.push({ abs: file, tier: 'import', depth, total, refs, called });
    else if (depth !== null && depth <= maxDepth) scored.push({ abs: file, tier: 'transitive', depth, total, refs, called });
  }

  const tierOrder: Record<FirstTestTier, number> = { seed: 0, symbol: 1, import: 2, transitive: 3 };
  const relOf = (s: Scored) => toRel(absRoot, s.abs);
  scored.sort(
    (a, b) =>
      tierOrder[a.tier] - tierOrder[b.tier] ||
      b.total - a.total ||
      (a.depth ?? Infinity) - (b.depth ?? Infinity) ||
      (relOf(a) < relOf(b) ? -1 : relOf(a) > relOf(b) ? 1 : 0),
  );

  const transitive = scored.filter((s) => s.tier === 'transitive');
  const shown = scored.filter((s) => s.tier !== 'transitive').concat(transitive.slice(0, cap));
  const hidden = transitive.slice(cap);
  // Shown, not raw: a file name with shell syntax or a bidi override must not land after a command.
  const seedLabel = seedsRel.length === 1 ? shownPath(path.posix.basename(seedsRel[0])) : 'the seed files';

  const candidates = shown.map((s, i): FirstTestCandidate => {
    const file = relOf(s);
    let reason: string;
    if (s.tier === 'seed') reason = 'is the changed test file';
    else if (s.tier === 'symbol') {
      const parts = Object.entries(s.refs)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .map(([sym, n]) => `${shownPath(sym)} (${n})`);
      reason = `${s.called.size > 0 ? 'calls' : 'references'} ${parts.join(', ')}`;
    } else if (s.tier === 'import') reason = `imports ${seedLabel} directly but none of its exported symbols`;
    else reason = `reaches ${seedLabel} only transitively (depth ${s.depth})`;
    const c: FirstTestCandidate = { file, rank: i + 1, tier: s.tier, reason, depth: s.depth, command: firstTestCommand(file) };
    if (s.tier === 'symbol') c.refs = s.refs;
    if (c.command === null) c.commandNote = NO_COMMAND_NOTE;
    return c;
  });

  const collapsed =
    hidden.length > 0
      ? {
          count: hidden.length,
          maxDepth,
          note: `${hidden.length} more transitive candidate${hidden.length === 1 ? '' : 's'} at depth <= ${maxDepth}; expand on request`,
        }
      : null;

  const direct = scored.some((s) => s.tier !== 'transitive');
  const unknown = direct
    ? null
    : transitive.length > 0
      ? `no test references or imports ${seedLabel} directly; only transitive candidates`
      : `no test references or imports ${seedLabel}; evidence ran out`;

  return { seeds: seedsRel, symbols, candidates, collapsed, unknown };
}
