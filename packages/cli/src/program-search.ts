/**
 * Stop Windows from finding programs in the current folder (GHSA-cxhf-c37h-5q9j).
 *
 * Charter runs `git`, `gh` and install commands by bare name, from the repository it works in.
 * Windows looks in the current folder before PATH, so a `git.exe` (or, through cmd.exe, a `git.bat`)
 * committed to that repository would run instead of the user's git. Two things stop that:
 *
 * - `NoDefaultCurrentDirectoryInExePath` makes cmd.exe skip the current folder, on every Node version,
 *   for Charter's shell commands and for every process it starts. `ComSpec`, which Node starts shell
 *   commands with, is set to the system's cmd.exe when it is missing or not a full path.
 * - Node's own search (spawn and execFile without a shell) honours that variable only from libuv 1.48
 *   (Node 20.11.1 and 22), so Charter finds such a program itself, on every Node version: in the
 *   absolute folders on PATH, as Node does, and never in the current folder or a relative PATH entry.
 *
 * bin.ts imports this module before anything else.
 */
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as path from 'node:path';
import { promisify } from 'node:util';

export function stopCurrentFolderProgramSearch(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return;
  env.NoDefaultCurrentDirectoryInExePath = '1';
  // Node starts a shell command with `ComSpec`, or a bare `cmd.exe` without it, which Node's own search
  // (before Node 20.11.1) looks for in the current folder. An MCP client's default environment has none.
  const comspec = valueOf(env, 'ComSpec');
  if (comspec === undefined || !isAbsoluteFolder(path.win32.dirname(comspec))) {
    const windows = [valueOf(env, 'SystemRoot'), valueOf(env, 'windir')].find((dir) => dir !== undefined && isAbsoluteFolder(dir));
    // With no Windows folder known, shell commands fail as for a missing cmd.exe: no guessed drive, whose
    // root any local user could create a `Windows` folder in.
    env.ComSpec = windows === undefined ? notInstalled('cmd.exe') : path.win32.join(windows, 'System32', 'cmd.exe');
  }
}

/**
 * The value of `name` in `env`, matching its case as Windows does. With several spellings, the one Node
 * keeps for a child: the first in sorted order.
 */
function valueOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === name.toUpperCase()).sort();
  return keys.length > 0 ? env[keys[0]] : undefined;
}

/** A drive or UNC folder: not one relative to the current folder or drive (`.`, `bin`, `\bin`, `C:bin`). */
function isAbsoluteFolder(dir: string): boolean {
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(dir);
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Where Node on Windows would find the program `name` on the PATH in `env`, without the current folder:
 * in each absolute PATH folder in turn, `name` as given if it has an extension, then `name.com`, then
 * `name.exe` (Node starts no other kind of file without a shell). Null if it is in none of them.
 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = isFile): string | null {
  const value = valueOf(env, 'PATH') ?? '';
  const extensions = [...(path.win32.extname(name) ? [''] : []), '.com', '.exe'];
  for (const entry of value.split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$|^'(.*)'$/, '$1$2');
    // A relative entry depends on the current folder or drive.
    if (!isAbsoluteFolder(dir)) continue;
    for (const extension of extensions) {
      const candidate = path.win32.join(dir, name + extension);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

/** A program named without a folder: one Windows would look for in the current folder. */
function isBareName(file: unknown): file is string {
  return typeof file === 'string' && file !== '' && !/[\\/:]/.test(file);
}

function isOptions(arg: unknown): arg is Record<string, unknown> {
  return arg !== null && typeof arg === 'object' && !Array.isArray(arg);
}

function optionsOf(args: unknown[]): { shell?: unknown; env?: NodeJS.ProcessEnv } | undefined {
  return args.find(isOptions);
}

/** `rest` with its options object replaced by `options`. */
function withOptions(rest: unknown[], options: Record<string, unknown>): unknown[] {
  return rest.map((arg) => (isOptions(arg) ? options : arg));
}

/**
 * Where a program that is on no PATH folder is started from: beneath node.exe, which is a file, so
 * nothing can be there and the call fails as for a program that is not installed (`ENOENT`). Not a
 * folder anyone could create, such as one at a drive's root (any local user can create those).
 */
export function notInstalled(file: string, execPath: string = process.execPath): string {
  return path.win32.join(execPath, file);
}

/**
 * The arguments after the program, with `argv0` set to the name it was called by, so the program sees
 * the same command line as before (execFile drops it, so there it sees the full path).
 */
export function withArgv0(rest: unknown[], name: string): unknown[] {
  const copy = [...rest];
  const at = copy.findIndex(isOptions);
  if (at !== -1) {
    const options = copy[at] as Record<string, unknown>;
    if (options.argv0 === undefined) copy[at] = { ...options, argv0: name };
    return copy;
  }
  // No options: they go after the arguments, or first if there are none (`spawn(file, options)`).
  const after = copy.length > 0 && (Array.isArray(copy[0]) || copy[0] == null) ? 1 : 0;
  if (after < copy.length && copy[after] == null) copy[after] = { argv0: name };
  else copy.splice(after, 0, { argv0: name });
  return copy;
}

type AnyFn = (...args: unknown[]) => unknown;
const RUNNERS = ['spawn', 'spawnSync', 'execFile', 'execFileSync'] as const;

/**
 * On Windows, makes `spawn`, `spawnSync`, `execFile` and `execFileSync` start a program named without a
 * folder from where `findOnPath` finds it, so Node never looks in the current folder. A program in no
 * PATH folder fails to start as a missing one does (`ENOENT`) instead of being looked for there. With
 * `shell: true` the command is left to cmd.exe (a full path in `ComSpec`), which honours
 * `NoDefaultCurrentDirectoryInExePath`; a shell named without a folder (`shell: 'bash'`) is found the same
 * way as a program. (`execSync` calls Node's own spawnSync, so a named shell there is not covered; Charter
 * names none.) A call whose `env` has no PATH is searched on Charter's PATH, as Node does. Returns a
 * function that undoes it.
 */
export function findProgramsOnPathOnly(
  target: Record<string, unknown> = childProcess as unknown as Record<string, unknown>,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = isFile,
): () => void {
  if (platform !== 'win32') return () => {};
  // Found programs, by PATH and name: Charter runs git many times. A missing one is looked for again.
  const found = new Map<string, string>();
  const resolve = (file: string, env: NodeJS.ProcessEnv): string => {
    const searched = valueOf(env, 'PATH') ?? valueOf(process.env, 'PATH') ?? '';
    const key = `${searched}\0${file.toLowerCase()}`;
    const at = found.get(key) ?? findOnPath(file, { PATH: searched }, exists);
    if (at !== null) {
      found.set(key, at);
      return at;
    }
    return notInstalled(file);
  };
  const wrap = (fn: AnyFn): AnyFn => function (this: unknown, file: unknown, ...rest: unknown[]) {
    const options = optionsOf(rest);
    const env = options?.env ?? process.env;
    const shell = options?.shell;
    if (options !== undefined && isBareName(shell)) {
      return fn.call(this, file, ...withOptions(rest, { ...options, shell: resolve(shell, env) }));
    }
    if (!isBareName(file) || shell) return fn.call(this, file, ...rest);
    return fn.call(this, resolve(file, env), ...withArgv0(rest, file));
  };
  const originals: Array<[string, unknown]> = [];
  for (const name of RUNNERS) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    originals.push([name, original]);
    const wrapped: AnyFn & { [promisify.custom]?: unknown } = wrap(original as AnyFn);
    // util.promisify(execFile) uses this form, which calls Node's own execFile, not the export.
    const custom = (original as { [promisify.custom]?: unknown })[promisify.custom];
    if (typeof custom === 'function') wrapped[promisify.custom] = wrap(custom as AnyFn);
    target[name] = wrapped;
  }
  syncBuiltinESMExports();
  return () => {
    for (const [name, original] of originals) target[name] = original;
    syncBuiltinESMExports();
  };
}

stopCurrentFolderProgramSearch();
findProgramsOnPathOnly();
