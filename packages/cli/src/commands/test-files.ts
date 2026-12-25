/**
 * Which files are tests, and how a repository runs one (#444, #447).
 *
 * Two kinds of evidence make a file a test:
 * - its name: `*.test.*` or `*.spec.*`, which every runner collects;
 * - its folder and its text: a source file under `test/`, `tests/`,
 *   `__tests__/`, `spec/` or `specs/` (and not under a helper or fixture
 *   folder) that declares a test at the start of a line (`test(`, `it(`,
 *   `describe(`). Projects on ava, node:test, tape or mocha name their tests
 *   `test/merge.ts`; the folder alone would also match helpers, so the text
 *   must say it is a test.
 *
 * The command comes from the nearest package.json, between the test and the
 * repo root, that depends on a known runner. With none, a test known by its
 * name keeps the `pnpm exec vitest run` command Charter has always printed,
 * and a test known only by its folder gets no command: the runner is unknown.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { quoteArg } from './shell-quote';

// Matches what test runners collect (`*.test.ts`, `*.spec.js`, ...); a plain
// helper or fixture inside `__tests__/` is not itself a runnable test.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);
const SUPPORT_DIRS = new Set([
  'helpers', 'helper', 'fixtures', 'fixture', '__fixtures__', 'mocks', 'mock', '__mocks__',
  'utils', 'util', 'support', 'snapshots', '__snapshots__', 'types', 'setup', 'node_modules',
]);
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_DECLARATION = /^[ \t]*(?:describe|it|test)(?:\.[A-Za-z]+)*\s*\(/m;

/** True for a file every test runner collects by its name (`*.test.*`, `*.spec.*`). */
export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

/**
 * True when `rel` (repo-relative, `/` separators) could be a test by its
 * folder: a source file under a test folder, outside helper and fixture
 * folders, not a declaration file and not `_`-prefixed (ava skips those).
 * Its text decides (`looksLikeTestSource`).
 */
export function isTestFolderFile(rel: string): boolean {
  const segments = rel.split('/');
  const name = segments.pop() ?? '';
  if (!SOURCE_FILE.test(name) || /\.d\.[cm]?ts$/.test(name) || name.startsWith('_')) return false;
  return segments.some(s => TEST_DIRS.has(s)) && !segments.some(s => SUPPORT_DIRS.has(s));
}

/**
 * True when source text (comments stripped) declares a test at the start of a
 * line: `test(`, `it(`, `describe(` or a form such as `test.serial(`. An
 * import of a runner is not enough: helpers import `vi` or `expect` too.
 */
export function looksLikeTestSource(source: string): boolean {
  return TEST_DECLARATION.test(source);
}

export type TestRunner = 'vitest' | 'jest' | 'ava' | 'mocha';

const RUNNERS: TestRunner[] = ['vitest', 'jest', 'ava', 'mocha'];

/** Finds each folder's runner once per ranking. */
export interface RunnerLookup {
  /** The runner for a test at `relFile`, or null when no package.json up to the root names one. */
  runnerFor(relFile: string): TestRunner | null;
  /** True when the repo root has a pnpm lockfile. */
  pnpm: boolean;
}

export function createRunnerLookup(root: string): RunnerLookup {
  const own = new Map<string, TestRunner | null>();
  const ownRunner = (dir: string): TestRunner | null => {
    let found = own.get(dir);
    if (found === undefined) {
      found = null;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')) as Record<string, unknown>;
        const deps = { ...(pkg.dependencies as object | undefined), ...(pkg.devDependencies as object | undefined) };
        found = RUNNERS.find(r => Object.prototype.hasOwnProperty.call(deps, r)) ?? null;
      } catch {
        // no package.json here, or not JSON
      }
      own.set(dir, found);
    }
    return found;
  };
  let pnpm: boolean | undefined;
  return {
    runnerFor(relFile) {
      const segments = relFile.split('/').slice(0, -1);
      for (let n = segments.length; n >= 0; n--) {
        const runner = ownRunner(segments.slice(0, n).join('/'));
        if (runner) return runner;
      }
      return null;
    },
    get pnpm() {
      return (pnpm ??= fs.existsSync(path.join(root, 'pnpm-lock.yaml')));
    },
  };
}

/** Why a test has no command, as text answers say it after the reason. */
export const NO_COMMAND = 'its file name has characters some shells or the test runner read specially';
/** The same as a candidate's `commandNote`. */
export const NO_COMMAND_NOTE = 'Not shown as a command: the file name has characters some shells or the test runner read specially.';
/** `commandNote` of a test known only by its folder, in a repo whose runner Charter cannot name. */
export const NO_RUNNER_NOTE = 'Not shown as a command: no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown.';

/**
 * The command that runs `relFile`, or null when no command can run it the
 * same way in bash, PowerShell and cmd (#448). A path of safe characters is
 * printed as is, and one with a space is double-quoted. Any other name (a
 * curly quote, `&`, `%`, `$`, a line break, ...) gets no command, and nor
 * does one starting with `-`, which the runner would read as an option.
 *
 * Without `runner` (or with vitest) the command is `pnpm exec vitest run`;
 * another runner is started with `pnpm exec` in a pnpm repo, else `npx`.
 */
export function firstTestCommand(relFile: string, runner: TestRunner = 'vitest', pnpm = true): string | null {
  const q = quoteArg(relFile);
  if (q.posixOnly || relFile.startsWith('-')) return null;
  if (runner === 'vitest') return `pnpm exec vitest run ${q.text}`;
  return `${pnpm ? 'pnpm exec' : 'npx'} ${runner} ${q.text}`;
}
