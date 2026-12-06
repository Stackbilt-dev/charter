/**
 * Quoting for the commands Charter prints for a person or agent to paste:
 * the evidence gate's Rerun and Measure (#448) and the first test to run
 * (#444, #447). A word made only of safe characters is printed as is.
 */

/** Said with a command whose quoting cmd.exe and PowerShell read differently. */
export const POSIX_QUOTED = 'quoted for a POSIX shell (sh, bash, Git Bash)';

/** Quote one argument. `posixOnly` marks quoting that cmd.exe and PowerShell read differently. */
export function quoteArg(arg: string): { text: string; posixOnly: boolean } {
  if (/^[A-Za-z0-9_+=:./-]+$/.test(arg)) return { text: arg, posixOnly: false };
  if (arg !== '' && !/["$`\\!%\r\n]/.test(arg)) return { text: `"${arg}"`, posixOnly: false };
  return { text: `'${arg.replace(/'/g, "'\\''")}'`, posixOnly: true };
}
