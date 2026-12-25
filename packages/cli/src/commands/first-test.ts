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
 * it has, and a candidate with several says all of them. Weak evidence comes
 * after all of that: thin history alone, and a same-name test in another
 * package that does not import the file.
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
 * other repositories is in docs/cli-reference.md: run once before the review
 * of #560, and repeated once after each of its three rounds of fixes, which
 * were not tuned on the results.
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
/** Folders of helpers and data: a file below one is no test because of a test folder above it. */
const SUPPORT_DIRS = new Set([
  'helpers', 'helper', 'fixtures', 'fixture', '__fixtures__', 'mocks', 'mock', '__mocks__', 'utils', 'util',
  'support', 'snapshots', '__snapshots__', 'types', 'setup', 'node_modules', 'testdata', 'data', 'resources', 'vendor',
]);
/** Folders of other people's code and of test input: nothing below one is the project's test. */
const OUTSIDE_DIRS = new Set(['node_modules', 'vendor', 'testdata']);
/** Folders of fixtures and mocks: a test below one is input to another test more often than a test of the file. */
const FIXTURE_DIRS = new Set(['fixtures', 'fixture', '__fixtures__', 'mocks', 'mock', '__mocks__']);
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
 * helper or fixture folder. A test known by its name is one in any folder
 * (`src/helper/accepts/accepts.test.ts`, `pkg/util/strings_test.go`).
 * Nothing under `node_modules`, `vendor` or `testdata` is a test, however it
 * is known: except for a file `asked` about that is under a folder of that
 * name too (a project whose own source is there), see `outsideProject`.
 * No file is read.
 */
export function isTestPath(rel: string, asked?: string): boolean {
  const family = sourceFamily(rel);
  if (family === null) return false;
  const segments = rel.split('/');
  const name = segments.pop() ?? '';
  if (outsideProject(rel, asked)) return false;
  if (NAME_PATTERNS[family].test(name)) return true;
  if (!FOLDER_FAMILIES.has(family) || name.startsWith('_') || /\.d\.[cm]?ts$/.test(name)) return false;
  if (name === 'conftest.py' || name === 'mod.rs') return false;
  return segments.some(s => TEST_DIRS.has(s)) && !segments.some(s => SUPPORT_DIRS.has(s));
}

/** The path through the first folder of `dirs` that is in `set`, with a trailing `/`; null when none is. */
function folderThrough(dirs: readonly string[], set: ReadonlySet<string>): string | null {
  const at = dirs.findIndex(s => set.has(s));
  return at < 0 ? null : `${dirs.slice(0, at + 1).join('/')}/`;
}

/**
 * True when `file` is under `node_modules`, `vendor` or `testdata`: other
 * people's code or test input, never the project's test. Except when the
 * file `asked` about is under a folder of that name too: its tests may stand
 * in a mirrored tree (`src/vendor/pricing.ts`, `test/vendor/pricing.test.ts`).
 */
export function outsideProject(file: string, asked?: string): boolean {
  const own = new Set((asked ?? '').split('/').slice(0, -1));
  return file.split('/').slice(0, -1).some(s => OUTSIDE_DIRS.has(s) && !own.has(s));
}

/** True when `test` is under a fixture or mock folder that `rel` is not under. */
export function inFixtureFolder(rel: string, test: string): boolean {
  const folder = folderThrough(test.split('/').slice(0, -1), FIXTURE_DIRS);
  return folder !== null && !rel.startsWith(folder);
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

/**
 * The test files of a file list (computed once per list). `asked`: the file
 * the answer is for; when it is under `vendor`, `testdata` or `node_modules`
 * itself, the tests under folders of that name count too.
 */
export function testPaths(repoFiles: readonly string[], asked?: string): string[] {
  if (asked !== undefined && folderThrough(asked.split('/').slice(0, -1), OUTSIDE_DIRS) !== null) return repoFiles.filter(f => isTestPath(f, asked));
  let tests = testLists.get(repoFiles);
  if (!tests) testLists.set(repoFiles, tests = repoFiles.filter(f => isTestPath(f)));
  return tests;
}

function dirSegments(rel: string): string[] {
  return rel.split('/').slice(0, -1);
}

/** A folder that holds one of these is a package of its own. */
const PACKAGE_FILES = new Set([
  'package.json', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'pyproject.toml', 'setup.py',
  'Gemfile', 'composer.json', 'Package.swift', 'pubspec.yaml', 'mix.exs',
]);
const packageLists = new WeakMap<readonly string[], Set<string>>();

/** The folders of a file list that are packages (computed once per list); `''` is the repository root. */
export function packageDirs(repoFiles: readonly string[]): Set<string> {
  let dirs = packageLists.get(repoFiles);
  if (!dirs) {
    dirs = new Set();
    for (const f of repoFiles) {
      const slash = f.lastIndexOf('/');
      if (PACKAGE_FILES.has(f.slice(slash + 1))) dirs.add(slash < 0 ? '' : f.slice(0, slash));
    }
    packageLists.set(repoFiles, dirs);
  }
  return dirs;
}

/** The nearest package folder above `rel`; `''` when it is the root or there is none. */
function packageOf(rel: string, packages: ReadonlySet<string>): string {
  const dirs = dirSegments(rel);
  for (let n = dirs.length; n > 0; n--) {
    const dir = dirs.slice(0, n).join('/');
    if (packages.has(dir)) return dir;
  }
  return '';
}

/**
 * True when `test` belongs to another package than `rel`: its package is
 * neither the file's nor one that holds the file's (a root `tests/` folder
 * may test any package below the root).
 */
export function inOtherPackage(rel: string, test: string, packages: ReadonlySet<string>): boolean {
  const mine = packageOf(rel, packages);
  const its = packageOf(test, packages);
  return its !== '' && its !== mine && !mine.startsWith(`${its}/`);
}

/**
 * Tests with the same name as `rel`, nearest first: the file's own package
 * (when `packages` is given), then the same folder, then the most folder
 * names shared, then the most commits together.
 */
export function nameTests(
  rel: string,
  tests: readonly string[],
  pairs?: ReadonlyMap<string, PairEvidence>,
  packages?: ReadonlySet<string>,
): string[] {
  const family = sourceFamily(rel);
  const stem = testStem(rel);
  if (family === null || stem === '') return [];
  const dirs = dirSegments(rel);
  const dir = dirs.join('/');
  const parent = (dirs[dirs.length - 1] ?? '').toLowerCase();
  const generic = GENERIC_STEMS.has(stem);
  const scored: Array<{ file: string; own: number; same: number; shared: number; support: number }> = [];
  for (const t of tests) {
    if (t === rel || sourceFamily(t) !== family || testStem(t) !== stem) continue;
    const tDirs = dirSegments(t);
    const same = tDirs.join('/') === dir ? 1 : 0;
    if (generic && !same && !(parent && tDirs.some(s => s.toLowerCase() === parent))) continue;
    const have = new Set(tDirs);
    const own = packages && inOtherPackage(rel, t, packages) ? 0 : 1;
    scored.push({ file: t, own, same, shared: dirs.filter(s => have.has(s)).length, support: pairs?.get(t)?.support ?? 0 });
  }
  scored.sort((a, b) => b.own - a.own || b.same - a.same || b.shared - a.shared || b.support - a.support || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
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
 * 3 commits, or in under a tenth of its commits (5 of 75): one big commit can
 * produce that. Both numbers leave sweeps out (`PairEvidence.support`, and
 * the file's commits that are not sweeps): a sweep is no evidence.
 */
export function thinHistory(support: number, counted: number): boolean {
  return support < 3 || support * 10 < counted;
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
  /**
   * Weak evidence, listed after the rest: thin history alone (`thinHistory`),
   * or the file's name alone (`nameOnly`).
   */
  weak?: true;
  /**
   * Why the file's name is weak evidence for this test, which is not in the
   * import ranking: it is in another package, in a fixture or mock folder, or
   * (`unused`) another test uses the file's symbols and this one does not
   * reach the file through any import.
   */
  nameOnly?: 'package' | 'fixture' | 'unused';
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
   * candidates (default: `importTests`). Empty for none. A same-name test
   * that is in neither list counts as the file's test only when it is in the
   * file's own package, outside fixture folders, and `importTests` is empty.
   */
  tieBreak?: readonly string[];
  /**
   * Tests that reach the file through other modules (a command's own test that
   * calls the command's entry point): never `unused`.
   */
  reachTests?: readonly string[];
  /**
   * Among the tests that changed with the file, list those that also use its
   * symbols first. Off by default: in the replay it helped in two
   * repositories and cost more in a third.
   */
  historyPrefersImport?: boolean;
}

/**
 * One ranking from the three kinds of evidence, in `order`. A test found by
 * several is listed once, where the strongest of them puts it. Weak evidence
 * comes after all of `order`: first the tests that only thin history names,
 * then the same-name tests that the import ranking does not have and that are
 * in another package or a fixture folder, or stand beside a test that uses
 * the file's symbols.
 */
export function combineFirstTests(input: CombineInput): RankedTest[] {
  const order = input.order ?? DEFAULT_ORDER;
  const tests = testPaths(input.repoFiles, input.rel);
  const pairs = pairEvidence(input.commits, input.rel);
  const packages = packageDirs(input.repoFiles);
  const tieBreak = input.tieBreak ?? input.importTests;
  const imports = new Set([...input.importTests, ...tieBreak]);
  const reach = new Set(input.reachTests ?? []);
  const named = order.includes('name') ? nameTests(input.rel, tests, pairs, packages) : [];
  // A name alone is weak where the test is likely another file's: and where the import graph shows a
  // test that uses this file, a same-name test that does not even reach it.
  const nameOnly = (f: string): RankedTest['nameOnly'] => imports.has(f) ? undefined
    : inOtherPackage(input.rel, f, packages) ? 'package'
      : inFixtureFolder(input.rel, f) ? 'fixture'
        : input.importTests.length > 0 && !reach.has(f) ? 'unused' : undefined;
  const far = new Map<string, NonNullable<RankedTest['nameOnly']>>();
  for (const f of named) {
    const why = nameOnly(f);
    if (why) far.set(f, why);
  }
  const counted = input.commits.filter(c => !c.bulk).length;
  const thin = (file: string): boolean => thinHistory(pairs.get(file)?.support ?? 0, counted);
  const lists: Record<TestEvidence, string[]> = {
    name: named.filter(f => !far.has(f)),
    history: order.includes('history') ? historyTests(pairs, new Set(tests), input.historyMin, tieBreak) : [],
    import: order.includes('import') ? [...input.importTests] : [],
  };
  if (input.historyPrefersImport === true && lists.import.length > 0) {
    const uses = new Set(lists.import);
    lists.history = [...lists.history.filter(f => uses.has(f)), ...lists.history.filter(f => !uses.has(f))];
  }
  const out = new Map<string, RankedTest>();
  const add = (file: string, evidence: TestEvidence, weak: boolean): void => {
    if (file === input.rel || out.has(file)) return;
    const all = weak ? [evidence] : order.filter(e => lists[e].includes(file));
    const e = pairs.get(file);
    out.set(file, { file, evidence, all, ...(e && e.together > 0 ? { together: e.together, of: input.commits.length } : {}), ...(weak ? { weak: true as const } : {}) });
  };
  for (const evidence of order) {
    // Thin history places a test only after every kind of evidence had its turn.
    for (const file of lists[evidence]) if (evidence !== 'history' || !thin(file)) add(file, evidence, false);
  }
  for (const file of lists.history) add(file, 'history', true);
  for (const [file, why] of far) {
    add(file, 'name', true);
    const r = out.get(file);
    if (!r?.weak) continue;
    // Thin history placed it already: its reason gives the name as well.
    if (r.evidence !== 'name') r.all = ['name', ...r.all];
    r.nameOnly = why;
  }
  return [...out.values()];
}
