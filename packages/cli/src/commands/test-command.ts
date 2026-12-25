/**
 * The command that runs one test file, for the languages whose runner the
 * repository itself names (#437). No runner evidence, no command: the answer
 * then names the test file only.
 *
 *   JS/TS   package.json depends on vitest, jest, ava or mocha (test-files.ts)
 *   Python  pytest is configured or required (pytest.ini, pyproject.toml, tox.ini, setup.cfg, requirements*.txt, conftest.py)
 *   Go      the nearest go.mod (the command is run from its folder: `dir`)
 *   Rust    a Cargo.toml with [package], for an integration test at <crate>/tests/<name>.rs (run from the crate)
 *   Java    pom.xml at the root, or a module of a root pom that lists modules (Maven)
 *   Ruby    Gemfile, with rspec for *_spec.rb, bin/rails, or a test under test/
 *
 * A command that is not certain is not given: the answer names the file.
 *
 * Reads small config files by fixed names; runs nothing.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { sourceFamily } from './first-test';
import { quoteArg } from './shell-quote';
import { createRunnerLookup, firstTestCommand, NO_COMMAND_NOTE } from './test-files';

/** `commandNote` when the repository does not say how its tests run. */
export const UNKNOWN_RUNNER_NOTE = 'Not shown as a command: nothing in the repository names the test runner for this file.';
/** The same, as text answers say it after the reason. */
export const UNKNOWN_RUNNER = 'no runner is named in the repository';

export interface TestCommand {
  command: string | null;
  /** Set only when `command` is null. */
  note?: string;
  /** The folder, from the repository root, to run `command` from; absent for the root. */
  dir?: string;
}

export interface TestCommands {
  commandFor(relTest: string): TestCommand;
}

const MAX_CONFIG_BYTES = 512 * 1024;

export function createTestCommands(root: string): TestCommands {
  const texts = new Map<string, string | null>();
  /** A small config file's text, or null when missing, a folder, or too large. */
  const read = (rel: string): string | null => {
    let text = texts.get(rel);
    if (text === undefined) {
      text = null;
      try {
        const file = path.join(root, rel);
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size <= MAX_CONFIG_BYTES) text = fs.readFileSync(file, 'utf8');
      } catch {
        // missing or unreadable: no evidence
      }
      texts.set(rel, text);
    }
    return text;
  };
  const has = (rel: string): boolean => read(rel) !== null;
  /** The nearest folder at or above `dir` (repo-relative, '' is the root) that has `name`. */
  const nearest = (dir: string, name: string): string | null => {
    const segments = dir === '' ? [] : dir.split('/');
    for (let n = segments.length; n >= 0; n--) {
      const at = segments.slice(0, n).join('/');
      if (has(at === '' ? name : `${at}/${name}`)) return at;
    }
    return null;
  };
  const js = createRunnerLookup(root);
  let pytest: boolean | undefined;
  const usesPytest = (): boolean => (pytest ??=
    has('pytest.ini') || has('conftest.py') || has('tests/conftest.py') ||
    ['pyproject.toml', 'tox.ini', 'setup.cfg', 'requirements.txt', 'requirements-dev.txt', 'dev-requirements.txt', 'requirements/dev.txt', 'requirements/tests.txt']
      .some(f => /\bpytest\b/.test(read(f) ?? '')));
  let rspec: boolean | undefined;
  const usesRspec = (): boolean => (rspec ??= has('.rspec') || /\brspec\b/.test(read('Gemfile') ?? ''));

  const build = (relTest: string, parts: (arg: string) => string): TestCommand => {
    const q = quoteArg(relTest);
    if (q.posixOnly || relTest.startsWith('-')) return { command: null, note: NO_COMMAND_NOTE };
    return { command: parts(q.text) };
  };
  const unknown: TestCommand = { command: null, note: UNKNOWN_RUNNER_NOTE };
  /** `c`, to be run from `dir` (repo-relative; '' is the root). No command when the folder's name is one no shell reads alike. */
  const from = (dir: string, c: TestCommand): TestCommand => {
    if (dir === '' || c.command === null) return c;
    return quoteArg(dir).posixOnly ? { command: null, note: NO_COMMAND_NOTE } : { ...c, dir };
  };

  return {
    commandFor(relTest) {
      const dir = relTest.includes('/') ? relTest.slice(0, relTest.lastIndexOf('/')) : '';
      const base = relTest.slice(relTest.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
      switch (sourceFamily(relTest)) {
        case 'js': {
          const found = js.runnerFor(relTest);
          if (found === null) return unknown;
          // As test-rank.ts: run from the folder whose package.json has the runner, with the path from there.
          const fromDir = found.dir === '' ? relTest : relTest.slice(found.dir.length + 1);
          const command = found.dir !== '' && quoteArg(found.dir).posixOnly ? null : firstTestCommand(fromDir, found.runner, js.pnpm);
          if (command === null) return { command: null, note: NO_COMMAND_NOTE };
          return found.dir === '' ? { command } : { command, dir: found.dir };
        }
        case 'py':
          return usesPytest() ? build(relTest, arg => `python -m pytest ${arg}`) : unknown;
        case 'go': {
          // Go tests run by package (the folder), from the module root: the nearest go.mod.
          const mod = nearest(dir, 'go.mod');
          if (mod === null) return unknown;
          const pkg = dir === mod ? '.' : `./${mod === '' ? dir : dir.slice(mod.length + 1)}`;
          return from(mod, build(pkg, arg => `go test ${arg}`));
        }
        case 'rs': {
          // Only an integration test of a package: <crate>/tests/<name>.rs, run from the crate's folder.
          // A workspace root without [package] has no tests of its own, and `-p` needs a workspace above.
          const crate = nearest(dir, 'Cargo.toml');
          if (crate === null || dir !== (crate === '' ? 'tests' : `${crate}/tests`)) return unknown;
          if (!/^\s*\[package\]/m.test(read(crate === '' ? 'Cargo.toml' : `${crate}/Cargo.toml`) ?? '')) return unknown;
          if (!/^[A-Za-z0-9_-]+$/.test(base)) return { command: null, note: NO_COMMAND_NOTE };
          return from(crate, { command: `cargo test --test ${base}` });
        }
        case 'jvm': {
          // Maven from the root: for a module below it, only when the root pom lists modules (a reactor).
          const module = nearest(dir, 'pom.xml');
          if (module === null || !/^[A-Za-z0-9_]+$/.test(base)) return unknown;
          if (module === '') return { command: `mvn test -Dtest=${base}` };
          if (!/<module>/.test(read('pom.xml') ?? '')) return unknown;
          return build(module, arg => `mvn test -pl ${arg} -Dtest=${base}`);
        }
        case 'rb':
          if (!has('Gemfile')) return unknown;
          if (/_spec\.rb$/.test(relTest)) return usesRspec() ? build(relTest, arg => `bundle exec rspec ${arg}`) : unknown;
          if (has('bin/rails')) return build(relTest, arg => `bin/rails test ${arg}`);
          // `-Itest` is right only for a test under the root's test/ folder.
          return relTest.startsWith('test/') ? build(relTest, arg => `bundle exec ruby -Itest ${arg}`) : unknown;
        default:
          return unknown;
      }
    },
  };
}
