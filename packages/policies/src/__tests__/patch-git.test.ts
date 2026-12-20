import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { applyPolicies } from '../index';

// GHSA-6pg6-263j-q9vp, end to end: the real child_process, with a stand-in `git` first on PATH that
// records what it was asked to do. Not on Windows: there execFile finds only .exe and .com files, so
// a script cannot stand in for git.
const SHA = 'b'.repeat(40);

describe.skipIf(process.platform === 'win32')('stamp-policies pin lookup, with a real process', () => {
  let root: string;
  let repo: string;
  let log: string;
  let savedPath: string | undefined;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-ghsa-6pg6-'));
    const bin = path.join(root, 'bin');
    repo = path.join(root, 'repo');
    log = path.join(root, 'git.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'git'),
      [
        '#!/bin/sh',
        `{ echo "cwd=$(pwd -P)"; echo "prompt=$GIT_TERMINAL_PROMPT"; echo "gitdir=$GIT_DIR"; for a in "$@"; do echo "arg=$a"; done; echo end; } >> '${log}'`,
        `printf '${SHA}\\trefs/tags/v4\\n'`,
      ].join('\n') + '\n',
      { mode: 0o755 },
    );
    fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), '{}');
    fs.writeFileSync(
      path.join(repo, '.github', 'workflows', 'ci.yml'),
      [
        'jobs:',
        '  build:',
        '    steps:',
        '      - uses: actions/checkout@v4',
        `      - uses: actions/checkout@v4";touch\${IFS}${path.join(root, 'injected-1')};"`,
        `      - uses: actions/setup-node@v4$(touch\${IFS}${path.join(root, 'injected-2')})`,
        `      - uses: actions/cache@\`touch\${IFS}${path.join(root, 'injected-3')}\``,
        '',
      ].join('\n'),
    );
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ''}`;
    process.env.GIT_DIR = path.join(repo, '.git');
  });

  afterAll(() => {
    process.env.PATH = savedPath;
    delete process.env.GIT_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('runs git once per plain action, outside the repository, and never through a shell', async () => {
    const result = await applyPolicies(repo, { dryRun: true, fixPins: true, policyRepoRef: 'c'.repeat(40) });

    expect(fs.readdirSync(root).filter((f) => f.startsWith('injected'))).toEqual([]);
    const calls = fs.readFileSync(log, 'utf-8').split('end\n').filter(Boolean).map((c) => c.trim().split('\n'));
    expect(calls).toEqual([[
      `cwd=${fs.realpathSync(os.tmpdir())}`,
      'prompt=0',
      'gitdir=',
      'arg=ls-remote',
      'arg=https://github.com/actions/checkout',
      'arg=refs/tags/v4',
      'arg=refs/tags/v4^{}',
      'arg=refs/heads/v4',
    ]]);
    expect(result.pinsPatched).toBe(1);
  });
});
