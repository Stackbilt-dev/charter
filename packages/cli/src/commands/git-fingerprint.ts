/**
 * Git fingerprint: a cheap, local, live read of branch, full HEAD SHA and the
 * dirty-file set, used to decide whether a stored context snapshot still
 * describes the working tree (#440).
 *
 * Charter's own generated files (context snapshot, context.adf, telemetry,
 * repo-intel cache) are excluded from the dirty set so a refresh never
 * invalidates itself.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { GENERATED_CONTEXT_FILES, REPO_INTEL_DIR } from './generated-context';
import { SAFE_GIT_CONFIG, safeGitEnv } from '../git-safe';
import { isAbsoluteAnywhere, trimTrailing } from '../untrusted-path';

/** Root-relative paths (or directory prefixes ending in '/') Charter writes itself. */
export const GENERATED_PATHS: readonly string[] = [
  ...GENERATED_CONTEXT_FILES.map(file => `.ai/${file}`),
  '.charter/telemetry/',
  `${REPO_INTEL_DIR}/`,
];

const STORED_DIRTY_LIMIT = 50;
/** Most ignore paths taken from a stored fingerprint; Charter writes about five. */
const STORED_IGNORED_LIMIT = 50;

export interface GitFingerprint {
  /** False when cwd is not inside a git work tree (or git is missing). */
  available: boolean;
  /** Absolute repo root, forward slashes. */
  root: string | null;
  /** Full HEAD SHA; null before the first commit. */
  head: string | null;
  /** Branch name, or 'HEAD' when detached. */
  branch: string | null;
  dirty: boolean;
  /** Sorted root-relative dirty paths, generated files excluded. */
  dirtyFiles: string[];
  /** Hash over status code, path, size and mtime of each dirty file. */
  dirtyDigest: string;
  checkedLive: true;
}

/** Shape persisted in the snapshot as `gitFingerprint`. */
export interface StoredGitFingerprint {
  head: string | null;
  branch: string | null;
  dirty: boolean;
  dirtyCount: number;
  /** Capped sample of dirty paths, for readable stale reasons. */
  dirtyFiles: string[];
  dirtyDigest: string;
  /** Extra root-relative paths ignored when this fingerprint was taken. */
  ignored: string[];
}

export interface SnapshotFreshness {
  stale: boolean;
  staleReasons: string[];
  live: GitFingerprint;
}

export interface GitFingerprintOptions {
  /** Extra absolute or root-relative paths to exclude from the dirty set. */
  ignore?: string[];
  /**
   * The work tree's top level when the caller already has it from
   * `git rev-parse --show-toplevel`; skips that git process.
   */
  root?: string;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', [...SAFE_GIT_CONFIG, ...args], { cwd, env: safeGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/** Canonical absolute path (resolves symlinks and Windows 8.3 short names); the leaf may not exist yet. */
function canonical(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p));
    } catch {
      return path.resolve(p);
    }
  }
}

/**
 * Map extra ignore paths to root-relative forward-slash form; drop ones outside the repo.
 * A path ending in '/' or '\' is a directory prefix and keeps its trailing '/'.
 */
export function toRootRelative(root: string, paths: string[]): string[] {
  const out: string[] = [];
  const rootAbs = canonical(root);
  for (const p of paths) {
    const trimmed = trimTrailing(p, '/\\');
    const isDir = trimmed.length < p.length;
    let rel = toPosix(path.isAbsolute(trimmed) ? path.relative(rootAbs, canonical(trimmed)) : trimmed);
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) continue;
    if (isDir) rel += '/';
    out.push(rel);
  }
  return [...new Set(out)].sort();
}

/**
 * Directories Charter writes on every run that depend on cwd and `--config`, not the
 * repo root: `<configPath>/telemetry/` and `<cwd>/.charter/repo-intel/`. Returned as
 * absolute directory prefixes (trailing separator) for `GitFingerprintOptions.ignore`.
 */
export function charterRuntimeIgnorePaths(cwd: string, configPath: string): string[] {
  return [
    path.resolve(cwd, configPath, 'telemetry') + path.sep,
    path.resolve(cwd, '.charter', 'repo-intel') + path.sep,
  ];
}

/**
 * The ignore paths of a fingerprint read back from a snapshot file. A cloned repo can have
 * committed that file, so its content is not trusted: Charter stores only root-relative paths,
 * and an absolute one is dropped (see isAbsoluteAnywhere). The list is capped for the same reason.
 */
export function storedIgnorePaths(stored: StoredGitFingerprint | null): string[] {
  const ignored: unknown = stored?.ignored;
  if (!Array.isArray(ignored)) return [];
  return ignored
    .filter((p): p is string => typeof p === 'string' && !isAbsoluteAnywhere(p))
    .slice(0, STORED_IGNORED_LIMIT);
}

export function isIgnoredPath(rel: string, extra: readonly string[] = []): boolean {
  for (const entry of [...GENERATED_PATHS, ...extra]) {
    if (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry) return true;
  }
  return false;
}

function unavailable(): GitFingerprint {
  return {
    available: false, root: null, head: null, branch: null,
    dirty: false, dirtyFiles: [], dirtyDigest: '', checkedLive: true,
  };
}

/**
 * Read the live git fingerprint for `cwd`. Two git processes (one with `root`), no network.
 * Never throws: returns `available: false` outside a work tree.
 */
export function readGitFingerprint(cwd: string, opts: GitFingerprintOptions = {}): GitFingerprint {
  const top = opts.root ?? git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top || !top.trim()) return unavailable();
  const root = toPosix(top.trim());
  const status = git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  if (status === null) return unavailable();

  const extra = toRootRelative(root, opts.ignore ?? []);
  let head: string | null = null;
  let branch: string | null = null;
  const entries: Array<{ code: string; file: string }> = [];

  const records = status.split('\0');
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.startsWith('# branch.oid ')) {
      const oid = rec.slice('# branch.oid '.length).trim();
      head = oid === '(initial)' ? null : oid;
    } else if (rec.startsWith('# branch.head ')) {
      const name = rec.slice('# branch.head '.length).trim();
      branch = name === '(detached)' ? 'HEAD' : name;
    } else if (rec.startsWith('1 ') || rec.startsWith('u ')) {
      const parts = rec.split(' ');
      const fieldCount = rec.startsWith('1 ') ? 8 : 10;
      entries.push({ code: parts[1], file: parts.slice(fieldCount).join(' ') });
    } else if (rec.startsWith('2 ')) {
      const parts = rec.split(' ');
      entries.push({ code: parts[1], file: parts.slice(9).join(' ') });
      i++; // skip the original path record of a rename/copy
    } else if (rec.startsWith('? ')) {
      entries.push({ code: '??', file: rec.slice(2) });
    }
  }

  const kept = entries
    .filter((e) => e.file && !isIgnoredPath(e.file, extra))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const hash = createHash('sha1');
  for (const e of kept) {
    let stat = 'missing';
    try {
      const s = fs.statSync(path.join(root, e.file));
      stat = `${s.size}:${Math.floor(s.mtimeMs)}`;
    } catch { /* deleted file */ }
    hash.update(`${e.code} ${e.file} ${stat}\n`);
  }

  return {
    available: true,
    root,
    head,
    branch,
    dirty: kept.length > 0,
    dirtyFiles: kept.map((e) => e.file),
    dirtyDigest: hash.digest('hex'),
    checkedLive: true,
  };
}

/** Compact form persisted in the snapshot. */
export function toStoredFingerprint(fp: GitFingerprint, ignored: string[] = []): StoredGitFingerprint {
  return {
    head: fp.head,
    branch: fp.branch,
    dirty: fp.dirty,
    dirtyCount: fp.dirtyFiles.length,
    dirtyFiles: fp.dirtyFiles.slice(0, STORED_DIRTY_LIMIT),
    dirtyDigest: fp.dirtyDigest,
    ignored,
  };
}

function sampleList(files: string[]): string {
  return files.slice(0, 3).join(', ') + (files.length > 3 ? ', ...' : '');
}

function short(sha: string | null): string {
  return sha ? sha.slice(0, 7) : '(none)';
}

/** Reasons the stored fingerprint no longer matches live; empty when it matches. */
export function compareGitFingerprint(stored: StoredGitFingerprint, live: GitFingerprint): string[] {
  if (!live.available) return ['git_unavailable: live repository could not be read'];
  const reasons: string[] = [];
  if (stored.branch !== live.branch) {
    reasons.push(`branch_changed: ${stored.branch ?? '(none)'} -> ${live.branch ?? '(none)'}`);
  }
  if (stored.head !== live.head) {
    reasons.push(`head_changed: ${short(stored.head)} -> ${short(live.head)}`);
  }
  if (stored.dirtyDigest !== live.dirtyDigest) {
    const before = new Set(stored.dirtyFiles);
    const after = new Set(live.dirtyFiles);
    const added = live.dirtyFiles.filter((f) => !before.has(f));
    // Only judge removals when the stored sample was complete.
    const removed = stored.dirtyFiles.length === stored.dirtyCount
      ? stored.dirtyFiles.filter((f) => !after.has(f))
      : [];
    const details: string[] = [];
    if (added.length > 0) details.push(`new: ${sampleList(added)}`);
    if (removed.length > 0) details.push(`clean: ${sampleList(removed)}`);
    if (details.length === 0) {
      const changed = live.dirtyFiles.filter((f) => before.has(f));
      details.push(changed.length > 0
        ? `modified since snapshot: ${sampleList(changed)}`
        : 'dirty set changed');
    }
    reasons.push(`dirty_files_changed: ${stored.dirtyCount} -> ${live.dirtyFiles.length} (${details.join('; ')})`);
  }
  return reasons;
}

interface SnapshotLike {
  sourcesUsed?: unknown;
  expiresAt?: unknown;
  gitFingerprint?: StoredGitFingerprint | null;
}

/**
 * Decide whether a parsed context snapshot is stale against the live repo.
 * Git-backed snapshots are judged by fingerprint only; snapshots that also used
 * network sources (github, repo-intel) additionally go stale when their TTL expires.
 */
export function assessSnapshotFreshness(snapshot: unknown, cwd: string, now: number = Date.now()): SnapshotFreshness {
  const snap = (snapshot && typeof snapshot === 'object' ? snapshot : {}) as SnapshotLike;
  const stored = snap.gitFingerprint ?? null;
  const live = readGitFingerprint(cwd, { ignore: storedIgnorePaths(stored) });
  const sourcesUsed = Array.isArray(snap.sourcesUsed) ? (snap.sourcesUsed as string[]) : [];
  const reasons: string[] = [];

  if (stored) {
    reasons.push(...compareGitFingerprint(stored, live));
  } else if (sourcesUsed.includes('git')) {
    reasons.push('no_fingerprint: snapshot predates git fingerprinting; run charter context-refresh');
  }

  const networkSources = sourcesUsed.filter((s) => s !== 'git');
  const expiresMs = typeof snap.expiresAt === 'string' ? Date.parse(snap.expiresAt) : NaN;
  if (networkSources.length > 0 && Number.isFinite(expiresMs) && now > expiresMs) {
    reasons.push(`ttl_expired: ${networkSources.join(', ')} data older than its TTL`);
  }

  return { stale: reasons.length > 0, staleReasons: reasons, live };
}
