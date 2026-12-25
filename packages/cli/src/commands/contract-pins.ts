/**
 * Contract-pin detection (#445): is a file's behaviour pinned by a contract test?
 *
 * core.adf treats JSON output, exit codes and generated artifact conventions as
 * semver-governed contracts. This module tells an agent, before it edits, that a
 * file sits behind one, using only evidence found in the repo:
 *
 * - Convention: a repo has a contract-test convention when it has test files
 *   (`*.test.*` / `*.spec.*`) whose name or directory contains `contract`.
 *   Without one, every file is `pinned: 'unknown'` -- never a guess.
 * - Evidence that a contract test exercises a file:
 *   - `import`: the test imports the file with a value import (`import type`
 *     does not count) through a relative specifier that resolves to it.
 *   - `cli`: the file is a command implementation (`commands/<words>.ts`, e.g.
 *     `adf-evidence.ts` -> `adf evidence`) and the test runs that command
 *     through the CLI binary (`[CLI_BIN, 'adf', 'evidence', ...]` or a
 *     `charter adf evidence` / `bin.js adf evidence` string).
 * - Surfaces come from what the pinning tests assert: exit codes, and parsed
 *   `--format json` output.
 *
 * Local-first: reads the file list from `git ls-files` (or a bounded walk when
 * the root is not a git work tree) and only the contract test files' text.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SAFE_GIT_CONFIG, safeGitEnv } from '../git-safe';

export type PinnedState = true | false | 'unknown';

export type PinEvidenceKind = 'import' | 'cli';

export interface PinEvidence {
  test: string;
  kind: PinEvidenceKind;
  /** The import specifier or the CLI command words that matched. */
  detail: string;
}

export interface ContractPin {
  /** Repo-relative path (forward slashes) when inside the root; otherwise as given. */
  file: string;
  pinned: PinnedState;
  /** Contract test files that pin this file, repo-relative. */
  by: string[];
  /** Contract surfaces those tests assert, e.g. "exit codes", "--format json". */
  surfaces: string[];
  guidance: string;
  evidence: PinEvidence[];
}

export const CONTRACT_GUIDANCE = {
  pinned: 'breaking = major + migration note; additive = minor',
  notPinned: 'no contract test pins this file; JSON output and exit codes it affects are still semver-governed (core.adf)',
  unknown: 'no contract-test convention (*contract* test files) in this repo, so whether this file is pinned is unknown',
  outsideRoot: 'file is outside the repo root, so whether it is pinned is unknown',
} as const;

const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.claude', '.turbo', '.next']);
const RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const MAX_WALK_FILES = 50_000;

function toPosix(p: string): string {
  return p.split(path.sep).join('/').replace(/\\/g, '/');
}

function samePath(a: string, b: string): boolean {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** True when a repo-relative path is a test file under the `*contract*` convention. */
export function isContractTestPath(relPath: string): boolean {
  const posix = toPosix(relPath);
  if (!TEST_FILE_RE.test(posix)) return false;
  const segments = posix.split('/');
  if (segments.some(s => SKIP_DIRS.has(s))) return false;
  return /contract/i.test(posix);
}

/** Repo-relative paths (`/` separators) of the files git tracks or would track; a bounded walk outside a git work tree. */
export function listRepoFiles(root: string): string[] {
  try {
    const out = execFileSync('git', [...SAFE_GIT_CONFIG, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      env: safeGitEnv(),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
    // Nested repos show up as `dir/`; they are not files of this repo.
    return out.split('\0').filter(f => f && !f.endsWith('/'));
  } catch {
    return walk(root);
  }
}

function walk(root: string): string[] {
  const files: string[] = [];
  const stack = [''];
  while (stack.length > 0 && files.length < MAX_WALK_FILES) {
    const rel = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(childRel);
      } else if (e.isFile()) {
        files.push(childRel);
      }
    }
  }
  return files;
}

/** Repo-relative contract test files under the `*contract*` convention, sorted. */
export function findContractTests(root: string, repoFiles: readonly string[] = listRepoFiles(root)): string[] {
  return repoFiles.filter(isContractTestPath).map(toPosix).sort();
}

interface ImportRef {
  specifier: string;
  typeOnly: boolean;
}

/** Static/dynamic imports, re-exports and requires in a source text. */
export function extractImports(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  // The clause is spelled out (default, `* as ns`, `{ ... }`, or default plus
  // one of those) so it cannot run past its own statement: in code without
  // semicolons, `export type Foo = {...}` must not swallow the next import (#467).
  const named = String.raw`\{[^{}'"\x60;]*\}`;
  const ns = String.raw`\*(?:\s*as\s+[\w$]+)?`;
  const clause = String.raw`(?:${named}|${ns}|[\w$]+(?:\s*,\s*(?:${named}|${ns}))?)`;
  const fromRe = new RegExp(String.raw`\b(import|export)\s+(type\s+)?(?:${clause}\s*from\s*)?['"]([^'"]+)['"]`, 'g');
  for (const m of source.matchAll(fromRe)) {
    refs.push({ specifier: m[3], typeOnly: Boolean(m[2]) });
  }
  const callRe = /\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of source.matchAll(callRe)) {
    refs.push({ specifier: m[1], typeOnly: false });
  }
  return refs;
}

/** Resolve a relative import specifier from `fromFile` to an existing file, or null. */
export function resolveRelativeImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base];
  // TS ESM style: `./x.js` written for `./x.ts`.
  const jsExt = /\.(m|c)?js$/.exec(base);
  if (jsExt) {
    const stem = base.slice(0, -jsExt[0].length);
    candidates.push(`${stem}.${jsExt[1] ?? ''}ts`, `${stem}.tsx`);
  }
  for (const ext of RESOLVE_EXTS) candidates.push(base + ext);
  for (const ext of RESOLVE_EXTS) candidates.push(path.join(base, `index${ext}`));
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * CLI command words for a command implementation file, or null when the file
 * is not under a `commands/` directory. `commands/adf-evidence.ts` -> ['adf', 'evidence'].
 */
export function commandWordsFor(relPath: string): string[] | null {
  const posix = toPosix(relPath);
  const segments = posix.split('/');
  if (segments.length < 2 || segments[segments.length - 2] !== 'commands') return null;
  const base = segments[segments.length - 1];
  if (TEST_FILE_RE.test(base)) return null;
  const m = /^([a-z][a-z0-9-]*)\.[cm]?[jt]sx?$/.exec(base);
  if (!m) return null;
  return m[1].split('-').filter(Boolean);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Does the test text run `words` through the CLI binary? */
export function invokesCliCommand(source: string, words: string[]): boolean {
  if (words.length === 0) return false;
  const q = `['"\`]`;
  const args = words.map(w => `${q}${escapeRegExp(w)}${q}`).join('\\s*,\\s*');
  // Argument array whose first element references the CLI binary.
  const arrayRe = new RegExp(`(?:\\b[A-Z_]*BIN[A-Z_]*\\b|bin\\.js${q})\\s*,\\s*${args}\\s*[,\\]]`);
  if (arrayRe.test(source)) return true;
  // Shell-style command string passed straight to an exec/spawn call. A string
  // that merely mentions `charter <cmd>` (e.g. an expected hint) is not a run.
  const stringRe = new RegExp(
    `\\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa)\\s*\\(\\s*${q}(?:[^'"\`]*?[\\s/])?` +
    `(?:charter|bin\\.js)\\s+${words.map(escapeRegExp).join('\\s+')}(?![\\w-])`,
  );
  return stringRe.test(source);
}

/** Contract surfaces a test asserts, from its text. */
export function detectSurfaces(source: string): string[] {
  const surfaces: string[] = [];
  const exitCodes =
    /\bEXIT_CODE\.[A-Z_]+/.test(source) ||
    /expect\(\s*[\w.]*(?:exitCode|\.status|exit_code)\s*\)/.test(source) ||
    /toHaveProperty\(\s*['"](?:exitCode|status)['"]/.test(source);
  if (exitCodes) surfaces.push('exit codes');
  const jsonFormat =
    /format\s*:\s*['"]json['"]/.test(source) ||
    /['"]--format['"]\s*,\s*['"]json['"]/.test(source) ||
    /--format[ =]json/.test(source) ||
    /['"]--json['"]/.test(source);
  if (jsonFormat && /JSON\.parse\(/.test(source)) surfaces.push('--format json');
  return surfaces;
}

interface ContractTest {
  rel: string;
  abs: string;
  source: string;
  imports: string[]; // absolute resolved value-import targets
  importSpecs: Map<string, string>; // resolved abs -> specifier
  surfaces: string[];
}

function loadContractTests(root: string, rels: string[]): ContractTest[] {
  const tests: ContractTest[] = [];
  for (const rel of rels) {
    const abs = path.join(root, rel);
    let source: string;
    try {
      source = fs.readFileSync(abs, 'utf-8');
    } catch {
      continue;
    }
    const importSpecs = new Map<string, string>();
    for (const ref of extractImports(source)) {
      if (ref.typeOnly) continue;
      const resolved = resolveRelativeImport(abs, ref.specifier);
      if (resolved && !importSpecs.has(resolved)) importSpecs.set(resolved, ref.specifier);
    }
    tests.push({ rel, abs, source, imports: [...importSpecs.keys()], importSpecs, surfaces: detectSurfaces(source) });
  }
  return tests;
}

/**
 * For each file, is its behaviour pinned by a contract test? `files` may be
 * absolute or relative to `root`. Order of results matches `files`. Pass
 * `repoFiles` (from `listRepoFiles`) to reuse a list the caller already has.
 */
export function detectContractPins(root: string, files: string[], repoFiles?: readonly string[]): ContractPin[] {
  const absRoot = path.resolve(root);
  const contractTests = loadContractTests(absRoot, findContractTests(absRoot, repoFiles));
  const hasConvention = contractTests.length > 0;

  return files.map(file => {
    const abs = path.resolve(absRoot, file);
    const relRaw = path.relative(absRoot, abs);
    const inside = relRaw !== '' && !relRaw.startsWith('..') && !path.isAbsolute(relRaw);
    const rel = inside ? toPosix(relRaw) : file;

    if (!inside) {
      return { file: rel, pinned: 'unknown', by: [], surfaces: [], guidance: CONTRACT_GUIDANCE.outsideRoot, evidence: [] };
    }
    if (!hasConvention) {
      return { file: rel, pinned: 'unknown', by: [], surfaces: [], guidance: CONTRACT_GUIDANCE.unknown, evidence: [] };
    }

    const words = commandWordsFor(rel);
    const evidence: PinEvidence[] = [];
    const by: string[] = [];
    const surfaces = new Set<string>();
    for (const t of contractTests) {
      if (samePath(t.abs, abs)) continue;
      const found: PinEvidence[] = [];
      for (const target of t.imports) {
        if (samePath(target, abs)) {
          found.push({ test: t.rel, kind: 'import', detail: t.importSpecs.get(target) as string });
          break;
        }
      }
      if (words && invokesCliCommand(t.source, words)) {
        found.push({ test: t.rel, kind: 'cli', detail: words.join(' ') });
      }
      if (found.length > 0) {
        evidence.push(...found);
        by.push(t.rel);
        for (const s of t.surfaces) surfaces.add(s);
      }
    }

    const pinned = by.length > 0;
    return {
      file: rel,
      pinned,
      by,
      surfaces: [...surfaces],
      guidance: pinned ? CONTRACT_GUIDANCE.pinned : CONTRACT_GUIDANCE.notPinned,
      evidence,
    };
  });
}

/**
 * One answer for a set of files: pinned when any file is, false only when every
 * file is known not to be, otherwise unknown. `by`/`surfaces` are the union.
 */
export function summarizeContractPins(pins: ContractPin[]): Omit<ContractPin, 'file'> {
  const anyPinned = pins.some(p => p.pinned === true);
  const allFalse = pins.length > 0 && pins.every(p => p.pinned === false);
  const pinned: PinnedState = anyPinned ? true : allFalse ? false : 'unknown';
  const by = [...new Set(pins.flatMap(p => p.by))];
  const surfaces = [...new Set(pins.flatMap(p => p.surfaces))];
  const evidence = pins.flatMap(p => p.evidence);
  const guidance = pinned === true
    ? CONTRACT_GUIDANCE.pinned
    : pinned === false
      ? CONTRACT_GUIDANCE.notPinned
      : (pins.find(p => p.pinned === 'unknown')?.guidance ?? CONTRACT_GUIDANCE.unknown);
  return { pinned, by, surfaces, guidance, evidence };
}
