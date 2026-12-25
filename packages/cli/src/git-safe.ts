/**
 * How Charter starts git when it only reads a repository (#437): the
 * repository's own config must not start a program, and the read must not
 * write into `.git`.
 *
 *   core.fsmonitor=false     the config can name a program there, which
 *                            `git status` and `git ls-files --others` run
 *   core.hooksPath=/dev/null no hook can run (`post-index-change`)
 *   safe.bareRepository=explicit  a bare repository committed as plain files
 *                            (`evil/HEAD`, `evil/config`, ...) is not taken for
 *                            the repository when Charter is run in that folder,
 *                            so its config is not read at all. A work tree, a
 *                            linked work tree and a submodule have a `.git`
 *                            and are found as before.
 *   GIT_OPTIONAL_LOCKS=0     `git status` does not rewrite `.git/index`
 *
 * Not covered: a clean filter that the user's git config or the repository's
 * own `.git/config` defines (git-lfs is one) still runs when `git status` has
 * to compare a changed tracked file, as it does for the user's own
 * `git status`. Switching it off would report such a file as changed. A
 * clone does not bring a `.git/config` with it; a copied or unpacked
 * repository does.
 */

/** Put before the git subcommand. */
export const SAFE_GIT_CONFIG: readonly string[] = [
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit',
];

/** The environment for a read-only git call. */
export function safeGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, GIT_OPTIONAL_LOCKS: '0' };
}
