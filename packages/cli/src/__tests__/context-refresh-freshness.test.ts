import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { contextRefreshCommand } from '../commands/context-refresh';
import { loadCharterContextSnapshot } from '../commands/serve';
import { assessSnapshotFreshness, readGitFingerprint } from '../commands/git-fingerprint';

const options: CLIOptions = {
  configPath: '.charter',
  format: 'json',
  ciMode: false,
  yes: false,
};

const originalCwd = process.cwd();
const tempDirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/** Repo with one commit on `main`, refreshed once so a snapshot exists. */
async function makeRefreshedRepo(): Promise<string> {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-freshness-test-')));
  tempDirs.push(tmp);
  process.chdir(tmp);
  git(tmp, 'init', '-q', '-b', 'main');
  git(tmp, 'config', 'user.email', 'test@example.com');
  git(tmp, 'config', 'user.name', 'Test User');
  git(tmp, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n', 'utf8');
  git(tmp, 'add', 'a.txt');
  git(tmp, 'commit', '-q', '-m', 'init');
  await runOnce(['--sources', 'git']);
  return tmp;
}

/** Each case spawns many real git processes; the default 5s flakes under parallel load on Windows. */
const GIT_TEST_TIMEOUT_MS = 20_000;

/** What index.ts does after every command: append to `<configPath>/telemetry/events.ndjson` (cwd-relative). */
function appendTelemetry(configPath: string): void {
  const dir = path.join(configPath, 'telemetry');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'events.ndjson'), `${JSON.stringify({ t: Date.now(), r: Math.random() })}\n`, 'utf8');
}

/** Same for the repo-intel cache, which lives at `<cwd>/.charter/repo-intel/`. */
function touchRepoIntel(): void {
  const dir = path.join('.charter', 'repo-intel');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ t: Math.random() }), 'utf8');
}

async function runOnce(extra: string[] = ['--once', '--ttl-minutes', '60'], opts: CLIOptions = options): Promise<{ status: string; reason: string }> {
  const logs: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((value?: unknown) => {
    logs.push(String(value ?? ''));
  });
  try {
    const code = await contextRefreshCommand(opts, extra);
    expect(code).toBe(0);
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(logs[0]) as { status: string; reason: string };
}

function readSnapshot(tmp: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(tmp, '.ai', 'context.snapshot.json'), 'utf8'));
}

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('context-refresh --once freshness fingerprint (#440)', { timeout: GIT_TEST_TIMEOUT_MS }, () => {
  it('unchanged repo takes the cheap skip path, and the snapshot stores the full HEAD SHA', async () => {
    const tmp = await makeRefreshedRepo();
    const snap = readSnapshot(tmp);
    const head = git(tmp, 'rev-parse', 'HEAD');
    expect(snap.sources.git.head).toBe(head);
    expect(snap.gitFingerprint.head).toBe(head);
    expect(snap.gitFingerprint.branch).toBe('main');
    // Charter's own generated files do not count as dirty.
    expect(snap.gitFingerprint.dirty).toBe(false);
    expect(snap.stale).toBe(false);
    expect(snap.staleReasons).toEqual([]);
    expect(snap.staleCheckedLive).toBe(false);

    const payload = await runOnce();
    expect(payload.status).toBe('skipped');
    expect(payload.reason).toBe('fresh_snapshot');

    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.stale).toBe(false);
    expect(served.staleReasons).toEqual([]);
    expect((served.snapshot as { staleCheckedLive: boolean }).staleCheckedLive).toBe(true);
  });

  it('refresh from a subdirectory never invalidates itself via telemetry or repo-intel writes', async () => {
    const tmp = await makeRefreshedRepo();
    const sub = path.join(tmp, 'sub');
    fs.mkdirSync(sub);
    process.chdir(sub);
    appendTelemetry(options.configPath);
    expect((await runOnce(['--sources', 'git'])).status).toBe('ok');
    appendTelemetry(options.configPath);
    touchRepoIntel();

    const stored = JSON.parse(fs.readFileSync(path.join(sub, '.ai', 'context.snapshot.json'), 'utf8'));
    expect(stored.gitFingerprint.ignored).toEqual(expect.arrayContaining(['sub/.charter/telemetry/', 'sub/.charter/repo-intel/']));

    const served = await loadCharterContextSnapshot(options, path.join(sub, '.ai'));
    expect(served.staleReasons).toEqual([]);
    for (let i = 0; i < 3; i++) {
      expect((await runOnce()).status).toBe('skipped');
      appendTelemetry(options.configPath);
    }
  });

  it('refresh with a non-default --config ignores that config dir telemetry', async () => {
    const tmp = await makeRefreshedRepo();
    const cfgOptions: CLIOptions = { ...options, configPath: 'cfg' };
    appendTelemetry('cfg');
    expect((await runOnce(['--sources', 'git'], cfgOptions)).status).toBe('ok');
    appendTelemetry('cfg');
    expect((await runOnce(undefined, cfgOptions)).status).toBe('skipped');
    expect(readSnapshot(tmp).gitFingerprint.ignored).toContain('cfg/telemetry/');

    // A real edit is still caught.
    fs.appendFileSync(path.join(tmp, 'a.txt'), 'x\n', 'utf8');
    expect((await runOnce(undefined, cfgOptions)).status).toBe('ok');
  });

  it('serve judges freshness against the repo holding aiDir, not process.cwd()', async () => {
    const tmp = await makeRefreshedRepo();
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-freshness-elsewhere-'));
    tempDirs.push(elsewhere);
    process.chdir(elsewhere);
    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.stale).toBe(false);
    expect(served.staleReasons).toEqual([]);
  });

  it('names already-dirty files whose contents changed', async () => {
    const tmp = await makeRefreshedRepo();
    fs.appendFileSync(path.join(tmp, 'a.txt'), 'one\n', 'utf8');
    expect((await runOnce()).status).toBe('ok');
    fs.appendFileSync(path.join(tmp, 'a.txt'), 'two-longer\n', 'utf8');

    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.staleReasons).toEqual(['dirty_files_changed: 1 -> 1 (modified since snapshot: a.txt)']);

    expect((await runOnce()).status).toBe('ok');
    git(tmp, 'checkout', '--', 'a.txt');
    const cleaned = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(cleaned.staleReasons).toEqual(['dirty_files_changed: 1 -> 0 (clean: a.txt)']);
  });

  it('branch switch at the same SHA refreshes', async () => {
    const tmp = await makeRefreshedRepo();
    git(tmp, 'checkout', '-q', '-b', 'scratch/x');

    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.stale).toBe(true);
    expect(served.staleReasons.join('\n')).toContain('branch_changed: main -> scratch/x');
    expect((served.snapshot as { stale: boolean }).stale).toBe(true);

    const payload = await runOnce();
    expect(payload.status).toBe('ok');
    expect(readSnapshot(tmp).sources.git.branch).toBe('scratch/x');
  });

  it('a new commit on the same branch refreshes', async () => {
    const tmp = await makeRefreshedRepo();
    fs.writeFileSync(path.join(tmp, 'b.txt'), 'b\n', 'utf8');
    git(tmp, 'add', 'b.txt');
    git(tmp, 'commit', '-q', '-m', 'second');

    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.stale).toBe(true);
    expect(served.staleReasons.some((r) => r.startsWith('head_changed:'))).toBe(true);

    const payload = await runOnce();
    expect(payload.status).toBe('ok');
    expect(readSnapshot(tmp).sources.git.head).toBe(git(tmp, 'rev-parse', 'HEAD'));
  });

  it('a dirty-file edit refreshes', async () => {
    const tmp = await makeRefreshedRepo();
    fs.appendFileSync(path.join(tmp, 'a.txt'), '// wip\n', 'utf8');

    const served = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'));
    expect(served.stale).toBe(true);
    expect(served.staleReasons.join('\n')).toContain('dirty_files_changed: 0 -> 1 (new: a.txt)');

    const payload = await runOnce();
    expect(payload.status).toBe('ok');
    const snap = readSnapshot(tmp);
    expect(snap.gitFingerprint.dirtyFiles).toEqual(['a.txt']);

    // Refreshing does not invalidate itself: the next --once skips again.
    const again = await runOnce();
    expect(again.status).toBe('skipped');
  });

  it('refreshes a legacy snapshot that has no fingerprint', async () => {
    const tmp = await makeRefreshedRepo();
    const snap = readSnapshot(tmp);
    delete snap.gitFingerprint;
    fs.writeFileSync(path.join(tmp, '.ai', 'context.snapshot.json'), JSON.stringify(snap), 'utf8');

    expect(assessSnapshotFreshness(snap, tmp).staleReasons[0]).toMatch(/^no_fingerprint:/);
    const payload = await runOnce();
    expect(payload.status).toBe('ok');
  });
});

describe('readGitFingerprint', { timeout: GIT_TEST_TIMEOUT_MS }, () => {
  it('returns live branch, full head and dirty set, ignoring generated files', async () => {
    const tmp = await makeRefreshedRepo();
    fs.mkdirSync(path.join(tmp, '.charter', 'telemetry'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.charter', 'telemetry', 'events.ndjson'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'new file.txt'), 'x\n', 'utf8');
    git(tmp, 'mv', 'a.txt', 'renamed.txt');

    const fp = readGitFingerprint(tmp);
    expect(fp.available).toBe(true);
    expect(fp.checkedLive).toBe(true);
    expect(fp.branch).toBe('main');
    expect(fp.head).toBe(git(tmp, 'rev-parse', 'HEAD'));
    expect(fp.dirty).toBe(true);
    expect(fp.dirtyFiles).toEqual(['new file.txt', 'renamed.txt']);
  });

  it('reports unavailable outside a git work tree', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-freshness-nogit-'));
    tempDirs.push(tmp);
    const fp = readGitFingerprint(tmp);
    expect(fp.available).toBe(false);
    expect(fp.head).toBeNull();
    expect(fp.checkedLive).toBe(true);
  });
});

describe('a crafted snapshot in a cloned repo', () => {
  it('never makes context-refresh --once or charter_context resolve a stored network path', async () => {
    const tmp = await makeRefreshedRepo();
    const snapshot = readSnapshot(tmp);
    snapshot.gitFingerprint.ignored.push('\\\\host.invalid\\s\\x', '//host.invalid/s/x');
    fs.writeFileSync(path.join(tmp, '.ai', 'context.snapshot.json'), JSON.stringify(snapshot), 'utf8');

    // Stubbed so that a regression fails here without contacting anything.
    const native = fs.realpathSync.native;
    const resolved: string[] = [];
    const spy = vi.spyOn(fs.realpathSync, 'native').mockImplementation(((p: string) => {
      resolved.push(String(p));
      if (String(p).includes('host.invalid')) throw new Error('stub');
      return native(p);
    }) as typeof fs.realpathSync.native);
    try {
      expect((await runOnce()).status).toBe('skipped');
      const result = await loadCharterContextSnapshot(options, path.join(tmp, '.ai'), { refresh: false });
      expect(result.stale).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved.filter(p => p.includes('host.invalid'))).toEqual([]);
  }, GIT_TEST_TIMEOUT_MS);
});
