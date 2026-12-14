/**
 * Helpers for path text taken from files that a cloned repo can have committed,
 * such as a context snapshot or the `workspaces` entries in `package.json`.
 */
import * as path from 'node:path';

/**
 * Whether `p` is absolute in Windows or POSIX form, whichever platform this is. Where only
 * repo-relative paths make sense, such a path is ignored, not resolved: on Windows, touching a
 * network path (`\\host\share`, or `//host/share`) contacts that host.
 */
export function isAbsoluteAnywhere(p: string): boolean {
  return path.posix.isAbsolute(p) || path.win32.isAbsolute(p);
}

/**
 * Whether `p`, as written, is a Windows network path (`\\host\share`, `//host/share` or a mix).
 * For files where an absolute path can be legitimate but contacting a host must not follow from
 * reading a repo. Check the text itself, never a resolved path: the repo may live on a share.
 */
export function isNetworkPath(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

/**
 * `text` without its trailing characters that are in `chars`. A loop, because
 * a regex such as `/\/+$/` takes quadratic time on a long run that does not end
 * the text.
 */
export function trimTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
