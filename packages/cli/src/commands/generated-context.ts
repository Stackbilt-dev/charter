import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LEGACY_SESSION_START } from './pointer-templates';
import { parseAdf } from '@stackbilt/adf';

/**
 * Identify the runtime artifact, not a hand-authored module named context.adf.
 * Read from its sections, so the file still counts after `adf fmt --write`
 * adds decorations and reorders them, or with CRLF line endings (#448).
 */
export function isGeneratedContextModule(file: string, content: string, caseInsensitive = false): boolean {
  if ((caseInsensitive ? file.toLowerCase() : file) !== 'context.adf') return false;
  let sections;
  try {
    sections = parseAdf(content).sections;
  } catch {
    return false;
  }
  const generatedSections = new Set(['ROLE', 'STATE', 'OPEN_WORK', 'RECENT_ACTIVITY', 'PENDING_DECISIONS', 'WARNINGS']);
  if (sections.some(section => !generatedSections.has(section.key))) return false;
  const find = (key: string) => sections.find(section => section.key === key)?.content;
  const role = find('ROLE');
  const state = find('STATE');
  return role?.type === 'text' && role.value === 'Live session snapshot for warm-start context'
    && ['OPEN_WORK', 'RECENT_ACTIVITY', 'PENDING_DECISIONS'].every(key => find(key) !== undefined)
    && state?.type === 'map'
    && ['GENERATED_AT', 'EXPIRES_AT', 'SOURCES_REQUESTED', 'SOURCES_USED', 'REPO_ROOT']
      .every(key => state.entries.some(entry => entry.key === key));
}

/**
 * Remove one exact generated session preamble (written through 2.x, before the
 * preflight block replaced it in #448); leave additions and edits visible.
 */
export function stripGeneratedPointerSession(file: string, content: string): string {
  if (file !== 'CLAUDE.md') return content;
  return content.replace(/\r\n/g, '\n').replace(LEGACY_SESSION_START, '');
}

/** Files `charter context-refresh` rewrites in the ADF directory on every run (#474). */
export const GENERATED_CONTEXT_FILES = ['context.adf', 'context.snapshot.json'] as const;

/**
 * Directory, relative to the working directory, where `charter context-refresh`
 * persists the repo-intel snapshot when that source is enabled (#474).
 */
export const REPO_INTEL_DIR = '.charter/repo-intel';

/** True when `<aiDir>/context.adf` exists and is not the generated snapshot (or can't be parsed). */
export function hasHandAuthoredContextModule(aiDir: string): boolean {
  let content: string;
  try {
    content = fs.readFileSync(path.join(aiDir, 'context.adf'), 'utf-8');
  } catch {
    return false;
  }
  return !isGeneratedContextModule('context.adf', content);
}

type IgnoreState = 'ignored' | 'unignored' | 'none';

/**
 * How git's ignore rules treat each name in `dir`: ignored, explicitly
 * un-ignored by a `!` pattern, or matched by no pattern. Asks
 * `git check-ignore --no-index`, so every ignore file and glob counts, and a
 * tracked file is judged by its patterns alone. Null outside a git work tree
 * or when git is unavailable.
 */
function gitIgnoreStates(dir: string, names: readonly string[]): Map<string, IgnoreState> | null {
  const run = spawnSync('git', ['check-ignore', '--no-index', '--verbose', '--non-matching', '-z', '--stdin'], {
    cwd: dir,
    input: names.map(name => `${name}\0`).join(''),
    encoding: 'utf-8',
    windowsHide: true,
  });
  if (run.error || (run.status !== 0 && run.status !== 1)) return null;
  // -z -v: <source> NUL <linenum> NUL <pattern> NUL <pathname> NUL per name.
  const fields = run.stdout.split('\0');
  const states = new Map<string, IgnoreState>();
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const pattern = fields[i + 2];
    states.set(fields[i + 3], pattern === '' ? 'none' : pattern.startsWith('!') ? 'unignored' : 'ignored');
  }
  return names.every(name => states.has(name)) ? states : null;
}

/** The same question answered from `<dir>/.gitignore` alone, by exact entries (`name`, `/name`, `!name`, `!/name`; the last one wins). */
function fileIgnoreStates(existing: string, names: readonly string[]): Map<string, IgnoreState> {
  const lines = existing.split(/\r?\n/).map(line => line.trim());
  const states = new Map<string, IgnoreState>();
  for (const name of names) {
    let state: IgnoreState = 'none';
    for (const line of lines) {
      if (line === name || line === `/${name}`) state = 'ignored';
      else if (line === `!${name}` || line === `!/${name}`) state = 'unignored';
    }
    states.set(name, state);
  }
  return states;
}

/**
 * Keep the generated context files out of git through `<aiDir>/.gitignore`
 * (#474). Appends only the names no ignore rule covers yet, and never rewrites
 * a line already there. A name the user un-ignored with a `!` pattern is left
 * alone. Inside a git work tree every ignore file and glob is consulted
 * (`context.*` covers both names); outside one, only exact entries in
 * `<aiDir>/.gitignore` count.
 */
export function ensureGeneratedContextGitignore(aiDir: string): 'created' | 'updated' | 'present' {
  const file = path.join(aiDir, '.gitignore');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
  const states = gitIgnoreStates(aiDir, GENERATED_CONTEXT_FILES) ?? fileIgnoreStates(existing ?? '', GENERATED_CONTEXT_FILES);
  const missing = GENERATED_CONTEXT_FILES.filter(f => states.get(f) === 'none');
  if (missing.length === 0) return 'present';
  const header = '# Charter: regenerated by `charter context-refresh` on every run';
  if (existing === null) {
    fs.writeFileSync(file, `${header}\n${missing.join('\n')}\n`);
    return 'created';
  }
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, `${existing}${sep}${header}\n${missing.join('\n')}\n`);
  return 'updated';
}

/**
 * Make `dir` ignore itself with a `.gitignore` holding `*`, unless one is
 * already there (#474). Used for `.charter/repo-intel/`, whose contents
 * `charter context-refresh` rewrites; works whatever `.charter/.gitignore` says.
 */
export function ensureSelfIgnoringDir(dir: string): void {
  const file = path.join(dir, '.gitignore');
  if (fs.existsSync(file)) return;
  fs.writeFileSync(file, '# Charter: regenerated by `charter context-refresh`\n*\n');
}
