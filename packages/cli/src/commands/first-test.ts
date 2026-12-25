/**
 * The first test for a file, in any language, from three kinds of evidence (#437):
 *
 *   name    - a test file with the same name (`merge.ts` and `test/merge.ts`,
 *             `client.py` and `tests/test_client.py`, `Foo.java` and `FooTest.java`);
 *   history - a test file that changed in the same commits as the file;
 *   import  - a test that uses the file's exported symbols (test-rank.ts; JS/TS only).
 *
 * The order is DEFAULT_ORDER. It was chosen by replaying past commits of
 * public repositories ("which test did the commit that changed this file
 * change?"); see docs/cli-reference.md. Every candidate says which evidence
 * it has, and a candidate with several says all of them.
 *
 * Pure: it reads no file. The caller gives the repository's file list, the
 * file's history (file-history.ts) and the import ranking.
 */

import { pairEvidence } from './file-history';
import type { HistoryCommit, PairEvidence } from './file-history';

export type TestEvidence = 'name' | 'history' | 'import';

/**
 * Strongest first. The order, HISTORY_TEST_MIN and the tie-break were chosen
 * on eight repositories (ky, hono, fastify, httpx, cobra, clap, commons-lang,
 * jekyll), so their scores there are not a test. The measurement on nine
 * other repositories, run once on this code, is in docs/cli-reference.md.
 */
export const DEFAULT_ORDER: readonly TestEvidence[] = ['name', 'history', 'import'];
/**
 * Commits together (sweeps left out) before history names a test. One is
 * enough where it was chosen: asking for 2 or 3 lost 1.6 and 2.6 points of
 * hit@1 on the eight repositories above. Evidence this thin is marked weak.
 */
export const HISTORY_TEST_MIN = 1;

const FAMILIES: Record<string, string> = {
  ts: 'js', tsx: 'js', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js',
  py: 'py', go: 'go', rs: 'rs', rb: 'rb', php: 'php', cs: 'cs', swift: 'swift', dart: 'dart',
  java: 'jvm', kt: 'jvm', scala: 'jvm', groovy: 'jvm',
  c: 'c', cc: 'c', cpp: 'c', cxx: 'c', h: 'c', hpp: 'c',
  ex: 'ex', exs: 'ex',
};

const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);
const SUPPORT_DIRS = new Set([
  'helpers', 'helper', 'fixtures', 'fixture', '__fixtures__', 'mocks', 'mock', '__mocks__', 'utils', 'util',
  'support', 'snapshots', '__snapshots__', 'types', 'setup', 'node_modules', 'testdata', 'data', 'resources', 'vendor',
]);
/** Families whose tests are known by their folder as well as by their name. */
const FOLDER_FAMILIES = new Set(['js', 'py', 'rs']);
/** Names many folders share: a same-name match also needs the folder's name. */
const GENERIC_STEMS = new Set([
  'index', 'main', 'mod', 'init', 'lib', 'utils', 'util', 'types', 'helpers', 'common', 'base', 'core', 'config', 'constants', 'test', 'tests', '',
]);

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** The language family of a path by its extension, or null when it is not source code Charter knows. */
export function sourceFamily(rel: string): string | null {
  return FAMILIES[extOf(rel.slice(rel.lastIndexOf('/') + 1))] ?? null;
}

const NAME_PATTERNS: Record<string, RegExp> = {
  js: /\.(test|spec)\.[cm]?[jt]sx?$/,
  py: /^(test_.*|.*_test)\.py$/,
  go: /_test\.go$/,
  rs: /^(tests?|.*_tests?|tests?_.*)\.rs$/,
  rb: /^(test_.*|.*_(test|spec))\.rb$/,
  php: /Test\.php$/,
  cs: /Tests?\.cs$/,
  swift: /Tests?\.swift$/,
  dart: /_test\.dart$/,
  jvm: /^(Test[A-Z].*|.*(Tests?|IT|Spec))\.(java|kt|scala|groovy)$/,
  c: /^(test_.*|.*_(unit)?tests?)\.(c|cc|cpp|cxx)$/,
  ex: /_test\.exs$/,
};

/**
 * True when a repo-relative path is a test file, by its name in its
 * language, or (JS/TS, Python, Rust) by a test folder above it that is not a
 * helper or fixture folder. No file is read.
 */
export function isTestPath(rel: string): boolean {
  const family = sourceFamily(rel);
  if (family === null) return false;
  const segments = rel.split('/');
  const name = segments.pop() ?? '';
  if (segments.some(s => SUPPORT_DIRS.has(s))) return false;
  if (NAME_PATTERNS[family].test(name)) return true;
  if (!FOLDER_FAMILIES.has(family) || name.startsWith('_') || /\.d\.[cm]?ts$/.test(name)) return false;
  if (name === 'conftest.py' || name === 'mod.rs') return false;
  return segments.some(s => TEST_DIRS.has(s));
}

/**
 * A file name without its extension and test affixes, lowercased and with
 * separators removed: `test_client.py`, `ClientTest.java`, `client.test.ts`
 * and `_client.py` all give `client`.
 */
export function testStem(rel: string): string {
  let name = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot > 0) name = name.slice(0, dot);
  name = name
    .replace(/\.(test|spec)$/i, '')
    .replace(/^test[_-]/i, '')
    .replace(/[_-](unit)?(tests?|spec)$/i, '')
    .replace(/^Test(?=[A-Z])/, '')
    .replace(/(?<=[a-z0-9])(Tests?|IT|Spec)$/, '');
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const testLists = new WeakMap<readonly string[], string[]>();

/** The test files of a file list (computed once per list). */
export function testPaths(repoFiles: readonly string[]): string[] {
  let tests = testLists.get(repoFiles);
  if (!tests) testLists.set(repoFiles, tests = repoFiles.filter(isTestPath));
  return tests;
}

function dirSegments(rel: string): string[] {
  return rel.split('/').slice(0, -1);
}

/**
 * Tests with the same name as `rel`, nearest first: the same folder, then
 * the most folder names shared, then the most commits together.
 */
export function nameTests(rel: string, tests: readonly string[], pairs?: ReadonlyMap<string, PairEvidence>): string[] {
  const family = sourceFamily(rel);
  const stem = testStem(rel);
  if (family === null || stem === '') return [];
  const dirs = dirSegments(rel);
  const dir = dirs.join('/');
  const parent = (dirs[dirs.length - 1] ?? '').toLowerCase();
  const generic = GENERIC_STEMS.has(stem);
  const scored: Array<{ file: string; same: number; shared: number; support: number }> = [];
  for (const t of tests) {
    if (t === rel || sourceFamily(t) !== family || testStem(t) !== stem) continue;
    const tDirs = dirSegments(t);
    const same = tDirs.join('/') === dir ? 1 : 0;
    if (generic && !same && !(parent && tDirs.some(s => s.toLowerCase() === parent))) continue;
    const have = new Set(tDirs);
    scored.push({ file: t, same, shared: dirs.filter(s => have.has(s)).length, support: pairs?.get(t)?.support ?? 0 });
  }
  scored.sort((a, b) => b.same - a.same || b.shared - a.shared || b.support - a.support || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
  return scored.map(s => s.file);
}

/**
 * Tests that changed with the file in at least `min` commits, strongest
 * first. Tests with the same history (one commit often changes several) are
 * ordered by `tieBreak`, the import ranking, before the alphabet.
 */
export function historyTests(
  pairs: ReadonlyMap<string, PairEvidence>,
  tests: ReadonlySet<string>,
  min = HISTORY_TEST_MIN,
  tieBreak: readonly string[] = [],
): string[] {
  const place = new Map(tieBreak.map((f, i) => [f, i]));
  const at = (f: string): number => place.get(f) ?? tieBreak.length;
  return [...pairs]
    .filter(([file, e]) => e.support >= min && tests.has(file))
    .sort((a, b) => b[1].confidence - a[1].confidence || b[1].support - a[1].support || at(a[0]) - at(b[0]) || (a[0] < b[0] ? -1 : 1))
    .map(([file]) => file);
}

/**
 * History evidence is thin when the test changed with the file in fewer than
 * 3 commits, or in under a tenth of its commits (5 of 75): one sweep or one
 * big commit can produce that.
 */
export function thinHistory(together: number, of: number): boolean {
  return together < 3 || together * 10 < of;
}

export interface RankedTest {
  file: string;
  /** The evidence that placed it. */
  evidence: TestEvidence;
  /** Every kind of evidence it has, in the order used. */
  all: TestEvidence[];
  /** Commits together, of `of`: present when history knows the pair. */
  together?: number;
  of?: number;
}

export interface CombineInput {
  /** The asked file, repo-relative. */
  rel: string;
  /** The repository's files (tracked and untracked, not ignored). */
  repoFiles: readonly string[];
  /** The file's commits (file-history.ts), newest first; empty when unknown. */
  commits: readonly HistoryCommit[];
  /** Tests with strong import evidence (symbol tier), best first. */
  importTests: readonly string[];
  order?: readonly TestEvidence[];
  historyMin?: number;
  /**
   * Orders tests with the same history: the import ranking with its weak
   * candidates (default: `importTests`). Empty for none.
   */
  tieBreak?: readonly string[];
  /**
   * Among the tests that changed with the file, list those that also use its
   * symbols first. Off by default: in the replay it helped in two
   * repositories and cost more in a third.
   */
  historyPrefersImport?: boolean;
}

/**
 * One ranking from the three kinds of evidence, in `order`. A test found by
 * several is listed once, where the strongest of them puts it.
 */
export function combineFirstTests(input: CombineInput): RankedTest[] {
  const order = input.order ?? DEFAULT_ORDER;
  const tests = testPaths(input.repoFiles);
  const pairs = pairEvidence(input.commits, input.rel);
  const lists: Record<TestEvidence, string[]> = {
    name: order.includes('name') ? nameTests(input.rel, tests, pairs) : [],
    history: order.includes('history') ? historyTests(pairs, new Set(tests), input.historyMin, input.tieBreak ?? input.importTests) : [],
    import: order.includes('import') ? [...input.importTests] : [],
  };
  if (input.historyPrefersImport === true && lists.import.length > 0) {
    const uses = new Set(lists.import);
    lists.history = [...lists.history.filter(f => uses.has(f)), ...lists.history.filter(f => !uses.has(f))];
  }
  const out = new Map<string, RankedTest>();
  for (const evidence of order) {
    for (const file of lists[evidence]) {
      if (file === input.rel || out.has(file)) continue;
      const all = order.filter(e => lists[e].includes(file));
      const e = pairs.get(file);
      out.set(file, { file, evidence, all, ...(e && e.together > 0 ? { together: e.together, of: input.commits.length } : {}) });
    }
  }
  return [...out.values()];
}
