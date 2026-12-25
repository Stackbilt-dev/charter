/**
 * One first-test answer per file from all the evidence Charter has (#437):
 * the import ranking (test-rank.ts, JS/TS), a test with the file's name and
 * the tests that changed with it (first-test.ts), in any language. Also the
 * file's "Also changes" history, read from the same one `git log`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileHistory, readHistoryLog, togetherText } from './file-history';
import type { FileHistory, HistoryBudget, HistoryLog } from './file-history';
import { combineFirstTests, isTestPath, outsideProject, sourceFamily } from './first-test';
import type { RankedTest, TestEvidence } from './first-test';
import { shownPath } from './shell-quote';
import type { TestCommands } from './test-command';
import type { FirstTestCandidate, FirstTestRanking } from './test-rank';

export interface FileEvidence {
  tests: FirstTestCandidate[];
  unknown: string | null;
  history: FileHistory;
}

/**
 * `input` is the absolute path of the asked file, `ranking` its import
 * ranking. A file outside the repository, or one that is not source code,
 * keeps the import ranking's answer. `pinnedBy`: the contract tests that pin
 * the file (contract-pins.ts). `budget`: one time limit for the history
 * reads of all the files of an answer.
 */
export function fileEvidence(
  root: string,
  input: string,
  label: string,
  ranking: FirstTestRanking,
  repoFiles: readonly string[],
  commands: TestCommands,
  pinnedBy: readonly string[] = [],
  budget?: HistoryBudget,
): FileEvidence {
  const relPath = path.relative(root, input);
  const rel = relPath === '' || relPath.startsWith('..') || path.isAbsolute(relPath) ? null : relPath.split(path.sep).join('/');
  // A test under vendor/, testdata/ or node_modules/ is not the project's, also when it imports the file.
  const candidates = rel === null ? ranking.candidates : ranking.candidates.filter(c => !outsideProject(c.file, rel));
  const direct = candidates.filter(c => c.tier !== 'transitive');
  const fallback = { tests: direct.length > 0 ? direct : candidates, unknown: ranking.unknown };
  let known: Set<string> | undefined;
  const exists = (f: string): boolean => (known ??= new Set(repoFiles)).has(f);
  const log: HistoryLog | undefined = rel === null ? undefined : readHistoryLog(root, rel, { budget });
  const history = fileHistory(root, rel, label, exists, log, () => fs.existsSync(input));
  if (rel === null || log === undefined || sourceFamily(rel) === null) return { ...fallback, history };

  const byFile = new Map(direct.map(c => [c.file, c]));
  const name = shownPath(path.posix.basename(rel));
  const out: FirstTestCandidate[] = direct.filter(c => c.tier === 'seed');
  if (out.length === 0 && isTestPath(rel, rel) && exists(rel)) {
    out.push(candidate(rel, 'seed', 'is the changed test file', commands));
  }
  const ranked = combineFirstTests({
    rel, repoFiles, commits: log.commits, importTests: direct.filter(c => c.tier === 'symbol').map(c => c.file),
    tieBreak: direct.filter(c => c.tier !== 'seed' && c.typeOnly !== true).map(c => c.file),
    reachTests: ranking.reaches,
  });
  const has = (file: string): boolean => out.some(c => c.file === file);
  // Only JS and TypeScript have an import graph: for another file nothing is said about imports.
  const looked = ranking.unknown !== NOT_GRAPH && fs.existsSync(input);
  const reached = new Set(ranking.reaches);
  const nameOnly = (r: RankedTest): string => {
    if (!r.nameOnly) return '';
    const imports = !looked ? '' : byFile.get(r.file)?.typeOnly ? 'imports only types from it'
      : reached.has(r.file) ? 'reaches it only through other modules' : 'Charter found no import of it';
    const place = NAME_ONLY[r.nameOnly];
    return place + (imports && `${place ? ', and' : ', but'} ${imports}`);
  };
  const reasonOf = (r: RankedTest): string => {
    const says: Record<TestEvidence, string> = {
      name: `has the same name as ${name}${nameOnly(r)}`,
      history: r.together !== undefined && r.of !== undefined ? togetherText({ together: r.together, of: r.of }) : 'changed together',
      import: byFile.get(r.file)?.reason ?? '',
    };
    return r.all.map(e => says[e]).filter(Boolean).join('; ');
  };
  for (const r of ranked.filter(x => !x.weak)) {
    if (has(r.file)) continue;
    const base = byFile.get(r.file);
    const reason = reasonOf(r);
    if (base && r.evidence === 'import') out.push({ ...base, reason });
    // A test placed by its name or its history gets a command only from a runner the repository names
    // (test-rank.ts still assumes vitest for a `*.test.*` file when package.json names none).
    else if (base) out.push({ ...candidate(r.file, r.evidence, reason, commands), depth: base.depth, ...(base.refs ? { refs: base.refs } : {}) });
    else out.push(candidate(r.file, r.evidence === 'import' ? 'symbol' : r.evidence, reason, commands));
  }
  // Then the tests that import the file but use none of its symbols: those that also have weak
  // evidence first (their reason says both).
  const weak = ranked.filter(r => r.weak && !has(r.file));
  const imported = direct.filter(c => c.tier === 'import' && c.typeOnly !== true && !has(c.file));
  for (const r of weak) {
    const base = imported.find(c => c.file === r.file);
    if (base) out.push({ ...base, reason: `${reasonOf(r)}; ${base.reason}` });
  }
  for (const c of imported) if (!has(c.file)) out.push(c);
  // Then weak evidence alone: thin history, or the file's name on a test of another package.
  for (const r of weak) {
    if (!has(r.file)) out.push({ ...candidate(r.file, r.evidence === 'name' ? 'name' : 'history', reasonOf(r), commands), weak: true });
  }
  // Imports of the file's types only come last.
  for (const c of direct) if (!has(c.file)) out.push(c);
  if (out.length === 0) {
    const n = log.commits.length;
    const unknown = !fs.existsSync(input) ? `no file at this path${n === 0 ? ', and no commit touches it' : ''}`
      : ranking.unknown !== null && ranking.unknown !== NOT_GRAPH
      ? ranking.unknown
      : n === 0 ? `no test has this file's name, and no commit touches it`
        : `no test has this file's name, and none changed with it in its ${n} commit${n === 1 ? '' : 's'}`;
    return { tests: candidates, unknown, history };
  }
  // A contract test that pins the file is the test the repository itself declares for it: it goes
  // before name and history evidence (after the file itself, when that is a test).
  const first = (c: FirstTestCandidate): number => c.tier === 'seed' ? 0 : pinnedBy.includes(c.file) && c.typeOnly !== true ? 1 : 2;
  const ordered = out.map((c, i) => ({ c, i })).sort((a, b) => first(a.c) - first(b.c) || a.i - b.i).map(x => x.c);
  return { tests: ordered.map((c, i) => ({ ...c, rank: i + 1 })), unknown: null, history };
}

/** Where a test stands whose name alone is weak evidence (`RankedTest.nameOnly`), after "has the same name as <file>". */
const NAME_ONLY: Record<NonNullable<RankedTest['nameOnly']>, string> = {
  package: ', in another package',
  fixture: ', in a fixture or mock folder',
  unused: '',
};

/** test-rank.ts's answer for a file the import graph cannot hold. */
const NOT_GRAPH = 'not a source file the import graph covers';

function candidate(file: string, tier: FirstTestCandidate['tier'], reason: string, commands: TestCommands): FirstTestCandidate {
  const { command, note, dir } = commands.commandFor(file);
  const c: FirstTestCandidate = { file, rank: 0, tier, reason, depth: null, command };
  if (command === null && note) c.commandNote = note;
  else if (dir) c.commandDir = dir;
  return c;
}
