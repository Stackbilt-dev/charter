/**
 * The evidence half of the preflight answer (#447): contract pins (#445),
 * the first test to run (#444) and a live git fingerprint (#440), plus the
 * next actions they imply. Each part says `unknown` (with the reason) when
 * the repo gives no evidence, rather than guessing.
 *
 * Kept apart from adf-preflight.ts (rules and headroom) so each stays small.
 * Local only: one `git ls-files`, one `git rev-parse` + `git status`, and a
 * regex scan of the repo's import graph. No network.
 */

import * as path from 'node:path';
import type { FileCeiling } from './adf-ceilings';
import { canonicalRepoFile, fromMsysPath } from './adf-path-tokens';
import { CONTRACT_GUIDANCE, detectContractPins, listRepoFiles, summarizeContractPins } from './contract-pins';
import type { ContractPin, PinnedState } from './contract-pins';
import { historyBudget, NOT_A_WORK_TREE, readHistoryLog, togetherText } from './file-history';
import type { FileHistory } from './file-history';
import { fileEvidence } from './first-test-answer';
import { readGitFingerprint } from './git-fingerprint';
import { buildGraph, createFileProbe } from '@stackbilt/blast';
import { displayName, shownPath } from './shell-quote';
import { noCommandReason } from './test-files';
import { createTestCommands } from './test-command';
import { isGraphSource, rankFirstTests } from './test-rank';
import type { FirstTestCandidate } from './test-rank';

export interface PreflightContract {
  /** true when any file is pinned, false only when every file is known not to be. */
  pinned: PinnedState;
  /** Contract test files that pin the files, repo-relative. */
  by: string[];
  /** Surfaces those tests assert, e.g. "exit codes", "--format json". */
  surfaces: string[];
  guidance: string;
  /** Per file, in the order given. */
  files: ContractPin[];
}

export interface PreflightFresh {
  /** False outside a git work tree, and when git cannot read it; every other field is then empty. */
  available: boolean;
  /** Only when `available` is false inside what may be a repository: why git gave nothing (git missing, or git's own error). */
  reason?: string;
  /** Full HEAD SHA; null before the first commit or when unavailable. */
  head: string | null;
  /** Branch name, or 'HEAD' when detached. */
  branch: string | null;
  dirty: boolean;
  dirtyCount: number;
  /** Repo-relative dirty paths, at most FRESH_DIRTY_LIMIT; Charter's generated files excluded. */
  dirtyFiles: string[];
  /** The requested files that are themselves dirty. */
  dirtyRequested: string[];
  checkedLive: true;
}

/** A ranked first test, with the requested files it is evidence for. */
export interface PreflightTest extends FirstTestCandidate {
  for: string[];
}

/** One requested file's own first-test answer (text answer only; not in JSON). */
export interface FileTests {
  label: string;
  tests: FirstTestCandidate[];
  unknown: string | null;
  /** What the file's git history shows (file-history.ts). */
  history: FileHistory;
}

export interface PreflightParts {
  contract: PreflightContract;
  /**
   * Ranked first tests, each with its evidence (`reason`), `command` and the
   * files it covers (`for`). Direct evidence only, unless a file has none:
   * then its transitive candidates, marked `tier: 'transitive'`.
   */
  tests: PreflightTest[];
  /** Why a file has no direct first-test answer (`<file>: <why>` per file when several); null when every file has one. */
  testsUnknown: string | null;
  fresh: PreflightFresh;
  testsByFile: FileTests[];
  /**
   * Per file, in the order given: the files that changed in the same commits
   * (`alsoChanges`, strong evidence only), or why history says nothing.
   */
  history: FileHistory[];
}

const FRESH_DIRTY_LIMIT = 20;
const PAD = '           ';

/**
 * Each file's own first-test ranking. Shared with the evidence gate's repair
 * block (#448), so both name the same test. `inputs` are absolute paths.
 */
export function rankFileTests(
  root: string,
  inputs: string[],
  labels: string[],
  repoFiles: readonly string[] = listRepoFiles(root),
  pins: readonly ContractPin[] = detectContractPins(root, inputs, repoFiles),
): FileTests[] {
  // One graph scan, shared by each file's ranking; none for YAML, Markdown, ...
  // The probe's folder listings are shared too: the rankings resolve the tests' imports again.
  const probe = createFileProbe();
  const graph = inputs.some(isGraphSource) ? buildGraph(root, { probe }) : undefined;
  const commands = createTestCommands(root);
  // One time limit for every file's `git log`: twenty measured files must not wait twenty times.
  const budget = historyBudget();
  return inputs.map((input, i): FileTests => {
    const ranking = rankFirstTests(root, [input], graph ? { graph, probe } : {});
    // Import evidence, then a test with the file's name and the tests that changed with it (any language).
    return { label: labels[i], ...fileEvidence(root, input, labels[i], ranking, repoFiles, commands, pins[i]?.pinned === true ? pins[i].by : [], budget) };
  });
}

/**
 * Contract, first tests and freshness for `files`, resolved against `root`
 * (the repo root) from `cwd`, with `project` (the `.ai/` parent) as in
 * `relativizeFilePath`. `labels` are the repo-relative names shown.
 */
export function computePreflightParts(
  root: string,
  files: string[],
  labels: string[],
  cwd: string = process.cwd(),
  project: string = root,
  repoFiles?: readonly string[],
): PreflightParts {
  // Absolute, on-disk casing under the root where possible, so every part
  // sees the same file however it was spelled (#467).
  const inputs = files.map(f => canonicalRepoFile(f, root, cwd, project) ?? path.resolve(cwd, fromMsysPath(f)));
  const pins = detectContractPins(root, inputs, repoFiles);
  const summary = summarizeContractPins(pins);
  const testsByFile = rankFileTests(root, inputs, labels, repoFiles, pins);
  const merged = new Map<string, PreflightTest>();
  for (const ft of testsByFile) {
    for (const c of ft.tests) {
      const seen = merged.get(c.file);
      if (seen) seen.for.push(ft.label);
      else merged.set(c.file, { ...c, for: [ft.label] });
    }
  }
  const tests = [...merged.values()].map((t, i) => ({ ...t, rank: i + 1 }));
  const unknowns = testsByFile.filter(ft => ft.unknown !== null);
  const testsUnknown = unknowns.length === 0 ? null
    : testsByFile.length === 1 ? unknowns[0].unknown
      : unknowns.map(ft => `${ft.label}: ${ft.unknown}`).join('; ');
  // `root` is already git's top level (or a non-repo dir, where status fails).
  const fp = readGitFingerprint(root, { root });
  const dirty = new Set(fp.dirtyFiles);
  // Not available is not always "no repository": git may be missing, or refuse this one. One more git
  // call, and only when no file's history read has already said that there is no repository.
  const noRepository = testsByFile.some(ft => ft.history.reason === NOT_A_WORK_TREE);
  const why = fp.available || noRepository ? null : readHistoryLog(root, '.').unknown;
  return {
    contract: { pinned: summary.pinned, by: summary.by, surfaces: summary.surfaces, guidance: summary.guidance, files: pins },
    tests,
    testsUnknown,
    fresh: {
      available: fp.available,
      ...(why !== null && why !== NOT_A_WORK_TREE ? { reason: why } : {}),
      head: fp.head,
      branch: fp.branch,
      dirty: fp.dirty,
      dirtyCount: fp.dirtyFiles.length,
      dirtyFiles: fp.dirtyFiles.slice(0, FRESH_DIRTY_LIMIT),
      // Compared by on-disk spelling, so `PACKAGES/x.ts` on Windows still matches git's path.
      dirtyRequested: labels.filter((_, i) => dirty.has(path.relative(root, inputs[i]).split(path.sep).join('/'))),
      checkedLive: true,
    },
    testsByFile,
    history: testsByFile.map(ft => ft.history),
  };
}

function base(p: string): string {
  // Shown, not raw: a test file name may hold shell syntax or a bidi override.
  return shownPath(path.posix.basename(p));
}

function describePin(pin: Pick<ContractPin, 'pinned' | 'by' | 'surfaces' | 'guidance'>): string {
  if (pin.pinned === true) {
    const what = pin.surfaces.length > 0 ? pin.surfaces.join(' + ') : 'behaviour';
    return `${what} pinned by ${pin.by.map(base).join(', ')} → ${pin.guidance}`;
  }
  if (pin.pinned === false) return 'not pinned by a contract test (JSON output and exit codes it affects are still semver-governed)';
  return `unknown (${pin.guidance})`;
}

function contractLines(contract: PreflightContract, labels: string[]): string[] {
  if (labels.length <= 1 || contract.files.every(p => describePin(p) === describePin(contract.files[0]))) {
    return [describePin(contract.files[0] ?? { pinned: 'unknown', by: [], surfaces: [], guidance: CONTRACT_GUIDANCE.unknown })];
  }
  return contract.files.map((p, i) => `${shownPath(labels[i])}: ${describePin(p)}`);
}

/**
 * What to run: the command, or, when there is none (the file name can go in
 * no command, or the runner is unknown),
 * `no command; the first test is "<inert ASCII JSON name>"` with the reason
 * to follow the evidence.
 */
function runTarget(c: FirstTestCandidate, what = 'the first test is'): { text: string; note: string } {
  return c.command !== null
    ? { text: c.command, note: '' }
    : { text: `no command; ${what} ${displayName(c.file)}`, note: `; ${noCommandReason(c.commandNote)}` };
}

/**
 * The `Also changes:` lines: per file, the companions its history shows, or
 * `unknown (...)` for a new file or a shallow clone. Nothing for a file whose
 * history is complete and shows no strong companion, and nothing outside git
 * or before the first commit (`Fresh:` says that).
 */
export function alsoChangesLines(parts: Partial<Pick<PreflightParts, 'history'>>): string[] {
  // `history` is absent from answers built before #437 (tests, stored fixtures).
  const history = parts.history ?? [];
  const many = history.length > 1;
  return history.flatMap((h) => {
    const prefix = many ? `${shownPath(h.file)} → ` : '';
    if (h.status === 'unknown') return h.reason === 'not a git work tree' || h.reason === 'no commits yet' ? [] : [`${prefix}unknown (${h.reason})`];
    return h.alsoChanges.map(c => `${prefix}${shownPath(c.file)} (${togetherText(c)})`);
  });
}

/** One file's Run first lines; `prefix` names the file when there are several. */
function fileRunFirst(ft: FileTests, pin: ContractPin | undefined, prefix: string): string[] {
  if (ft.unknown !== null || ft.tests.length === 0) {
    const out = [`${prefix}unknown (${ft.unknown ?? 'no test evidence'})`];
    const nearest = ft.tests[0];
    if (nearest) {
      const run = runTarget(nearest, 'the test is');
      const from = nearest.commandDir ? `; run it from ${shownPath(nearest.commandDir)}` : '';
      out.push(`nearest transitive: ${run.text} (depth ${nearest.depth}${from}${run.note})`);
    }
    return out;
  }
  const [top, ...rest] = ft.tests;
  const run = runTarget(top);
  // "weak evidence" is said of exactly the tests with `weak: true`, which are no next action. An import
  // with no symbol used is not one of them: its reason says what it is, and it is still a next action.
  const notes = [(top.weak ? 'weak evidence: ' : '') + top.reason + run.note];
  if (top.commandDir) notes.unshift(`run it from ${shownPath(top.commandDir)}`);
  if (pin?.by.includes(top.file)) notes.push("pins this file's contract");
  if (rest.length > 0) notes.push(`${rest.length} more ranked in --format json`);
  return [`${prefix}${run.text}`, `(${notes.join('; ')})`];
}

function runFirstLines(parts: PreflightParts): string[] {
  const many = parts.testsByFile.length > 1;
  return parts.testsByFile.flatMap((ft, i) => fileRunFirst(ft, parts.contract.files[i], many ? `${shownPath(ft.label)} → ` : ''));
}

/**
 * The Run first lines of the files with a direct answer only, for the short
 * "Nothing binds" answer: a file whose evidence ran out, or whose only test
 * imports nothing but its types, adds no line there.
 */
export function knownRunFirstLines(parts: PreflightParts): string[] {
  const many = parts.testsByFile.length > 1;
  return parts.testsByFile.flatMap((ft, i) => {
    const top = ft.tests[0];
    if (ft.unknown !== null || !top || top.typeOnly) return [];
    return fileRunFirst(ft, parts.contract.files[i], many ? `${shownPath(ft.label)} → ` : '');
  });
}

function freshLine(fresh: PreflightFresh, many: boolean): string {
  if (!fresh.available) return `unknown (${fresh.reason ?? NOT_A_WORK_TREE})`;
  const head = fresh.head ? `HEAD ${fresh.head.slice(0, 7)}` : 'no commits yet';
  const on = fresh.branch === 'HEAD' ? ' (detached)' : fresh.branch ? ` on ${fresh.branch}` : '';
  let tree = 'tree clean';
  if (fresh.dirty) {
    tree = `${fresh.dirtyCount} dirty file${fresh.dirtyCount === 1 ? '' : 's'}`;
    if (fresh.dirtyRequested.length > 0) {
      tree += many ? ` (incl. ${fresh.dirtyRequested.join(', ')})` : ' (incl. this file)';
    }
  }
  return `${head}${on}, ${tree}, checked live`;
}

/** `alsoChangesLines` under their label; empty when there is no line. */
export function alsoChangesBlock(parts: Partial<Pick<PreflightParts, 'history'>>): string[] {
  return alsoChangesLines(parts).map((l, i) => `${i === 0 ? 'Also changes: ' : '              '}${l}`);
}

/** The Contract, Run first, Also changes and Fresh lines of the text answer. */
export function formatPreflightParts(parts: PreflightParts, labels: string[]): string[] {
  const out: string[] = [];
  const block = (label: string, lines: string[]) => lines.forEach((l, i) => out.push(`${i === 0 ? label : PAD}${l}`));
  block('Contract:  ', contractLines(parts.contract, labels));
  block('Run first: ', runFirstLines(parts));
  out.push(...alsoChangesBlock(parts));
  block('Fresh:     ', [freshLine(parts.fresh, labels.length > 1)]);
  return out;
}

interface RuleLike {
  module: string;
  file: string;
}

interface PathRuleLike extends RuleLike {
  line: number;
  names: string;
}

interface UnreadableLike {
  module: string;
  reason: string;
}

/**
 * What to do next, strongest first: make room before writing into a file
 * near its ceiling, read the rules that bind it, classify the version bump,
 * run the first test. Only actions the evidence supports; empty when none.
 * Rules of a module in `taskModules` (loaded only for the task, #460) are
 * listed after the binding ones and say so, since they do not bind the files;
 * so does the fix action for such a module that cannot be parsed.
 */
export function preflightNextActions(
  rules: RuleLike[],
  ceilings: FileCeiling[],
  unreadable: UnreadableLike[],
  parts: PreflightParts,
  taskModules: string[] = [],
  pathRules: PathRuleLike[] = [],
): string[] {
  const out: string[] = [];
  for (const c of ceilings) {
    out.push(c.status === 'pass' && c.headroom > 0
      ? `Keep ${c.file} within ${c.headroom} more lines (${c.metric} ${c.value}/${c.ceiling}), or extract first`
      : `Extract before writing into ${c.file}: ${c.metric} is at ${c.value}/${c.ceiling} [${c.status}]`);
  }
  for (const r of pathRules) out.push(`Follow the rule in ${r.module} that names ${r.names} (${r.file}:${r.line})`);
  const byModule = new Map<string, RuleLike[]>();
  for (const r of rules) byModule.set(r.module, [...(byModule.get(r.module) ?? []), r]);
  const follow = (mod: string, list: RuleLike[]) =>
    `Follow the ${list.length} load-bearing rule${list.length === 1 ? '' : 's'} in ${mod} (${list[0].file})`;
  const forTask = [...byModule].filter(([mod]) => taskModules.includes(mod));
  for (const [mod, list] of byModule) if (!taskModules.includes(mod)) out.push(follow(mod, list));
  for (const [mod, list] of forTask) out.push(`${follow(mod, list)}, loaded for the task (they do not bind these files)`);
  for (const u of unreadable) {
    const note = taskModules.includes(u.module) ? ' (loaded for the task; it does not bind these files)' : '';
    out.push(`Fix ${u.module} so its rules can be read${note}: ${u.reason}`);
  }
  const { contract, testsByFile } = parts;
  if (contract.pinned === true) {
    const what = contract.surfaces.length > 0 ? contract.surfaces.join(' and ') : 'behaviour';
    out.push(`Treat changes to ${what} as a contract change (pinned by ${contract.by.map(base).join(', ')}): ${contract.guidance}`);
  }
  const many = testsByFile.length > 1;
  for (const ft of testsByFile) {
    // The best test that is not weak: one that only a commit or two of history names is no action (#437).
    const top = ft.tests.find(t => !t.weak);
    if (ft.unknown !== null || !top) continue;
    const label = many ? ` for ${shownPath(ft.label)}` : '';
    // A test that imports only the file's types may not run its code: not an action to take first.
    if (top.typeOnly) continue;
    const from = top.commandDir ? `, from ${shownPath(top.commandDir)}` : '';
    out.push(top.command !== null
      ? `Run ${top.command} first${from}${label}: ${top.reason}`
      : `The first test${label} is ${displayName(top.file)}, with no command shown because ${noCommandReason(top.commandNote)}: ${top.reason}`);
  }
  for (const h of parts.history ?? []) {
    // What history shows, not an order: the companion may not need a change this time.
    if (h.alsoChanges.length > 0) out.push(`Check whether ${h.alsoChanges.map(c => shownPath(c.file)).join(', ')} need${h.alsoChanges.length === 1 ? 's' : ''} a change too: ${h.alsoChanges.length === 1 ? 'it' : 'they'} changed in the same commits as ${shownPath(h.file)} (${h.alsoChanges.map(c => `${c.together} of ${c.of}`).join(', ')})`);
  }
  return out;
}
