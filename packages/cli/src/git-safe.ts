/**
 * How Charter starts git when it only reads a repository (#437): the
 * repository's own config must not start a program, and the read must not
 * write into `.git`.
 *
 *   core.fsmonitor=false     the config can name a program there, which
 *                            `git status` and `git ls-files --others` run
 *   core.hooksPath=/dev/null no hook can run (`post-index-change`)
 *   GIT_OPTIONAL_LOCKS=0     `git status` does not rewrite `.git/index`
 *
 * Not covered: a clean filter the git config defines (git-lfs is one) still
 * runs when `git status` has to compare a changed tracked file, as it does
 * for the user's own `git status`. Switching it off would report such a file
 * as changed.
 */

/** Put before the git subcommand. */
export const SAFE_GIT_CONFIG: readonly string[] = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

/** The environment for a read-only git call. */
export function safeGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, GIT_OPTIONAL_LOCKS: '0' };
}
