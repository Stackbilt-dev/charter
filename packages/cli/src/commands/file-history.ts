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

export interface HistoryOptions {
  /** Read the history as of this commit (default HEAD). For replaying the answer on past commits. */
  rev?: string;
}

const CLEAN_ENV_KEYS = ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'];

/** git's stdout, or `{ error }` with what it wrote to stderr (in English: LC_ALL=C). */
function git(root: string, args: string[]): string | { error: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const k of CLEAN_ENV_KEYS) delete env[k];
  try {
    return execFileSync('git', args, {
      cwd: root, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, windowsHide: true,
    });
  } catch (err) {
    return { error: String((err as { stderr?: unknown }).stderr ?? '') };
  }
}

/** The arguments of the one `git log` (after `git`); `rel` is a literal path. */
export function historyLogArgs(rel: string, rev = 'HEAD'): string[] {
  return [
    '--literal-pathspecs', '-c', 'core.quotepath=false', 'log', '--no-merges', '--no-renames', '--full-diff',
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
  const out = git(root, historyLogArgs(rel, options.rev));
  if (typeof out === 'string') return { commits: parseHistoryLog(out), unknown: null };
  // One process per file, also when it fails: the reason is in what git said.
  if (/not a git repository/i.test(out.error)) return { commits: [], unknown: 'not a git work tree' };
  if (/does not have any commits yet|bad revision|unknown revision|bad default revision/i.test(out.error)) return { commits: [], unknown: 'no commits yet' };
  return { commits: [], unknown: 'git log failed or took over 5 s' };
}

/**
 * True when the clone's history is cut off (`git clone --depth`): git keeps
 * the cut-off commits in a `shallow` file in the repository's common
 * directory. Read from disk, so it costs no process.
 */
export function isShallow(root: string): boolean {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) {
      // A linked work tree or a submodule: `.git` is a file that names the real directory.
      const named = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'))?.[1].trim();
      if (!named) return false;
      gitDir = path.resolve(root, named);
      try {
        gitDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
      } catch {
        // no commondir: a submodule's own directory
      }
    }
    return fs.statSync(path.join(gitDir, 'shallow')).size > 0;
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
 */
export function fileHistory(
  root: string,
  rel: string | null,
  label: string,
  exists: (file: string) => boolean,
  log?: HistoryLog,
): FileHistory {
  const unknown = (reason: string, commits = 0, counted = 0): FileHistory =>
    ({ file: label, status: 'unknown', reason, commits, counted, alsoChanges: [], reproduce: null });
  if (rel === null) return unknown('the path is outside the repository');
  const read = log ?? readHistoryLog(root, rel);
  if (read.unknown !== null) return unknown(read.unknown);
  const commits = read.commits;
  const counted = commits.filter(c => !c.bulk).length;
  if (commits.length === 0) return unknown('new file: no commit touches it yet');
  const also = alsoChanges(commits, rel, exists);
  // A cut-off history is too short to say "no companion" only when little of it is left.
  if (also.length === 0 && counted < HALF_LIFE && isShallow(root)) {
    return unknown(`shallow clone: only ${commits.length} commit${commits.length === 1 ? '' : 's'} of this file ${commits.length === 1 ? 'is' : 'are'} here; git fetch --unshallow gives the rest`, commits.length, counted);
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
