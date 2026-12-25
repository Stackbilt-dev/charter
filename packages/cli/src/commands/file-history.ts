/**
 * What a file's own git history shows (#437): the files that changed in the
 * same commits, with counts a reader can check with git.
 *
 * One `git log` per file, no cache: the last 200 non-merge commits that touch
 * the file, each with every file it changed (`--full-diff`). `--no-renames`
 * matters: on a partial clone, rename detection fetches blobs.
 *
 * Measured on 14 public repositories (and replayed on 8 more): a companion is
 * shown only with at least 5 commits together and a recency-weighted share of
 * at least 0.7 (weights halve every 30 commits of the file). Commits that
 * change more than 30 files (sweeps, a shallow clone's cut-off commit) do not
 * count toward that evidence. Below it the answer says nothing: a weaker line
 * is wrong too often.
 *
 * The file name reaches git as one argument after `--`, with
 * `--literal-pathspecs`, and no shell: `:(glob)`, `*` and a leading `-` are
 * read as plain characters.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SAFE_GIT_CONFIG, safeGitEnv } from '../git-safe';

/** Commits of the file that are read, newest first. */
export const HISTORY_WINDOW = 200;
/** A commit that changes more files than this is a sweep: no evidence. */
export const BULK_FILES = 30;
/** Weights halve every this many commits of the file. */
export const HALF_LIFE = 30;
export const MIN_TOGETHER = 5;
export const MIN_CONFIDENCE = 0.7;
export const MAX_ALSO_CHANGES = 3;
const GIT_TIMEOUT_MS = 5000;

/** One non-merge commit that touches the file: the files it changed (deletions left out). */
export interface HistoryCommit {
  sha: string;
  files: string[];
  /** True when the commit changes more than BULK_FILES files. */
  bulk: boolean;
}

export interface HistoryLog {
  /** Newest first; at most HISTORY_WINDOW. */
  commits: HistoryCommit[];
  /** Why there is no history to read; null when `commits` is the answer. */
  unknown: string | null;
}

export interface CoChange {
  /** Repo-relative path of the companion. */
  file: string;
  /** Commits, of `of`, that also changed this file. Reproduce: see `reproduce`. */
  together: number;
  /** Non-merge commits that touch the asked file, at most HISTORY_WINDOW. */
  of: number;
  /** Recency-weighted share of the asked file's commits (sweeps left out) that changed this file too, 0..1. */
  confidence: number;
}

export interface FileHistory {
  /** The asked file, as shown. */
  file: string;
  /** 'ok': the history was read (`alsoChanges` may be empty: no companion is strong enough). */
  status: 'ok' | 'unknown';
  /** Why the history says nothing; null when status is 'ok'. */
  reason: string | null;
  /** Non-merge commits that touch the file, at most HISTORY_WINDOW. */
  commits: number;
  /** Those that change at most BULK_FILES files: the evidence the thresholds use. */
  counted: number;
  alsoChanges: CoChange[];
  /** A git command that prints the commits behind the counts; null when unknown. */
  reproduce: string | null;
}

export interface HistoryBudget {
  until: number;
}

/** A budget of GIT_TIMEOUT_MS for all the reads of one answer, however many files it has. */
export function historyBudget(ms: number = GIT_TIMEOUT_MS): HistoryBudget {
  return { until: Date.now() + ms };
}

export interface HistoryOptions {
  /** Read the history as of this commit (default HEAD). For replaying the answer on past commits. */
  rev?: string;
  /**
   * A time limit shared by several reads (`until`: a `Date.now()` value). A
   * read that starts after it, or is cut off by it, answers `unknown`.
   */
  budget?: HistoryBudget;
}

/**
 * Variables that would point git at another repository or index (a hook sets
 * them), or change how it reads a path.
 */
const CLEAN_ENV_KEYS = [
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_EXTERNAL_DIFF',
];

interface GitFailure {
  /** What git wrote to stderr. */
  error: string;
  timedOut: boolean;
}

/**
 * git's stdout, or what it wrote to stderr (in English: LC_ALL=C).
 * GIT_NO_LAZY_FETCH (git 2.45 and later) keeps a partial clone from fetching
 * the objects it lacks: reading history must not reach the network or write
 * into `.git`. An older git ignores it, which `treelessFilter` covers.
 */
function git(root: string, args: string[], timeout: number): string | GitFailure {
  const env: NodeJS.ProcessEnv = { ...safeGitEnv(), LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const k of CLEAN_ENV_KEYS) delete env[k];
  try {
    return execFileSync('git', args, {
      cwd: root, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true,
    });
  } catch (err) {
    const e = err as { stderr?: unknown; code?: string; killed?: boolean; signal?: string | null };
    if (e.code === 'ENOENT') return { error: GIT_MISSING, timedOut: false };
    return { error: String(e.stderr ?? ''), timedOut: e.code === 'ETIMEDOUT' || e.killed === true || e.signal === 'SIGTERM' };
  }
}

/**
 * The arguments of the one `git log` (after `git`); `rel` is a literal path.
 * A user's or a repository's config must not change the output or start a
 * program, so what could is pinned:
 *   log.follow          fails with a literal pathspec ("--follow requires exactly one pathspec")
 *   log.showSignature   runs gpg.program once per commit (--no-show-signature)
 *   diff.renames        --no-renames (rename detection also fetches blobs in a partial clone)
 *   diff.ignoreSubmodules  would hide a changed submodule
 *   core.fsmonitor, hooks, core.pager, diff.external, textconv: programs; none may run (../git-safe.ts)
 *   core.quotePath      paths are raw (and -z does not quote)
 * log.mailmap, log.diffMerges and i18n.logOutputEncoding do not reach this
 * output (%H and raw paths, no merges). Replace refs and grafts are left on:
 * the answer is the history `git log` shows the user.
 */
export function historyLogArgs(rel: string, rev = 'HEAD'): string[] {
  return [
    '--literal-pathspecs', '--no-pager',
    '-c', 'core.quotepath=false', '-c', 'log.follow=false', '-c', 'log.showSignature=false',
    '-c', 'diff.ignoreSubmodules=none', ...SAFE_GIT_CONFIG,
    'log', '--no-merges', '--no-renames', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--full-diff',
    '--name-status', '-z', '--format=%x01%H', '-n', String(HISTORY_WINDOW), rev, '--', rel,
  ];
}

/** Parse `git log --name-status -z --format=%x01%H`. */
export function parseHistoryLog(out: string): HistoryCommit[] {
  const commits: HistoryCommit[] = [];
  for (const record of out.split('\x01')) {
    const tokens = record.split('\0');
    const sha = (tokens.shift() ?? '').trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const files: string[] = [];
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const status = tokens[i].trim();
      // A deletion is not a change to a file an edit could need.
      if (status && status !== 'D') files.push(tokens[i + 1]);
    }
    commits.push({ sha, files, bulk: files.length > BULK_FILES });
  }
  return commits;
}

/**
 * The file's commits, newest first. `rel` is repo-relative with `/`.
 * `unknown` says why when git gives nothing: not a work tree, no commit yet,
 * or a read that failed or took too long.
 */
export function readHistoryLog(root: string, rel: string, options: HistoryOptions = {}): HistoryLog {
  const no = (unknown: string): HistoryLog => ({ commits: [], unknown });
  // Without its trees a clone has no history to read locally; do not start git at all (an old git would fetch).
  if (treelessFilter(root)) return no(PARTIAL_CLONE);
  const budget = options.budget;
  const left = budget ? budget.until - Date.now() : GIT_TIMEOUT_MS;
  if (left <= 0) return no(BUDGET_USED);
  const out = git(root, historyLogArgs(rel, options.rev), Math.min(GIT_TIMEOUT_MS, Math.max(1, left)));
  if (typeof out === 'string') return { commits: parseHistoryLog(out), unknown: null };
  if (out.error === GIT_MISSING) return no(GIT_MISSING);
  if (out.timedOut) return no(budget && budget.until - Date.now() <= 0 ? BUDGET_USED : 'git log took over 5 s');
  // One process per file, also when it fails: the reason is what git said.
  const first = out.error.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';
  if (/not a git repository/i.test(first)) return no(NOT_A_WORK_TREE);
  if (/does not have any commits yet|bad revision 'HEAD'|bad default revision 'HEAD'|ambiguous argument 'HEAD'/i.test(first)) return no('no commits yet');
  if (/promisor|lazy fetch|could not fetch|missing (tree|blob|commit)|unable to read (tree|sha1)/i.test(out.error)) return no(PARTIAL_CLONE);
  return no(first === '' ? 'git log failed' : `git log failed: ${escapeLine(first)}`);
}

/**
 * The folder below `root` that holds `rel` and has a `.git` of its own (a
 * submodule or a nested clone), or null. The outer repository's log has no
 * commit for a file in it.
 */
export function nestedRepository(root: string, rel: string): string | null {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    if (fs.existsSync(path.join(root, dir, '.git'))) return dir;
  }
  return null;
}

/** The reason when the `git` program cannot be started. */
export const GIT_MISSING = 'git is not installed, or not on PATH';
/** The reason outside a git repository. */
export const NOT_A_WORK_TREE = 'not a git work tree';
/** The reason for a clone whose objects are not all here. */
export const PARTIAL_CLONE = 'partial clone: the history is not all in this clone, and Charter does not fetch it';
/** The reason once a shared time budget (`HistoryOptions.budget`) is spent. */
export const BUDGET_USED = 'the time allowed for reading git history was used up by the files before this one';

/** One line of git's stderr as plain ASCII, at most 160 characters: nothing a terminal or a shell acts on. */
function escapeLine(line: string): string {
  const cut = line.length > 160 ? `${line.slice(0, 157)}...` : line;
  return cut.replace(/[^\x20-\x7e]|[`$]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** The repository's common git directory, from the work tree's `.git` (a folder, or a file that names it); null when there is none. */
function commonGitDir(root: string): string | null {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) {
      // A linked work tree or a submodule: `.git` is a file that names the real directory.
      const named = /^gitdir:[ \t]*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'))?.[1].trim();
      if (!named) return null;
      gitDir = path.resolve(root, named);
      try {
        gitDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
      } catch {
        // no commondir: a submodule's own directory
      }
    }
    return gitDir;
  } catch {
    return null;
  }
}

/**
 * True when the clone was made without its trees (`--filter=tree:0` or
 * `tree:<n>`): the repository's config says so. Such a clone cannot list a
 * past commit's files without fetching.
 */
export function treelessFilter(root: string): boolean {
  const dir = commonGitDir(root);
  if (dir === null) return false;
  try {
    // `[ \t]*`, not `\s*`: with the m flag `\s*` runs over blank lines from every line start (quadratic).
    return /^[ \t]*partialclonefilter[ \t]*=[ \t]*"?tree:/mi.test(fs.readFileSync(path.join(dir, 'config'), 'utf8'));
  } catch {
    return false;
  }
}

/**
 * True when the clone's history is cut off (`git clone --depth`): git keeps
 * the cut-off commits in a `shallow` file in the repository's common
 * directory. Read from disk, so it costs no process.
 */
export function isShallow(root: string): boolean {
  const dir = commonGitDir(root);
  if (dir === null) return false;
  try {
    return fs.statSync(path.join(dir, 'shallow')).size > 0;
  } catch {
    return false;
  }
}

export interface PairEvidence {
  /** Commits together, sweeps left out: what the threshold reads. */
  support: number;
  /** Commits together, every commit of the window: what is printed. */
  together: number;
  confidence: number;
}

/**
 * For every file that changed with the asked one: counts and the
 * recency-weighted share. `self` is left out.
 */
export function pairEvidence(commits: readonly HistoryCommit[], self: string): Map<string, PairEvidence> {
  const out = new Map<string, PairEvidence & { weight: number }>();
  let total = 0;
  let i = 0;
  for (const c of commits) {
    const w = c.bulk ? 0 : Math.pow(0.5, i / HALF_LIFE);
    if (!c.bulk) { total += w; i++; }
    for (const f of new Set(c.files)) {
      if (f === self) continue;
      let e = out.get(f);
      if (!e) out.set(f, e = { support: 0, together: 0, confidence: 0, weight: 0 });
      e.together++;
      if (!c.bulk) { e.support++; e.weight += w; }
    }
  }
  for (const e of out.values()) e.confidence = total > 0 ? e.weight / total : 0;
  return out;
}

/**
 * The companions strong enough to show, strongest first, at most
 * MAX_ALSO_CHANGES. `exists` says whether a path is still in the repository:
 * a deleted file cannot change again.
 */
export function alsoChanges(commits: readonly HistoryCommit[], self: string, exists: (file: string) => boolean): CoChange[] {
  const of = commits.length;
  return [...pairEvidence(commits, self)]
    .filter(([file, e]) => e.support >= MIN_TOGETHER && e.confidence >= MIN_CONFIDENCE && exists(file))
    .sort((a, b) => b[1].confidence - a[1].confidence || b[1].support - a[1].support || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_ALSO_CHANGES)
    .map(([file, e]) => ({ file, together: e.together, of, confidence: Math.round(e.confidence * 100) / 100 }));
}

/** `rel` quoted for display in the reproduce command, or null when no shell reads it the same way. */
function plainArg(rel: string): string | null {
  if (/^[A-Za-z0-9_./@+=,-]+$/.test(rel) && !rel.startsWith('-')) return rel;
  return /^[A-Za-z0-9_./@+=, -]+$/.test(rel) && !rel.startsWith('-') ? `"${rel}"` : null;
}

/**
 * The history answer for one file. `rel` null: the path is outside the
 * repository. `log` is the file's `readHistoryLog`, passed in when the caller
 * already has it. Says `unknown` with the reason for a file with no commit,
 * and for a shallow clone whose history is too short to show anything.
 * `onDisk` says whether the asked path exists, so a path that is nowhere is
 * not called a new file.
 */
export function fileHistory(
  root: string,
  rel: string | null,
  label: string,
  exists: (file: string) => boolean,
  log?: HistoryLog,
  onDisk?: (rel: string) => boolean,
): FileHistory {
  const unknown = (reason: string, commits = 0, counted = 0): FileHistory =>
    ({ file: label, status: 'unknown', reason, commits, counted, alsoChanges: [], reproduce: null });
  if (rel === null) return unknown('the path is outside the repository');
  const nested = nestedRepository(root, rel);
  if (nested !== null) return unknown(`${nested} is a repository of its own (a submodule or a clone): its history is read when Charter is run inside it`);
  const read = log ?? readHistoryLog(root, rel);
  if (read.unknown !== null) return unknown(read.unknown);
  const commits = read.commits;
  const counted = commits.filter(c => !c.bulk).length;
  if (commits.length === 0) return unknown(onDisk?.(rel) === false ? 'no such file, and no commit touches this path' : 'new file: no commit touches it yet');
  const also = alsoChanges(commits, rel, exists);
  // A cut-off history is too short to say "no companion" only when little of it is left.
  if (also.length === 0 && counted < HALF_LIFE && isShallow(root)) {
    const n = commits.length;
    return unknown(`shallow clone: ${n} commit${n === 1 ? '' : 's'} of this file ${n === 1 ? 'is' : 'are'} here, and older ones may be cut off (git fetch --unshallow fetches them)`, n, counted);
  }
  const arg = plainArg(rel);
  return {
    file: label,
    status: 'ok',
    reason: null,
    commits: commits.length,
    counted,
    alsoChanges: also,
    reproduce: arg === null ? null : `git log --no-merges --no-renames --full-diff --name-only -n ${HISTORY_WINDOW} --format=%h -- ${arg}`,
  };
}

/** `(changed together in 28 of this file's last 40 commits)`. */
export function togetherText(c: Pick<CoChange, 'together' | 'of'>): string {
  return c.of === 1 ? 'changed together in its only commit' : `changed together in ${c.together} of this file's last ${c.of} commits`;
}
