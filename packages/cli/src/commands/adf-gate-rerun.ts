/**
 * The exact command that reruns a failed `adf evidence` gate (#448).
 *
 * It starts the CLI file that is running now (`node <path>/dist/bin.js`), so
 * it needs no global `charter` and no particular package manager, and it is
 * the same text whether the hook, CI or a person started Charter. It repeats
 * the flags that affect pass or fail, and also `--config` and
 * `--stale-threshold`, which do not. `--format` is left out. What cannot be
 * known or repeated exactly is said in `notes`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getFlag } from '../flags';
import { HOOK_CLI_COMMANDS, PNP_MARKER_FILES } from './hook';
import { displayName, hasControlChar, POSIX_ONLY_NOTE, quoteArg, shownPath } from './shell-quote';

// Moved to shell-quote.ts, which the first-test command also uses; still exported here.
export { quoteArg };

export interface GateRerun {
  /** The command to run; null when how to start this CLI cannot be known. */
  command: string | null;
  /** The part after the CLI itself, always known. */
  args: string;
  /** Directory to run it from, relative to the repo root ('.' is the root); absolute outside it. */
  cwd: string;
  /** Caveats a reader needs before trusting the result. */
  notes: string[];
}

/** Flags whose value is a path, where `\` and `/` mean the same on Windows. */
const PATH_FLAGS = new Set(['--ai-dir', '--context-file', '--config']);
const VALUE_FLAGS = ['--ai-dir', '--task', '--context', '--context-file', '--stale-threshold', '--config'];
/** The words of the command that never come from input. */
const FIXED_WORDS = new Set(['adf', 'evidence', '--auto-measure', '--ci', ...VALUE_FLAGS]);

export function posix(p: string): string {
  return p.split(path.sep).join('/');
}

/** `p` with links resolved, or just made absolute when it does not exist. */
export function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * --context on one line, with the same meaning. Re-serializing turns a number
 * JSON cannot hold (`1e400` is Infinity) into null, which would make the rerun
 * pass, so such a value is repeated as given. A JSON string cannot hold a
 * raw line break, so whitespace around one lies between tokens.
 */
function contextValue(raw: string): string {
  const parsed: unknown = JSON.parse(raw);
  const compact = JSON.stringify(parsed);
  if (isDeepStrictEqual(JSON.parse(compact), parsed)) return compact;
  // Each whitespace run with a line break becomes one space. One pass over
  // maximal runs: `\s*[\r\n]\s*` would retry at every space, quadratic in a long run.
  return raw.replace(/\s+/g, run => (/[\r\n]/.test(run) ? ' ' : run));
}

/** The flags the gate ran with, in one fixed order, read as `adfEvidence` reads them. */
function gateArgs(args: string[]): { words: string[]; contextFile: string | undefined } {
  const words = ['adf', 'evidence'];
  if (args.includes('--auto-measure')) words.push('--auto-measure');
  if (args.includes('--ci')) words.push('--ci');
  const contextFile = getFlag(args, '--context-file') || undefined;
  for (const flag of VALUE_FLAGS) {
    let value = getFlag(args, flag);
    // --context-file wins over --context, and an empty value is the default.
    if (!value || (flag === '--context' && contextFile)) continue;
    if (process.platform === 'win32' && PATH_FLAGS.has(flag)) value = value.replace(/\\/g, '/');
    // Same meaning on one line: the task is split on whitespace, and JSON is re-serialized.
    if (flag === '--task') value = value.replace(/\s+/g, ' ');
    if (flag === '--context') value = contextValue(value);
    words.push(flag, value);
  }
  return { words, contextFile };
}

/**
 * How to start this CLI from `cwd`, as separate words; null when unknown.
 * `distDir` is the directory that holds `bin.js`.
 */
export function cliStart(
  cwd: string,
  root: string,
  distDir: string = path.resolve(__dirname, '..'),
  pnp: boolean = process.versions.pnp !== undefined,
): string[] | null {
  if (pnp) {
    // Under Yarn Plug'n'Play the CLI sits in a package archive that node cannot
    // open by itself. `yarn charter` is right only where the dependency is declared.
    if (!PNP_MARKER_FILES.some(f => fs.existsSync(path.join(root, f)))) return null;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8')) as Record<string, Record<string, string> | undefined>;
      return pkg.dependencies?.['@stackbilt/cli'] || pkg.devDependencies?.['@stackbilt/cli']
        ? HOOK_CLI_COMMANDS.yarn.split(' ') : null;
    } catch {
      return null;
    }
  }
  const bin = path.join(distDir, 'bin.js');
  if (!fs.existsSync(bin)) return null;
  const real = realPath(bin);
  const start = (p: string) => ['node', posix(isInside(root, p) ? path.relative(cwd, p) : p)];
  if (real.split(path.sep).includes('node_modules')) {
    // Prefer the installed package's own path to a package manager's store path.
    for (let dir = cwd; ; dir = path.dirname(dir)) {
      const installed = path.join(dir, 'node_modules', '@stackbilt', 'cli', 'dist', 'bin.js');
      if (fs.existsSync(installed) && realPath(installed) === real) return start(installed);
      if (path.dirname(dir) === dir) break;
    }
  }
  return start(real);
}

export function isRegularFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** True for a directory, or anything else that exists but is not a regular file. */
export function isNotAFile(p: string): boolean {
  return fs.existsSync(p) && !isRegularFile(p);
}

/**
 * `args` for the same gate with `--auto-measure`, run from `to` instead of
 * `from` (both real paths). Relative path flags still name the same files.
 */
export function measureArgs(args: string[], from: string, to: string): string[] {
  const out = [...args];
  const added = args.includes('--auto-measure') ? [] : ['--auto-measure'];
  if (from !== to) {
    const move = (p: string) => (path.isAbsolute(p) ? p : path.relative(to, path.resolve(from, p)) || '.');
    for (const flag of PATH_FLAGS) {
      const value = getFlag(args, flag);
      if (value) out[out.indexOf(flag) + 1] = move(value);
    }
    // The default .ai is relative to the directory too.
    if (!getFlag(args, '--ai-dir')) added.push('--ai-dir', move('.ai'));
  }
  // In front, so a trailing flag with no value does not swallow them.
  return [...added, ...out];
}

/** `cwd` and `root` are real paths (see `realPath`), so they compare equal through links. */
export function gateRerun(args: string[], cwd: string, root: string): GateRerun {
  const { words, contextFile } = gateArgs(args);
  const start = cliStart(cwd, root);
  // No quoting keeps a line break on one line, so such a command is not printed.
  const unshowable = [...words, ...(start ?? [])].some(hasControlChar);
  // The fixed words (`adf`, `--ci`, ...) start with `-` but have no `.`, so every shell reads them bare.
  const quote = (w: string) => (FIXED_WORDS.has(w) ? { text: w, posixOnly: false } : quoteArg(w));
  const quoted = words.map(w => (unshowable ? { text: displayName(w), posixOnly: false } : quote(w)));
  const cli = unshowable ? null : start?.map(quoteArg) ?? null;
  const notes: string[] = [];
  if (unshowable) {
    notes.push('The command is not shown: an argument has a line break, control or invisible formatting character. Its arguments are shown as JSON strings.');
  } else if (!cli) {
    notes.push('Charter cannot tell how it was started here. Put your usual way of running it in front of the arguments shown.');
  }
  if ([...quoted, ...(cli ?? [])].some(q => q.posixOnly)) notes.push(POSIX_ONLY_NOTE);
  if (contextFile && !isRegularFile(path.resolve(cwd, contextFile))) {
    notes.push(`--context-file ${shownPath(contextFile)} is not a regular file, so its input must be supplied again.`);
  }
  if (!args.includes('--ci')) notes.push('Without --ci the command exits 0 even when a ceiling fails, so read its Verdict line.');
  const text = quoted.map(q => q.text).join(' ');
  return {
    command: cli ? `${cli.map(q => q.text).join(' ')} ${text}` : null,
    args: text,
    cwd: isInside(root, cwd) ? posix(path.relative(root, cwd)) || '.' : posix(cwd),
    notes,
  };
}
