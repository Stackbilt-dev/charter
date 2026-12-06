/**
 * scripts/smart-commit.sh (#459): core.adf requires commits to go through
 * this script, so it must be able to make the commit an agent or
 * maintainer actually wants: a chosen message, body and trailers, with
 * the pre-commit hook still running. Runs the real script in a throwaway
 * git repository.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../../../scripts/smart-commit.sh');

/** A bash that can run the script. On Windows, plain `bash` may be WSL. */
function findBash(): string | null {
  const candidates = process.platform === 'win32'
    ? [
      path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    ]
    : ['bash'];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', '[[ ${BASH_VERSINFO[0]} -ge 4 ]]'], { encoding: 'utf-8' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

const BASH = findBash();
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

let repo: string;

function git(...args: string[]): string {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf-8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function runScript(...args: string[]) {
  return spawnSync(BASH as string, [SCRIPT, ...args], { cwd: repo, encoding: 'utf-8', env: ENV });
}

function runScriptIn(cwd: string, ...args: string[]) {
  return spawnSync(BASH as string, [SCRIPT, ...args], { cwd, encoding: 'utf-8', env: ENV });
}

function runScriptWithInput(input: string, ...args: string[]) {
  return spawnSync(BASH as string, [SCRIPT, ...args], { cwd: repo, encoding: 'utf-8', env: ENV, input });
}

function lastMessage(): string {
  return git('log', '-1', '--format=%B').replace(/\s+$/, '');
}

function writeFile(rel: string, content: string): void {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// Each case spawns bash and several git processes, slow on Windows under load.
const SPAWN_TIMEOUT = 60_000;

describe.skipIf(!BASH)('scripts/smart-commit.sh', { timeout: SPAWN_TIMEOUT }, () => {
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-commit-'));
    git('init', '-q', '-b', 'main');
    git('config', 'commit.gpgsign', 'false');
    // The hook records that it ran, so the tests can prove it was not skipped.
    writeFile('.githooks/pre-commit', [
      '#!/usr/bin/env bash',
      'gd="$(git rev-parse --git-dir)"',
      'echo ran >> "$gd/hook-ran"',
      'if [ -e "$gd/fail-hook" ]; then echo "hook: refusing" >&2; exit 1; fi',
      '',
    ].join('\n'));
    writeFile('packages/cli/src/a.ts', 'export const a = 1;\n');
    writeFile('README.md', '# fixture\n');
    git('add', '-A');
    // Tracked executable, as a hook should be ('file modes' below covers 100644),
    // with the mode on disk matching, as a clone would have it.
    git('update-index', '--chmod=+x', '.githooks/pre-commit');
    fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
    git('commit', '-q', '-m', 'chore: init', '--no-verify');
  }, SPAWN_TIMEOUT);

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const hookRuns = () => {
    const marker = path.join(repo, '.git', 'hook-ran');
    return fs.existsSync(marker) ? fs.readFileSync(marker, 'utf-8').trim().split('\n').length : 0;
  };

  it('commits all changes once with the given subject, body paragraphs and trailers', () => {
    writeFile('packages/cli/src/a.ts', 'export const a = 2;\n');
    writeFile('README.md', '# fixture\n\nMore.\n');
    const r = runScript(
      '-m', 'fix(cli): correct the answer',
      '-m', 'Body paragraph explaining why.',
      '--trailer', 'Refs: #459',
      '--trailer', 'Co-Authored-By: Agent <agent@example.com>',
    );
    expect(r.status, r.stderr).toBe(0);
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('2');
    expect(lastMessage()).toBe([
      'fix(cli): correct the answer',
      '',
      'Body paragraph explaining why.',
      '',
      'Refs: #459',
      'Co-Authored-By: Agent <agent@example.com>',
    ].join('\n'));
    expect(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort())
      .toEqual(['README.md', 'packages/cli/src/a.ts']);
    expect(hookRuns()).toBe(1);
  });

  it('reads the whole message from -F and appends trailers to its trailer block', () => {
    writeFile('packages/cli/src/a.ts', 'export const a = 3;\n');
    const msgFile = path.join(repo, '..', `${path.basename(repo)}-msg.txt`);
    fs.writeFileSync(msgFile, 'docs: from a file\n\nWhy.\n\nRefs: #1\n');
    try {
      const r = runScript('-F', msgFile, '--trailer', 'Co-Authored-By: Agent <agent@example.com>');
      expect(r.status, r.stderr).toBe(0);
      expect(lastMessage()).toBe('docs: from a file\n\nWhy.\n\nRefs: #1\nCo-Authored-By: Agent <agent@example.com>');
    } finally {
      fs.rmSync(msgFile, { force: true });
    }
  });

  it('previews the custom commit under --dry-run without committing', () => {
    writeFile('packages/cli/src/a.ts', 'export const a = 4;\n');
    const r = runScript('--dry-run', '-m', 'feat(cli): preview me');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('[DRY-RUN] Commit (custom message):');
    expect(r.stdout).toContain('  | feat(cli): preview me');
    expect(r.stdout).toContain('  - packages/cli/src/a.ts');
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(git('diff', '--cached', '--name-only').trim()).toBe('');
  });

  it('keeps the grouped default when no message is given', () => {
    writeFile('packages/cli/src/a.ts', 'export const a = 5;\n');
    writeFile('README.md', '# fixture\n\nChanged.\n');
    const r = runScript();
    expect(r.status, r.stderr).toBe(0);
    const subjects = git('log', '--format=%s', '-2').trim().split('\n').sort();
    expect(subjects).toEqual(['docs(repo): update project documentation', 'feat(cli): apply logical updates']);
  });

  it('keeps a "---" line in the body intact and puts trailers after the whole body', () => {
    writeFile('README.md', '# fixture\n\nDivider.\n');
    const r = runScript('-m', 'docs: x', '-m', 'Body\n---\nmore text', '--trailer', 'Refs: #1');
    expect(r.status, r.stderr).toBe(0);
    expect(lastMessage()).toBe('docs: x\n\nBody\n---\nmore text\n\nRefs: #1');
  });

  it('reads the message from stdin with -F -', () => {
    writeFile('README.md', '# fixture\n\nStdin.\n');
    const r = runScriptWithInput('fix: from stdin\n\nWhy.\n', '-F', '-', '--trailer', 'Refs: #2');
    expect(r.status, r.stderr).toBe(0);
    expect(lastMessage()).toBe('fix: from stdin\n\nWhy.\n\nRefs: #2');
  });

  it('never commits a message file that lives inside the repo', () => {
    writeFile('README.md', '# fixture\n\nIn-repo message.\n');
    writeFile('packages/msg.txt', 'chore: message file in repo\n');
    const r = runScript('-F', 'packages/msg.txt');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Not committing the message file: packages/msg.txt');
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('README.md');
    expect(lastMessage()).toBe('chore: message file in repo');
  });

  it('commits non-ASCII, space-named, deleted and renamed files', () => {
    git('mv', 'README.md', 'READ ME.md');
    git('reset', '-q');
    writeFile('docs/caf\u00e9.md', 'unicode\n');
    fs.rmSync(path.join(repo, 'packages/cli/src/a.ts'));
    const r = runScript('-m', 'chore: mixed file states');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('Ignoring');
    const names = git('-c', 'core.quotePath=false', 'show', '--name-status', '--format=', 'HEAD').trim();
    expect(names).toContain('docs/caf\u00e9.md');
    expect(names).toContain('READ ME.md');
    expect(names).toMatch(/^D\tpackages\/cli\/src\/a\.ts$/m);
    expect(git('status', '--porcelain').trim()).toBe('');
  });

  it('a failing hook blocks the commit, unstages, and the script can be rerun', () => {
    writeFile('README.md', '# fixture\n\nBlocked.\n');
    fs.writeFileSync(path.join(repo, '.git', 'fail-hook'), '');
    const blocked = runScript('-m', 'fix: blocked by the hook');
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain('changes were unstaged');
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(git('diff', '--cached', '--name-only').trim()).toBe('');

    fs.rmSync(path.join(repo, '.git', 'fail-hook'));
    const retried = runScript('-m', 'fix: allowed now');
    expect(retried.status, retried.stderr).toBe(0);
    expect(lastMessage()).toBe('fix: allowed now');
  });

  it('keeps body lines that start with "#" in place (they are not comments)', () => {
    writeFile('README.md', '# fixture\n\nHash.\n');
    const r = runScript('-m', 'fix: x', '-m', 'See #12.\n#459 caused this', '--trailer', 'Refs: #1');
    expect(r.status, r.stderr).toBe(0);
    expect(lastMessage()).toBe('fix: x\n\nSee #12.\n#459 caused this\n\nRefs: #1');
  });

  it('accepts a trailer without a space after the colon, as git does', () => {
    writeFile('README.md', '# fixture\n\nNo space.\n');
    const r = runScript('-m', 'fix: x', '--trailer', 'Refs:#1');
    expect(r.status, r.stderr).toBe(0);
    expect(lastMessage()).toBe('fix: x\n\nRefs: #1');
  });

  it('never commits a message file given relative to a subdirectory', () => {
    writeFile('README.md', '# fixture\n\nFrom a subdirectory.\n');
    writeFile('packages/cli/my msg.txt', 'chore: from a subdirectory\n');
    const r = runScriptIn(path.join(repo, 'packages', 'cli'), '-F', 'my msg.txt');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Not committing the message file: packages/cli/my msg.txt');
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('README.md');
  });

  it.skipIf(process.platform !== 'win32')('never commits the message file when the cwd is spelled differently from git\'s top level', () => {
    writeFile('README.md', '# fixture\n\nOther spelling.\n');
    writeFile('m.txt', 'chore: other spelling\n');
    const r = runScriptIn(repo.toUpperCase(), '-F', 'm.txt');
    expect(r.status, r.stderr).toBe(0);
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('README.md');
  });

  it('refuses a pre-staged index without committing', () => {
    writeFile('README.md', '# fixture\n\nStaged.\n');
    git('add', 'README.md');
    const r = runScript('-m', 'fix: staged');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('staged changes detected');
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
  });

  it('a failing hook on the grouped path unstages that group and says what was kept', () => {
    writeFile('packages/cli/src/a.ts', 'export const a = 7;\n');
    writeFile('README.md', '# fixture\n\nGrouped.\n');
    fs.writeFileSync(path.join(repo, '.git', 'fail-hook'), '');
    const r = runScript();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("this group's changes were unstaged");
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(git('diff', '--cached', '--name-only').trim()).toBe('');
  });

  it('prints no "feat: commit created" warning under --dry-run', () => {
    writeFile('.ai/state.adf', 'ADF: 0.1\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'chore: state', '--no-verify');
    writeFile('packages/cli/src/a.ts', 'export const a = 8;\n');
    for (const args of [['--dry-run'], ['--dry-run', '-m', 'feat(cli): preview']]) {
      const r = runScript(...args);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain('[warn]');
    }
    const real = runScript('-m', 'feat(cli): real');
    expect(real.status, real.stderr).toBe(0);
    expect(real.stdout).toContain('[warn] feat: commit created');
  });

  describe('--merge', () => {
    const startMerge = () => {
      git('checkout', '-q', '-b', 'topic');
      writeFile('topic.txt', 'topic\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: topic', '--no-verify');
      git('checkout', '-q', 'main');
      writeFile('main.txt', 'main\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: main', '--no-verify');
      git('merge', '-q', '--no-ff', '--no-commit', 'topic');
    };

    it('runs the hook even when core.hooksPath was never set, and uses the message', () => {
      startMerge();
      expect(spawnSync('git', ['config', 'core.hooksPath'], { cwd: repo, encoding: 'utf-8', env: ENV }).stdout.trim()).toBe('');
      const r = runScript('--merge', '-m', 'merge: topic into main', '--trailer', 'Refs: #3');
      expect(r.status, r.stderr).toBe(0);
      expect(hookRuns()).toBe(1);
      expect(lastMessage()).toBe('merge: topic into main\n\nRefs: #3');
      expect(git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(3);
    });

    it('a failing hook blocks the merge commit', () => {
      startMerge();
      fs.writeFileSync(path.join(repo, '.git', 'fail-hook'), '');
      const before = git('rev-parse', 'HEAD').trim();
      const r = runScript('--merge');
      expect(r.status).not.toBe(0);
      expect(git('rev-parse', 'HEAD').trim()).toBe(before);
    });
  });

  it.each([
    [['--trailer', 'Refs: #1'], '--trailer needs a message'],
    [['-m', 'x', '-F', 'msg.txt'], 'use -m or -F, not both'],
    [['-m'], '-m requires a value'],
    [['-m', '   '], 'commit message is empty'],
    [['-m', 'x', '--trailer', 'not a trailer'], "--trailer must be one line like 'Key: value'"],
    [['-m', 'x', '--trailer', 'Refs: #1\nSigned-off-by: Forged <f@x>'], "--trailer must be one line like 'Key: value'"],
    [['-F', 'does-not-exist.txt'], 'message file not found'],
    [['--bogus'], 'Unknown argument: --bogus'],
  ])('rejects %j with exit 2', (args, message) => {
    writeFile('packages/cli/src/a.ts', 'export const a = 6;\n');
    const r = runScript(...(args as string[]));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
  });

  // Mode bits only exist where git tracks them (core.fileMode), not on NTFS.
  describe.skipIf(process.platform === 'win32')('file modes', () => {
    const modeOf = (file: string) => git('ls-tree', 'HEAD', '--', file).split(/\s/)[0];
    const committed = () => git('show', '--name-only', '--format=', 'HEAD').trim().split('\n');

    // The hook tracked as 100644, not executable on disk (as in Charter's own repo).
    beforeEach(() => {
      git('update-index', '--chmod=-x', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook as 100644', '--no-verify');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
    });

    const hookExecBits = () => fs.statSync(path.join(repo, '.githooks', 'pre-commit')).mode & 0o111;
    const wrapperDirs = () => fs.readdirSync(path.join(repo, '.git')).filter((n) => n.startsWith('smart-commit-hooks.'));

    it('runs a non-executable hook without changing its mode', () => {
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      writeFile('packages/cli/src/a.ts', 'export const a = 5;\n');
      const r = runScript('-m', 'fix(cli): five');
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['packages/cli/src/a.ts']);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(hookRuns()).toBe(1);
      expect(hookExecBits()).toBe(0);
      expect(git('status', '--porcelain').trim()).toBe('');
      expect(wrapperDirs()).toEqual([]);
    });

    it("never makes the hook executable on disk, even while it runs", () => {
      // The hook records its own mode on disk while the commit runs.
      writeFile('.githooks/pre-commit', [
        '#!/usr/bin/env bash',
        'gd="$(git rev-parse --git-dir)"',
        'echo ran >> "$gd/hook-ran"',
        'ls -lL .githooks/pre-commit | cut -c1-10 > "$gd/hook-mode"',
        '',
      ].join('\n'));
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      git('add', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook records its mode', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 8;\n');
      const r = runScript('-m', 'fix(cli): eight');
      expect(r.status, r.stderr).toBe(0);
      expect(hookRuns()).toBe(1);
      expect(fs.readFileSync(path.join(repo, '.git', 'hook-mode'), 'utf-8').trim()).toBe('-rw-r--r--');
    });

    it('a failing non-executable hook blocks the commit and leaves nothing behind', () => {
      fs.writeFileSync(path.join(repo, '.git', 'fail-hook'), '');
      writeFile('packages/cli/src/a.ts', 'export const a = 7;\n');
      const r = runScript('-m', 'fix(cli): seven');
      expect(r.status).not.toBe(0);
      expect(hookRuns()).toBe(1);
      expect(hookExecBits()).toBe(0);
      expect(git('status', '--porcelain').trim()).toBe('M packages/cli/src/a.ts');
      expect(wrapperDirs()).toEqual([]);
    });

    it('runs a non-executable hook in a repo whose path has spaces, quotes and $', () => {
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-commit-q-'));
      const odd = path.join(parent, `it's a "repo" $HOME`);
      fs.mkdirSync(odd);
      try {
        const g = (...args: string[]) => spawnSync('git', args, { cwd: odd, encoding: 'utf-8', env: ENV });
        g('init', '-q', '-b', 'main');
        g('config', 'commit.gpgsign', 'false');
        fs.mkdirSync(path.join(odd, '.githooks'));
        fs.writeFileSync(path.join(odd, '.githooks', 'pre-commit'), '#!/usr/bin/env bash\necho ran >> "$(git rev-parse --git-dir)/hook-ran"\n', { mode: 0o644 });
        fs.writeFileSync(path.join(odd, 'a.txt'), 'a\n');
        g('add', '-A');
        g('commit', '-q', '-m', 'init', '--no-verify');
        fs.writeFileSync(path.join(odd, 'a.txt'), 'b\n');
        const r = runScriptIn(odd, '-m', 'fix: b');
        expect(r.status, r.stderr).toBe(0);
        expect(fs.readFileSync(path.join(odd, '.git', 'hook-ran'), 'utf-8').trim()).toBe('ran');
        expect(g('status', '--porcelain').stdout.trim()).toBe('');
      } finally {
        fs.rmSync(parent, { recursive: true, force: true });
      }
    });

    // Older script versions ran chmod +x on the hook every run, so existing
    // clones have it executable on disk while it is tracked as 100644.
    it("never commits a leftover exec bit on the hook, with -m or grouped", () => {
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
      writeFile('packages/cli/src/a.ts', 'export const a = 9;\n');
      const r = runScript('-m', 'fix(cli): a only');
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Note: leaving out .githooks/pre-commit's mode on disk, which differs from its tracked mode (100644)");
      expect(r.stdout).toContain('chmod -x .githooks/pre-commit clears that');
      expect(committed()).toEqual(['packages/cli/src/a.ts']);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(hookRuns()).toBe(1);

      // Nothing else changed: no commit at all.
      const before = git('rev-parse', 'HEAD').trim();
      const g = runScript();
      expect(g.status, g.stderr).toBe(0);
      expect(git('rev-parse', 'HEAD').trim()).toBe(before);
    });

    it('commits a content edit to the hook with its tracked mode, not the one on disk', () => {
      const hook = path.join(repo, '.githooks', 'pre-commit');
      fs.writeFileSync(hook, `${fs.readFileSync(hook, 'utf-8')}# edited\n`);
      fs.chmodSync(hook, 0o755);
      const r = runScript('-m', 'chore: edit the hook');
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['.githooks/pre-commit']);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(git('show', 'HEAD:.githooks/pre-commit')).toContain('# edited');
    });

    it('never demotes a hook tracked as 100755 that lost its exec bit on disk', () => {
      git('update-index', '--chmod=+x', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook 100755', '--no-verify');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      writeFile('packages/cli/src/a.ts', 'export const a = 10;\n');
      const r = runScript('-m', 'fix(cli): ten');
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['packages/cli/src/a.ts']);
      expect(modeOf('.githooks/pre-commit')).toBe('100755');
      expect(hookRuns()).toBe(1);
    });

    it('runs a hook that is a symlink to a non-executable file', () => {
      const hook = path.join(repo, '.githooks', 'pre-commit');
      const target = path.join(repo, '.githooks', 'pre-commit.sh');
      fs.renameSync(hook, target);
      fs.chmodSync(target, 0o644);
      fs.symlinkSync('pre-commit.sh', hook);
      git('add', '-A', '.githooks');
      git('commit', '-q', '-m', 'chore: hook as symlink', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 11;\n');
      const r = runScript('-m', 'fix(cli): eleven');
      expect(r.status, r.stderr).toBe(0);
      expect(hookRuns()).toBe(1);
    });

    it('leaves a hook that is disabled (not executable, tracked 100644) disabled', () => {
      writeFile('.githooks/commit-msg', '#!/usr/bin/env bash\nexit 1\n');
      fs.chmodSync(path.join(repo, '.githooks', 'commit-msg'), 0o644);
      git('add', '.githooks/commit-msg');
      git('commit', '-q', '-m', 'chore: disabled commit-msg', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 12;\n');
      const r = runScript('-m', 'fix(cli): twelve');
      expect(r.status, r.stderr).toBe(0);
      expect(hookRuns()).toBe(1);
    });

    it('runs another hook tracked as 100755 alongside a non-executable pre-commit', () => {
      writeFile('.githooks/commit-msg', '#!/usr/bin/env bash\necho msg >> "$(git rev-parse --git-dir)/msg-ran"\n');
      fs.chmodSync(path.join(repo, '.githooks', 'commit-msg'), 0o755);
      git('add', '.githooks/commit-msg');
      git('commit', '-q', '-m', 'chore: commit-msg', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 13;\n');
      const r = runScript('-m', 'fix(cli): thirteen');
      expect(r.status, r.stderr).toBe(0);
      expect(fs.readFileSync(path.join(repo, '.git', 'msg-ran'), 'utf-8').trim()).toBe('msg');
    });

    it('refuses to commit when it cannot set up the hook (fails closed)', () => {
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-commit-bin-'));
      try {
        fs.writeFileSync(path.join(bin, 'mktemp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        writeFile('packages/cli/src/a.ts', 'export const a = 14;\n');
        const before = git('rev-parse', 'HEAD').trim();
        const r = spawnSync(BASH as string, [SCRIPT, '-m', 'fix(cli): fourteen'], {
          cwd: repo, encoding: 'utf-8', env: { ...ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('not committing without it');
        expect(git('rev-parse', 'HEAD').trim()).toBe(before);
        expect(hookRuns()).toBe(0);
      } finally {
        fs.rmSync(bin, { recursive: true, force: true });
      }
    });

    it('passes a shebang argument to the interpreter, as the kernel does', () => {
      writeFile('.githooks/pre-commit', [
        '#!/usr/bin/env -S bash -e',
        'echo ran >> "$(git rev-parse --git-dir)/hook-ran"',
        '',
      ].join('\n'));
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      git('add', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook with a shebang argument', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 15;\n');
      const r = runScript('-m', 'fix(cli): fifteen');
      expect(r.status, r.stderr).toBe(0);
      expect(hookRuns()).toBe(1);
    });

    it('--merge never commits a leftover exec bit on the hook, and lists what it commits', () => {
      git('checkout', '-q', '-b', 'topic');
      writeFile('topic.txt', 'topic\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: topic', '--no-verify');
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '--no-commit', 'topic');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
      const dry = runScript('--merge', '--dry-run', '-m', 'merge: topic');
      expect(dry.status, dry.stderr).toBe(0);
      const listed = dry.stdout.split('\n').filter((l) => l && !l.startsWith('[DRY-RUN]') && !l.startsWith('  |') && !l.startsWith('Note:') && !l.startsWith('  '));
      expect(listed).toEqual(['topic.txt']);
      const r = runScript('--merge', '-m', 'merge: topic');
      expect(r.status, r.stderr).toBe(0);
      expect(git('diff', '--name-only', 'HEAD^1', 'HEAD').trim()).toBe('topic.txt');
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('commits a mode change the user made (chmod +x), whatever the git version', () => {
      writeFile('scripts/run.sh', '#!/usr/bin/env bash\necho run\n');
      git('add', 'scripts/run.sh');
      git('commit', '-q', '-m', 'chore: add run.sh', '--no-verify');
      writeFile('packages/cli/src/a.ts', 'export const a = 6;\n');
      expect(runScript('-m', 'fix(cli): six').status).toBe(0);
      fs.chmodSync(path.join(repo, 'scripts', 'run.sh'), 0o755);
      const r = runScript('-m', 'chore: make run.sh executable');
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['scripts/run.sh']);
      expect(modeOf('scripts/run.sh')).toBe('100755');
    });

    it('still commits a non-executable hook whose content changed', () => {
      writeFile('.githooks/pre-commit', [
        '#!/usr/bin/env bash',
        'gd="$(git rev-parse --git-dir)"',
        'echo ran >> "$gd/hook-ran"',
        '# edited',
        '',
      ].join('\n'));
      const r = runScript('-m', 'chore: edit the hook');
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['.githooks/pre-commit']);
      // The content is committed with the mode it has on disk, not the script's chmod.
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(git('show', 'HEAD:.githooks/pre-commit')).toContain('# edited');
    });

    it('leaves the hook alone on the grouped path too', () => {
      writeFile('README.md', '# fixture\n\nGrouped.\n');
      const r = runScript();
      expect(r.status, r.stderr).toBe(0);
      expect(committed()).toEqual(['README.md']);
      expect(git('show', '--summary', '--format=', 'HEAD')).not.toContain('mode change');
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(git('status', '--porcelain').trim()).toBe('');
    });

    it('ignores a whitespace-only edit to a hook with a leftover exec bit', () => {
      const hook = path.join(repo, '.githooks', 'pre-commit');
      fs.writeFileSync(hook, fs.readFileSync(hook, 'utf-8').replace('#!/usr/bin/env bash\n', '#!/usr/bin/env bash   \n'));
      fs.chmodSync(hook, 0o755);
      const before = git('rev-parse', 'HEAD').trim();
      const r = runScript();
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('No commits created');
      expect(git('rev-parse', 'HEAD').trim()).toBe(before);
      writeFile('packages/cli/src/a.ts', 'export const a = 16;\n');
      const m = runScript('-m', 'fix(cli): sixteen');
      expect(m.status, m.stderr).toBe(0);
      expect(committed()).toEqual(['packages/cli/src/a.ts']);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('ignores a whitespace-only edit to the hook, as for any file', () => {
      const hook = path.join(repo, '.githooks', 'pre-commit');
      // Trailing spaces on an existing line (git diff -w ignores those, not added blank lines).
      fs.writeFileSync(hook, fs.readFileSync(hook, 'utf-8').replace('#!/usr/bin/env bash\n', '#!/usr/bin/env bash   \n'));
      const before = git('rev-parse', 'HEAD').trim();
      const r = runScript('-m', 'chore: nothing');
      expect(r.status, r.stderr).toBe(0);
      expect(git('rev-parse', 'HEAD').trim()).toBe(before);
    });

    it("--merge never commits the script's chmod, and keeps a mode the other side set", () => {
      git('checkout', '-q', '-b', 'topic');
      writeFile('topic.txt', 'topic\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: topic', '--no-verify');
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '--no-commit', 'topic');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const r = runScript('--merge', '-m', 'merge: topic');
      expect(r.status, r.stderr).toBe(0);
      expect(git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(3);
      expect(git('diff', '--summary', 'HEAD^1', 'HEAD')).not.toContain('mode change');
      expect(modeOf('.githooks/pre-commit')).toBe('100644');

      // The other side made the hook executable on purpose: the merge keeps that.
      git('checkout', '-q', '-b', 'exec');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
      git('add', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook executable', '--no-verify');
      git('checkout', '-q', 'main');
      writeFile('main.txt', 'main\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: main', '--no-verify');
      git('merge', '-q', '--no-ff', '--no-commit', 'exec');
      const m = runScript('--merge', '-m', 'merge: exec');
      expect(m.status, m.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100755');
    });

    it('--merge commits the mode the merge produced: hook only on the other side', () => {
      git('checkout', '-q', '-b', 'nohook');
      git('rm', '-q', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: drop hook', '--no-verify');
      git('checkout', '-q', 'main');
      writeFile('main.txt', 'main\n');
      git('add', 'main.txt');
      git('commit', '-q', '-m', 'feat: main', '--no-verify');
      git('checkout', '-q', 'nohook');
      git('merge', '-q', '--no-ff', '--no-commit', '-s', 'ours', 'main');
      git('checkout', 'main', '--', '.githooks/pre-commit');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const r = runScript('--merge', '-m', 'merge: main into nohook');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('--merge commits the mode the merge produced: the other side made it 100644', () => {
      git('checkout', '-q', '-b', 'exec');
      git('update-index', '--chmod=+x', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook executable', '--no-verify');
      git('checkout', '-q', '-b', 'plain');
      git('update-index', '--chmod=-x', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook not executable', '--no-verify');
      git('checkout', '-q', 'exec');
      writeFile('exec.txt', 'exec\n');
      git('add', 'exec.txt');
      git('commit', '-q', '-m', 'feat: exec', '--no-verify');
      git('merge', '-q', '--no-ff', '--no-commit', 'plain');
      expect(git('ls-files', '-s', '--', '.githooks/pre-commit').split(' ')[0]).toBe('100644');
      const r = runScript('--merge', '-m', 'merge: plain into exec');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    // Both sides edit the hook so it conflicts; `oursMode`/`theirsMode` are each
    // side's mode, from a base where it is 100755. Returns the hook's resolved
    // content, written to the work tree as git would (mode of git's merge).
    const conflictHook = (oursMode: 0o755 | 0o644, theirsMode: 0o755 | 0o644 | 'delete') => {
      const hook = path.join(repo, '.githooks', 'pre-commit');
      const base = fs.readFileSync(hook, 'utf-8');
      const setHook = (content: string, mode: number) => {
        writeFile('.githooks/pre-commit', content);
        fs.chmodSync(hook, mode);
        git('add', '.githooks/pre-commit');
      };
      setHook(base, 0o755);
      git('commit', '-q', '-m', 'chore: hook 755', '--no-verify');
      git('checkout', '-q', '-b', 'theirs');
      if (theirsMode === 'delete') git('rm', '-q', '.githooks/pre-commit');
      else setHook(`${base}# theirs
`, theirsMode);
      git('commit', '-q', '-m', 'chore: theirs', '--no-verify');
      git('checkout', '-q', 'main');
      setHook(`${base}# ours
`, oursMode);
      git('commit', '-q', '-m', 'chore: ours', '--no-verify');
      const m = spawnSync('git', ['merge', '-q', '--no-ff', '--no-commit', 'theirs'], { cwd: repo, encoding: 'utf-8', env: ENV });
      expect(m.status).not.toBe(0);
      expect(git('ls-files', '-u', '--', '.githooks/pre-commit')).not.toBe('');
      const resolved = `${base}# merged
`;
      writeFile('.githooks/pre-commit', resolved);
      return resolved;
    };

    it('--merge commits the mode git gives a conflicted hook: ours made it 100644', () => {
      const resolved = conflictHook(0o644, 0o755);
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const r = runScript('--merge', '-m', 'merge: theirs');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
      expect(git('show', 'HEAD:.githooks/pre-commit')).toBe(resolved);
    });

    it('--merge commits the mode git gives a conflicted hook: theirs made it 100644', () => {
      conflictHook(0o755, 0o644);
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const r = runScript('--merge', '-m', 'merge: theirs');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('--merge keeps 100755 for a conflicted hook neither side made 100644', () => {
      conflictHook(0o755, 0o755);
      const r = runScript('--merge', '-m', 'merge: theirs');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100755');
    });

    it('--merge commits the mode of the side that kept a hook the other deleted', () => {
      conflictHook(0o644, 'delete');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const r = runScript('--merge', '-m', 'merge: theirs');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('--merge --dry-run lists only what the merge commit will hold', () => {
      git('checkout', '-q', '-b', 'topic');
      writeFile('topic.txt', 'topic\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'feat: topic', '--no-verify');
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '--no-commit', 'topic');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      const dry = runScript('--merge', '--dry-run', '-m', 'merge: topic');
      expect(dry.status, dry.stderr).toBe(0);
      const listed = dry.stdout.split('\n').filter((l) => l && !l.startsWith('[DRY-RUN]') && !l.startsWith('  |'));
      expect(listed).toEqual(['topic.txt']);
      const r = runScript('--merge', '-m', 'merge: topic');
      expect(r.status, r.stderr).toBe(0);
      expect(git('diff', '--name-only', 'HEAD^1', 'HEAD').trim().split('\n')).toEqual(listed);
    });

    it('--merge keeps the side the user chose for a conflicted hook', () => {
      conflictHook(0o755, 0o644);
      git('checkout', '--ours', '--', '.githooks/pre-commit');
      const dry = runScript('--merge', '--dry-run', '-m', 'merge: theirs');
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).not.toContain('.githooks/pre-commit');
      const r = runScript('--merge', '-m', 'merge: theirs');
      expect(r.status, r.stderr).toBe(0);
      expect(modeOf('.githooks/pre-commit')).toBe('100755');
      expect(git('diff', '--name-only', 'HEAD^1', 'HEAD').trim()).toBe('');
    });

    it('--merge --dry-run lists a hook whose mode the merge changed', () => {
      git('checkout', '-q', '-b', 'exec2');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
      git('add', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook executable', '--no-verify');
      git('checkout', '-q', '-b', 'plain2');
      fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o644);
      git('add', '.githooks/pre-commit');
      git('commit', '-q', '-m', 'chore: hook not executable', '--no-verify');
      git('checkout', '-q', 'exec2');
      writeFile('exec.txt', 'exec\n');
      git('add', 'exec.txt');
      git('commit', '-q', '-m', 'feat: exec', '--no-verify');
      git('merge', '-q', '--no-ff', '--no-commit', 'plain2');
      const dry = runScript('--merge', '--dry-run', '-m', 'merge: plain2');
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toContain('.githooks/pre-commit');
      const r = runScript('--merge', '-m', 'merge: plain2');
      expect(r.status, r.stderr).toBe(0);
      expect(git('diff', '--name-only', 'HEAD^1', 'HEAD').trim()).toBe('.githooks/pre-commit');
      expect(modeOf('.githooks/pre-commit')).toBe('100644');
    });

    it('makes the first commit of a repo with no HEAD yet', () => {
      const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-commit-unborn-'));
      try {
        const g = (...args: string[]) => spawnSync('git', args, { cwd: fresh, encoding: 'utf-8', env: ENV });
        g('init', '-q', '-b', 'main');
        g('config', 'commit.gpgsign', 'false');
        fs.mkdirSync(path.join(fresh, '.githooks'));
        fs.writeFileSync(path.join(fresh, '.githooks', 'pre-commit'), '#!/usr/bin/env bash\necho ran >> "$(git rev-parse --git-dir)/hook-ran"\n', { mode: 0o644 });
        fs.writeFileSync(path.join(fresh, 'a.txt'), 'a\n');
        const r = runScriptIn(fresh, '-m', 'chore: first');
        expect(r.status, r.stderr).toBe(0);
        expect(g('rev-list', '--count', 'HEAD').stdout.trim()).toBe('1');
        expect(g('diff', '--cached', '--name-only').stdout.trim()).toBe('');
        // Committed with its mode on disk; the hook ran through the wrapper.
        expect(g('ls-tree', 'HEAD', '--', '.githooks/pre-commit').stdout.split(/\s/)[0]).toBe('100644');
        expect(g('status', '--porcelain').stdout.trim()).toBe('');
        expect(fs.readFileSync(path.join(fresh, '.git', 'hook-ran'), 'utf-8').trim()).toBe('ran');
      } finally {
        fs.rmSync(fresh, { recursive: true, force: true });
      }
    });
  });
});
