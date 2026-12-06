/**
 * Quoting for the commands Charter prints for a person or agent to paste:
 * the evidence gate's Rerun and Measure (#448) and the first test to run
 * (#444, #447).
 *
 * Only ASCII characters checked to read the same in bash, PowerShell 5.1
 * (typed, or saved in a `.ps1` with or without a byte-order mark, through a
 * `.ps1` and a corepack-style `.cmd` shim) and cmd (typed, or saved in a
 * `.cmd` file, at code pages 65001 and 437) are quoted for every shell. A
 * printed command never holds a non-ASCII character. Others are read differently: PowerShell
 * treats curly quotes (U+2018-U+201E) as quotes and splits a bare word that
 * starts with `-` at a `.`; a `.cmd` shim started from PowerShell drops the
 * double quotes around a word with no space, so `&`, `|`, `<`, `>`, `^` and
 * a `)` that closes the shim's `IF ( ... )` block act; and cmd expands
 * `%VAR%` even inside double quotes.
 */

/** Said with a command quoted for a POSIX shell only. */
export const POSIX_QUOTED = 'quoted for a POSIX shell (sh, bash, Git Bash)';

/** The note a command quoted for a POSIX shell only carries. */
export const POSIX_ONLY_NOTE = `The command is ${POSIX_QUOTED}. Run it there: PowerShell and cmd read its quoting differently and can run part of an argument as a command.`;

/** Printed as is in every shell: safe ASCII, not starting with `-` (PowerShell splits `-a.b` into `-a` and `.b`). */
const BARE = /^[A-Za-z0-9_+=:./][A-Za-z0-9_+=:./-]*$/;
/**
 * Read the same in every shell inside ASCII double quotes: safe ASCII plus
 * space, `,`, `@`, `[ ]` and `{ }`. Not `( )`, which a `.cmd` shim's `IF`
 * block reads once PowerShell drops the quotes. Never a non-ASCII character:
 * how its bytes are read depends on the code page (a BOM-less `.ps1` is read
 * as cp1252, where the UTF-8 bytes of `\u0414` include a curly quote, and cmd at
 * code page 65001 misreads a UTF-8 `.cmd` file with LF line endings).
 */
const DOUBLE_QUOTED = /^[A-Za-z0-9_+=:./,@ [\]{}-]+$/;
/** Line breaks, control and invisible format characters (bidi overrides, zero-width): they break or disguise a printed line. */
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
/** Left as is in a displayed name; everything else is escaped. */
const DISPLAY_SAFE = /[A-Za-z0-9_./ :=+,@-]/;

/**
 * Quote one argument. `posixOnly` marks an argument that cannot be quoted the
 * same way for every shell, so it is single-quoted for a POSIX shell.
 */
export function quoteArg(arg: string): { text: string; posixOnly: boolean } {
  if (BARE.test(arg)) return { text: arg, posixOnly: false };
  if (DOUBLE_QUOTED.test(arg)) return { text: `"${arg}"`, posixOnly: false };
  return { text: `'${arg.replace(/'/g, "'\\''")}'`, posixOnly: true };
}

/** True when `arg` has a line break, control or invisible format character, so no command can show it faithfully. */
export function hasControlChar(arg: string): boolean {
  return CONTROL.test(arg);
}

/**
 * `s` as a JSON string in plain ASCII: every character other than letters,
 * digits, space and `_ . / : = + , @ -` is a `\uXXXX` escape (quotes, `$`,
 * backticks, `%`, `!`, curly quotes, bidi and zero-width characters, line
 * breaks). One line of JSON, not a command: pasted into bash, PowerShell or
 * cmd it runs nothing. `JSON.parse` gives `s` back. It is not a usable path
 * (on Windows the backslashes of the escapes are path separators).
 */
export function displayName(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    out += DISPLAY_SAFE.test(c) ? c : `\\u${s.charCodeAt(i).toString(16).padStart(4, '0')}`;
  }
  return `${out}"`;
}

/**
 * A path for a text line (`Source`, `Run from`, ...): as `quoteArg` gives it
 * when every shell reads that alike, so `cd` with it works anywhere, and
 * otherwise as `displayName` gives it. A relative path that starts with `-`
 * gets `./` in front, so `cd` does not read it as an option.
 */
export function shownPath(p: string): string {
  if (p.startsWith('-')) return shownPath(`./${p}`);
  const q = quoteArg(p);
  return q.posixOnly ? displayName(p) : q.text;
}
