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
    writeFile('.githooks/pre-commit', '#!/usr/bin/env bash\necho ran >> "$(git rev-parse --git-dir)/hook-ran"\n');
    writeFile('packages/cli/src/a.ts', 'export const a = 1;\n');
    writeFile('README.md', '# fixture\n');
    git('add', '-A');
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

  it.each([
    [['--trailer', 'Refs: #1'], '--trailer needs a message'],
    [['-m', 'x', '-F', 'msg.txt'], 'use -m or -F, not both'],
    [['-m'], '-m requires a value'],
    [['-m', '   '], 'commit message is empty'],
    [['-m', 'x', '--trailer', 'not a trailer'], "--trailer must look like 'Key: value'"],
    [['-F', 'does-not-exist.txt'], 'message file not found'],
    [['--bogus'], 'Unknown argument: --bogus'],
  ])('rejects %j with exit 2', (args, message) => {
    writeFile('packages/cli/src/a.ts', 'export const a = 6;\n');
    const r = runScript(...(args as string[]));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('1');
  });
});
