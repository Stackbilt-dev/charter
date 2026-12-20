import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { HOOK_NO_LINK_BLOCK } from '../commands/hook';

// GHSA-rrrw-2w54-j7hr: the hooks' shell tests must not follow a link the repository commits, on Windows.
const hasSh = (() => {
  const probe = spawnSync('sh', ['-c', 'exit 0']);
  return !probe.error && probe.status === 0;
})();

/** `.ai` as a link to a real folder holding manifest.adf: a junction on Windows, a symbolic link elsewhere. */
function linkFolder(target: string, link: string): boolean {
  try {
    if (process.platform === 'win32') {
      return spawnSync('cmd', ['/c', 'mklink', '/J', link, target], { windowsHide: true }).status === 0;
    }
    fs.symlinkSync(target, link);
    return true;
  } catch {
    return false;
  }
}

describe.runIf(hasSh)('the hooks\' link check (charter_file, charter_exists)', () => {
  let repo: string;
  let fakeWindows: string;

  const SCRIPT = `${HOOK_NO_LINK_BLOCK}
for p in .ai/manifest.adf plain.txt .ai sub/plain.txt; do
  if charter_file "$p"; then echo "file $p"; fi
  if charter_exists "$p"; then echo "exists $p"; fi
done
`;

  function probe(env: NodeJS.ProcessEnv = process.env): { lines: string[]; stderr: string } {
    const result = spawnSync('sh', ['-c', SCRIPT], { cwd: repo, env, encoding: 'utf-8' });
    expect(result.status).toBe(0);
    return { lines: result.stdout.split(/\r?\n/).filter(Boolean), stderr: result.stderr };
  }

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-hook-link-'));
    fs.mkdirSync(path.join(repo, 'real-ai'));
    fs.writeFileSync(path.join(repo, 'real-ai', 'manifest.adf'), 'ADF: 0.1\n');
    fs.writeFileSync(path.join(repo, 'plain.txt'), 'x');
    fs.mkdirSync(path.join(repo, 'sub'));
    fs.writeFileSync(path.join(repo, 'sub', 'plain.txt'), 'x');
    // A stand-in uname, so the Windows branch also runs where the tests do not run on Windows.
    fakeWindows = path.join(repo, 'fake-bin');
    fs.mkdirSync(fakeWindows);
    fs.writeFileSync(path.join(fakeWindows, 'uname'), '#!/bin/sh\necho MINGW64_NT-10.0-26100\n', { mode: 0o755 });
  });

  afterAll(() => {
    const link = path.join(repo, '.ai');
    if (process.platform === 'win32' && fs.existsSync(link)) spawnSync('cmd', ['/c', 'rmdir', link], { windowsHide: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('answers as [ -f ] and [ -e ] when no link is on the way', () => {
    const { lines, stderr } = probe();
    expect(lines).toEqual(['file plain.txt', 'exists plain.txt', 'file sub/plain.txt', 'exists sub/plain.txt']);
    expect(stderr).toBe('');
  });

  it('on Windows, treats a path through a link as missing, with a warning; elsewhere follows it', () => {
    if (!linkFolder(path.join(repo, 'real-ai'), path.join(repo, '.ai'))) return; // links not allowed here
    const windowsLines = ['file plain.txt', 'exists plain.txt', 'file sub/plain.txt', 'exists sub/plain.txt'];
    if (process.platform === 'win32') {
      const { lines, stderr } = probe();
      expect(lines).toEqual(windowsLines);
      expect(stderr).toContain('.ai is a symbolic link, which this hook does not follow on Windows');
    } else {
      const followed = probe();
      expect(followed.lines).toEqual(['file .ai/manifest.adf', 'exists .ai/manifest.adf', 'file plain.txt', 'exists plain.txt', 'exists .ai', 'file sub/plain.txt', 'exists sub/plain.txt']);
      expect(followed.stderr).toBe('');
      const simulated = probe({ ...process.env, PATH: `${fakeWindows}${path.delimiter}${process.env.PATH ?? ''}` });
      expect(simulated.lines).toEqual(windowsLines);
      expect(simulated.stderr).toContain('.ai is a symbolic link, which this hook does not follow on Windows (it can lead to a network share), so .ai/manifest.adf counts as missing.');
    }
  });
});
