/**
 * Quoting for the commands Charter prints for a person or agent to paste:
 * the evidence gate's Rerun and Measure (#448) and the first test to run
 * (#444, #447).
 *
 * Only a conservative ASCII set is quoted for every shell. bash, PowerShell
 * and cmd read other characters differently: PowerShell treats curly quotes
 * (U+2018-U+201E) as quotes, a `.cmd` shim started from PowerShell drops the
 * double quotes around a word with no space (so `&`, `|`, `<`, `>` and `^`
 * run), and cmd expands `%VAR%` even inside double quotes.
 */

/** Said with a command quoted for a POSIX shell only. */
export const POSIX_QUOTED = 'quoted for a POSIX shell (sh, bash, Git Bash)';

/** The note a command quoted for a POSIX shell only carries. */
export const POSIX_ONLY_NOTE = `The command is ${POSIX_QUOTED}. Run it there: PowerShell and cmd read its quoting differently and can run part of an argument as a command.`;

/** Printed as is in every shell. */
const BARE = /^[A-Za-z0-9_+=:./-]+$/;
/** Read the same in bash, PowerShell and cmd inside ASCII double quotes. */
const DOUBLE_QUOTED = /^[A-Za-z0-9_+=:./,@ -]+$/;
/** Characters that would break a printed line or hide part of it. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Quote one argument. `posixOnly` marks an argument that cannot be quoted the
 * same way for every shell, so it is single-quoted for a POSIX shell.
 */
export function quoteArg(arg: string): { text: string; posixOnly: boolean } {
  if (BARE.test(arg)) return { text: arg, posixOnly: false };
  if (DOUBLE_QUOTED.test(arg)) return { text: `"${arg}"`, posixOnly: false };
  return { text: `'${arg.replace(/'/g, "'\\''")}'`, posixOnly: true };
}

/** True when `arg` has a line break or other control character, so no quoting keeps a command on one line. */
export function hasControlChar(arg: string): boolean {
  return CONTROL.test(arg);
}

/** `s` as a JSON string with every control and line-separator character escaped: one line, never a command. */
export function displayName(s: string): string {
  return JSON.stringify(s).replace(/[\u007f-\u009f\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
