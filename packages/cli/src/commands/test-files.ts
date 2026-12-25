/**
 * Which files are tests, and how a repository runs one (#444, #447).
 *
 * Two kinds of evidence make a file a test:
 * - its name: `*.test.*` or `*.spec.*`, which every runner collects;
 * - its folder and its text: a source file under `test/`, `tests/`,
 *   `__tests__/`, `spec/` or `specs/` (and not under a helper or fixture
 *   folder) that declares a test at the start of a line (`test(`, `it(`,
 *   `describe(`), outside quotes and template literals. Projects on ava, node:test, tape or mocha name their tests
 *   `test/merge.ts`; the folder alone would also match helpers, so the text
 *   must say it is a test.
 *
 * The command comes from the nearest package.json, between the test and the
 * repo root, that depends on a known runner, and is run from that
 * package.json's folder: started from the root, `npx` would not find a runner
 * that only a package below depends on, and would offer to download one.
 * `npx --no` never downloads. With no runner found, a test known by its name
 * keeps the `pnpm exec vitest run` command Charter has always printed, and a
 * test known only by its folder gets no command: the runner is unknown.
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
  return TEST_DECLARATION.test(withoutStringText(source));
}

/**
 * `source` with the text inside quotes and template literals removed (the
 * quotes and line breaks stay), so that a helper that only holds test code
 * as text, such as a fixture it writes to disk, does not read as a test.
 * A scan, not a parser: it does not know a regex literal, so a backtick in
 * one opens a "template" up to the next backtick in the file, and a real
 * test in between is then missed (never invented). A backtick with none
 * after it is left alone.
 */
export function withoutStringText(source: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quote === '') {
      // A backtick that nothing closes is not a template (one in a regex, say): it must not hide the rest of the file.
      if (c === '"' || c === "'" || (c === '`' && source.indexOf('`', i + 1) !== -1)) quote = c;
      out += c;
    } else if (c === '\\') {
      i++;
    } else if (c === quote || (c === '\n' && quote !== '`')) {
      // An unclosed ' or " ends with its line (an apostrophe in a regex, say), so one cannot swallow the file.
      quote = '';
      out += c;
    } else if (c === '\n') out += c;
  }
  return out;
}

export type TestRunner = 'vitest' | 'jest' | 'ava' | 'mocha';

const RUNNERS: TestRunner[] = ['vitest', 'jest', 'ava', 'mocha'];

/** Finds each folder's runner once per ranking. */
export interface RunnerLookup {
  /**
   * The runner for a test at `relFile` and the folder (repo-relative, '' for
   * the root) of the package.json that depends on it; null when no
   * package.json up to the root names one.
   */
  runnerFor(relFile: string): { runner: TestRunner; dir: string } | null;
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
        const section = (v: unknown): object => (typeof v === 'object' && v !== null ? v : {});
        const deps = { ...section(pkg.dependencies), ...section(pkg.devDependencies) };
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
        const dir = segments.slice(0, n).join('/');
        const runner = ownRunner(dir);
        // When the root depends on the same runner, it runs from the root, with the path from there.
        if (runner) return { runner, dir: ownRunner('') === runner ? '' : dir };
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
/** Why a test known only by its folder has no command, in a repo whose runner Charter cannot name. */
export const NO_RUNNER = 'no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown';
/** The same as a candidate's `commandNote`. */
export const NO_RUNNER_NOTE = `Not shown as a command: ${NO_RUNNER}.`;

/** Why a test placed by its name or history has no command: the repository does not say how its tests run (test-command.ts). */
export const UNKNOWN_RUNNER = 'no runner is named in the repository';
/** The same as a candidate's `commandNote`. */
export const UNKNOWN_RUNNER_NOTE = 'Not shown as a command: nothing in the repository names the test runner for this file.';

/**
 * The reason a text answer gives for a missing command: the one its
 * `commandNote` gives. The one function for the preflight text, its next
 * actions and the `evidence` repair block, in every language.
 */
export function noCommandReason(commandNote: string | undefined): string {
  return commandNote === UNKNOWN_RUNNER_NOTE ? UNKNOWN_RUNNER : commandNote === NO_RUNNER_NOTE ? NO_RUNNER : NO_COMMAND;
}

/**
 * The command that runs `relFile`, or null when no command can run it the
 * same way in bash, PowerShell and cmd (#448). A path of safe characters is
 * printed as is, and one with a space is double-quoted. Any other name (a
 * curly quote, `&`, `%`, `$`, a line break, ...) gets no command, and nor
 * does one starting with `-`, which the runner would read as an option.
 *
 * Without `runner` (or with vitest) the command is `pnpm exec vitest run`;
 * another runner is started with `pnpm exec` in a pnpm repo, else with
 * `npx --no`, which runs only what is installed. `relFile` is relative to
 * the folder the command is run from.
 */
export function firstTestCommand(relFile: string, runner: TestRunner = 'vitest', pnpm = true): string | null {
  const q = quoteArg(relFile);
  if (q.posixOnly || relFile.startsWith('-')) return null;
  if (runner === 'vitest') return `pnpm exec vitest run ${q.text}`;
  return `${pnpm ? 'pnpm exec' : 'npx --no'} ${runner} ${q.text}`;
}
