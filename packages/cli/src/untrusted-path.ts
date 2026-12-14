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
 * `text` without its trailing characters that are in `chars`. A loop, because
 * a regex such as `/\/+$/` takes quadratic time on a long run that does not end
 * the text.
 */
export function trimTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
