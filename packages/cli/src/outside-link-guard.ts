/**
 * A cloned repository can commit symbolic links, and the operating system follows them when Charter
 * writes: with `.ai/core.adf` or `.charter/config.json` as a link to `~/.bashrc`, that file is
 * overwritten. Charter writes in dozens of places, so this guard wraps Node's `fs` once, at startup, on
 * every platform (GHSA-j4x3-rr9v-x6r5):
 *
 * - a write to a path in the repository must land in the repository, and not in its `.git` folder,
 *   where a hook would run;
 * - a path in an `.ai/` folder, read or written, must stay in that folder or in another `.ai/` of the
 *   repository;
 * - a file copied from the repository, such as for a backup, must be in it; with `strictReads`, so must
 *   any file read from it, for the commands that write text they read into the repository.
 *
 * A link to something that is not there is refused too: a write through it would create that, and only the
 * system knows for certain where. Links that stay inside, such as `CLAUDE.md` to `AGENTS.md`, work as before. So does what is under
 * `.git/`, which a repository cannot commit, and a path outside the repository that the user gave.
 * It covers the `charter` program, not code that calls the packages.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAFE_GIT_CONFIG, safeGitEnv } from './git-safe';
import { trimTrailing } from './untrusted-path';

type Access = 'read' | 'list' | 'copy' | 'write' | 'entry';
/**
 * What a function does with each of its path arguments. `copy` is a read whose text lands in another file;
 * `entry` acts on the link itself, not on what it leads to.
 */
const FUNCTIONS: Record<string, Access[]> = {
  readFile: ['read'], createReadStream: ['read'], readdir: ['list'], opendir: ['list'],
  writeFile: ['write'], appendFile: ['write'], createWriteStream: ['write'], truncate: ['write'],
  mkdir: ['write'], mkdtemp: ['write'], chmod: ['write'], chown: ['write'], utimes: ['write'],
  copyFile: ['copy', 'write'], cp: ['copy', 'write'],
  rename: ['entry', 'entry'], unlink: ['entry'], rm: ['entry'], rmdir: ['entry'],
};

function pathOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString();
  try {
    return value instanceof URL ? fileURLToPath(value) : null;
  } catch {
    return null; // Node rejects the call itself
  }
}

/** Whether `p` is `dir` or in it. Both absolute. */
function inside(dir: string, p: string): boolean {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function opensForWriting(flags: unknown): boolean {
  if (typeof flags === 'number') {
    const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants;
    return (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) !== 0;
  }
  return typeof flags === 'string' && /[wa+]/.test(flags);
}

export interface OutsideLinkGuardOptions {
  cwd?: string;
  /** The folder given with --ai-dir; every `.ai` folder in the repository is covered without it. */
  aiDir?: string;
  /** Other folders the command works in, from its flags. */
  folders?: string[];
  /** Refuse to read a file in the repository through a link to outside it, whatever the file is. */
  strictReads?: boolean;
  warn?: (message: string) => void;
}

/**
 * Whether `process.cwd()` names the folder Charter runs in. Node replaces bytes that are not valid text, so
 * the guard would check a folder that is not there, or a lookalike, while relative paths open in the real one.
 */
export function knowsCurrentFolder(): boolean {
  if (!process.cwd().includes('\uFFFD')) return true;
  const here = fs.statSync('.', { bigint: true });
  const named = fs.statSync(process.cwd(), { bigint: true, throwIfNoEntry: false });
  return named !== undefined && named.dev === here.dev && named.ino === here.ino;
}

/** Wraps `fs` as described above. A refused call throws, with a message on stderr too, once for each path. Returns a function that undoes it. */
export function installOutsideLinkGuard(options: OutsideLinkGuardOptions = {}): () => void {
  const { realpathSync, lstatSync, existsSync } = fs;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const givenAiDir = options.aiDir === undefined ? undefined : path.resolve(cwd, options.aiDir);
  const warn = options.warn ?? ((message: string) => void process.stderr.write(`${message}\n`));
  const warned = new Set<string>();

  /** The repositories around a folder, the nearest first. */
  const gitRoots = (from: string): string[] => {
    const roots: string[] = [];
    for (let dir = from; ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) roots.push(dir);
      if (path.dirname(dir) === dir) return roots;
    }
  };
  /** The folders the command works in, each with the repository around it, if there is one. */
  const projects = [cwd, ...(options.folders ?? []), ...(givenAiDir === undefined ? [] : [path.dirname(givenAiDir)])]
    .map(dir => path.resolve(cwd, dir)).map(dir => ({ dir, root: gitRoots(dir)[0] ?? dir }));

  /**
   * Whether `root` has files of `dir` in it. A folder that was unpacked in a home folder which is a git
   * repository itself is not part of that repository, and may not link to the rest of it.
   */
  const tracks = (() => {
    const known = new Map<string, boolean>();
    return (root: string, dir: string): boolean => {
      if (root === dir) return true;
      let answer = known.get(dir);
      if (answer === undefined) {
        try {
          const env = safeGitEnv();
          for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
          answer = execFileSync('git', ['--literal-pathspecs', ...SAFE_GIT_CONFIG, 'ls-files', '--', path.relative(root, dir)], { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).length > 0;
        } catch (err) {
          answer = (err as NodeJS.ErrnoException).code === 'ENOBUFS'; // a long list is a yes
        }
        known.set(dir, answer);
      }
      return answer;
    };
  })();

  /** Where `p` leads. The system says so for what is there; the rest of the path can hold no link. */
  const realPath = (p: string): string => {
    try {
      return realpathSync.native(p);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      // Some Windows drives have no native answer
      if (code !== 'ENOENT') return process.platform === 'win32' ? realpathSync(p) : (() => { throw err; })();
    }
    if (lstatSync(p, { throwIfNoEntry: false })) throw new Error(`${p} is a link to something that is not there`);
    const name = path.basename(p);
    if (name === '..' || name === '.' || path.dirname(p) === p) throw new Error(`${p} is not there`);
    return path.join(realPath(path.dirname(p)), name);
  };

  /** Why `p` is refused, or null. */
  const refusal = (given: string, access: Access): string | null => {
    const p = path.resolve(given);
    // Most calls are plain reads, such as of source files: answered before any look at the disk
    const plainRead = access === 'list' || (access === 'read' && !options.strictReads);
    if (plainRead && !(givenAiDir !== undefined && inside(givenAiDir, p)) && !p.toLowerCase().split(path.sep).includes('.ai')) return null;
    // As the system reads it: it does not take `link/..` out, except on Windows
    const raw = process.platform === 'win32' ? p : trimTrailing(path.isAbsolute(given) ? given : `${process.cwd()}/${given}`, '/') || '/';
    // Each of these holds p, and p must stay in every one: a folder can be in another, or be a link itself
    const holders = projects.filter(({ dir, root }) => inside(dir, p) || inside(root, p)).map(({ dir, root }) => ({ dir: inside(dir, p) ? dir : root, root }));
    // The nearest can be reached through a link in one around it, so p must stay in those too
    const around = gitRoots(path.dirname(p));
    const nearest = around[0] as string | undefined;
    if (nearest !== undefined && !holders.some(({ root }) => inside(nearest, root))) holders.push({ dir: nearest, root: nearest });
    if (nearest !== undefined && path.relative(nearest, p).split(path.sep)[0].toLowerCase() === '.git') return refusal(nearest, 'write');

    const shortest = (dirs: string[]): string | undefined => [...dirs].sort((a, b) => a.length - b.length)[0];
    const outermost = shortest(holders.map(({ root }) => root));
    const top = shortest([...holders.map(({ root }) => root), ...around]);
    const parts = outermost === undefined ? [] : path.relative(outermost, p).split(path.sep);
    const at = parts.map(part => part.toLowerCase()).lastIndexOf('.ai');
    const aiDir = givenAiDir !== undefined && inside(givenAiDir, p) ? givenAiDir
      : at === -1 ? undefined : path.join(outermost!, ...parts.slice(0, at + 1));
    if (aiDir === undefined && plainRead) return null;

    try {
      const real = access === 'entry' ? path.join(realPath(path.dirname(raw)), path.basename(raw)) : realPath(raw);
      if (top !== undefined && path.relative(path.join(realPath(top), path.relative(top, p)), real) === '') return null; // no link on the way
      for (const root of around) {
        if (!inside(realPath(root), real)) return `it leads outside ${root}, to ${real}`;
      }
      for (const { dir, root } of holders) {
        if (!inside(realPath(root), real)) return `it leads outside ${root}, to ${real}`;
        if (path.relative(realPath(root), real).toLowerCase().split(path.sep).includes('.git')) return `it leads into the .git folder, to ${real}`;
        if (!inside(realPath(dir), real) && !tracks(root, dir)) return `it leads outside ${dir}, to ${real}, and git tracks nothing in ${dir}`;
      }
      const shared = holders.length > 0 && holders.every(({ root }) => path.relative(realPath(root), real).toLowerCase().split(path.sep).includes('.ai'));
      if (aiDir !== undefined && p !== aiDir && !shared && !inside(realPath(aiDir), real)) return `it leads outside ${path.basename(aiDir)}/, to ${real}`;
      return null;
    } catch (err) {
      return `where it leads could not be checked (${err instanceof Error ? err.message : String(err)})`;
    }
  };

  const check = (args: unknown[], accesses: Access[]): Error | null => {
    for (const [i, access] of accesses.entries()) {
      const p = pathOf(args[i]);
      if (p === null || p.includes('\0')) continue;
      const why = refusal(p, access);
      if (why === null) continue;
      const message = `Charter does not follow the link at ${p}: ${why}. Put a real file or folder there.`;
      // The log is written on every run, and a run does not need it
      if (!warned.has(p) && !/[\\/]telemetry([\\/]events\.ndjson)?$/.test(path.resolve(p))) {
        warned.add(p);
        warn(`Warning: ${message}`);
      }
      return Object.assign(new Error(message), { code: 'ERR_CHARTER_OUTSIDE_LINK', path: p });
    }
    return null;
  };

  type AnyFn = (this: unknown, ...args: unknown[]) => unknown;
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const patch = (target: object, name: string, wrap: (original: AnyFn) => AnyFn): void => {
    const holder = target as Record<string, unknown>;
    const original = holder[name];
    if (typeof original !== 'function') return;
    originals.push([holder, name, original]);
    holder[name] = Object.assign(wrap(original as AnyFn), original);
  };
  const patchAll = (name: string, accesses: (args: unknown[]) => Access[]): void => {
    const throwing = (original: AnyFn): AnyFn => function (...args) {
      const error = check(args, accesses(args));
      if (error) throw error;
      return original.apply(this, args);
    };
    patch(fs, `${name}Sync`, throwing);
    patch(fs, name, name.startsWith('create') ? throwing : original => function (...args) {
      const error = check(args, accesses(args));
      if (!error) return original.apply(this, args);
      const callback = args.at(-1);
      if (typeof callback !== 'function') throw error;
      return void process.nextTick(() => callback(error));
    });
    patch(fs.promises, name, original => async function (...args) {
      const error = check(args, accesses(args));
      if (error) throw error;
      return original.apply(this, args);
    });
  };
  for (const [name, accesses] of Object.entries(FUNCTIONS)) patchAll(name, () => accesses);
  patchAll('open', args => [opensForWriting(args[1]) ? 'write' : 'read']);

  return () => {
    for (const [holder, name, original] of originals.reverse()) holder[name] = original;
  };
}
