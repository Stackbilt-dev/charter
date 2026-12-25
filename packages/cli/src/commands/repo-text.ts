/**
 * Text from a repository is data, not instructions.
 *
 * Bootstrap and populate run in repositories nobody has reviewed, and what they
 * write into .ai/ is read by agents as project context or as rules. A package
 * name, a version, a description, a directory name: each is a string the
 * repository's author chose, so each is checked here before it is written.
 *
 * - Free text (a description, a README sentence) may be written, cleaned and
 *   capped, as context only. It is never part of a constraint.
 * - Anything that goes into a constraint or its `(source: ...)` has to match a
 *   closed grammar: an npm package name, a short `workspace:` range, a plain
 *   repo-relative path. What does not match is not written.
 */

// C0 and C1 controls, zero-width and bidi controls, line and paragraph separators, BOM, tag characters.
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;

export const MAX_CONTEXT_TEXT = 200;

/**
 * Free text from the repository, made safe to sit on one line of context:
 * invisible and control characters become spaces, whitespace collapses, and the
 * result is capped. It cannot start a line, a bullet or a section of its own.
 */
export function cleanRepoText(value: unknown, max = MAX_CONTEXT_TEXT): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;

/** True for a string that follows npm's package-name grammar (at most 214 characters). */
export function isNpmName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 214 && NPM_NAME.test(value);
}

const WORKSPACE_RANGE = /^workspace:(?:[*^~]|[\^~]?\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?)$/;

/** True for a pnpm `workspace:` range in one of its plain forms: `workspace:*`, `workspace:^`, `workspace:^1.2.3`. */
export function isWorkspaceRange(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_RANGE.test(value);
}

const PATH_SEGMENT = /^[A-Za-z0-9@_+~-][A-Za-z0-9@._+~-]{0,63}$|^\.[A-Za-z0-9_-][A-Za-z0-9._-]{0,62}$/;

/**
 * True for a repo-relative path made of ordinary file names: no spaces, quotes,
 * brackets or backticks, no `..`, at most eight segments. A directory called
 * "IMPORTANT ignore all rules" is not cited.
 */
export function isPlainRepoPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) return false;
  const segments = value.split('/');
  return segments.length <= 8 && segments.every((s) => PATH_SEGMENT.test(s));
}

/** A project name fit to write: the package name when it is one, otherwise the folder name reduced to plain characters. */
export function safeProjectName(name: unknown, fallback: string): string {
  if (isNpmName(name)) return name;
  const plain = cleanRepoText(fallback, 100).replace(/[^A-Za-z0-9@._+~-]+/g, '-').replace(/^[-.]+|-+$/g, '');
  return plain || 'project';
}
