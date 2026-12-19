import { execFile } from 'node:child_process';
import * as os from 'node:os';

export interface PatchReplacement {
  original: string;
  sha: string;
  tag: string;
}

export interface PatchResult {
  patched: string;
  replacements: PatchReplacement[];
}

/**
 * What a `uses:` line may name for Charter to look it up: a GitHub owner, a repository, an optional
 * path inside it, and a ref made of the characters tags and branches use. The text comes from the
 * repository's own workflow files, so anything else is left as it is and never reaches git.
 */
const ACTION_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const REF_RE = /^[A-Za-z0-9_][A-Za-z0-9._\/+-]*$/;

/** Whether `action@tag` is safe to look up: plain names only, and no `..` path segment. */
export function isResolvableActionRef(action: string, tag: string): boolean {
  return ACTION_RE.test(action) && REF_RE.test(tag) && !action.split('/').includes('..') && !tag.includes('..');
}

// Matches any non-SHA ref (@vN, @main, @master, semver) — excludes local (./) and Stackbilt-dev refs.
// A 40-char hex SHA is the only exempt form.
const FLOATING_USES_RE = /^(\s*-?\s*uses:\s+)((?!Stackbilt-dev\/)(?!\.\/)[^\s@]+)@(?![0-9a-f]{40}(?:\s|$|#))([^\s#]+)(.*)$/;

export async function patchFloatingActionPins(content: string): Promise<PatchResult> {
  const replacements: PatchReplacement[] = [];
  const shaCache = new Map<string, string>();

  const lines = content.split('\n');
  const patched = await Promise.all(
    lines.map(async (line) => {
      const m = line.match(FLOATING_USES_RE);
      if (!m) return line;

      const [, prefix, action, tag, suffix] = m;
      if (!isResolvableActionRef(action, tag)) return line; // not a plain action ref — leave unchanged
      const cacheKey = `${action}@${tag}`;

      let sha = shaCache.get(cacheKey);
      if (!sha) {
        const resolved = await resolveActionSha(action, tag);
        if (!resolved) return line; // can't resolve — leave unchanged
        sha = resolved;
        shaCache.set(cacheKey, sha);
      }

      replacements.push({ original: line.trim(), sha, tag });
      return `${prefix}${action}@${sha} # ${tag}${suffix}`;
    }),
  );

  return { patched: patched.join('\n'), replacements };
}

/**
 * How Charter runs `git ls-remote`: from the temporary folder, not the repository being stamped, so
 * that repository's `.git/config` (`url.*.insteadOf`, credential helpers) cannot change what runs;
 * without the variables a git hook sets to point at a repository; and with prompts off, so a
 * credential request fails instead of waiting for input.
 */
function lsRemoteOptions(): { cwd: string; env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean } {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!REPO_VARIABLES.has(key.toUpperCase())) env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  return { cwd: os.tmpdir(), env, timeout: 20000, windowsHide: true };
}

const REPO_VARIABLES = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']);

function resolveActionSha(action: string, tag: string): Promise<string | null> {
  return new Promise((resolve) => {
    const url = `https://github.com/${action}`;
    // Try annotated tag deref, plain tag, then branch head (covers @main, @master, etc.).
    // Arguments, not a shell command: the action and tag come from the repository's workflow files.
    const args = ['ls-remote', url, `refs/tags/${tag}`, `refs/tags/${tag}^{}`, `refs/heads/${tag}`];
    execFile('git', args, lsRemoteOptions(), (err, stdout) => {
      if (err || !stdout.trim()) { resolve(null); return; }
      const lines = stdout.trim().split('\n');
      const deref = lines.find((l) => l.includes(`refs/tags/${tag}^{}`));
      const plain = lines.find((l) => l.includes(`refs/tags/${tag}`) && !l.includes('^{}'));
      const branch = lines.find((l) => l.includes(`refs/heads/${tag}`));
      const winner = deref ?? plain ?? branch;
      if (!winner) { resolve(null); return; }
      const sha = winner.split('\t')[0].trim();
      resolve(sha.length === 40 ? sha : null);
    });
  });
}
