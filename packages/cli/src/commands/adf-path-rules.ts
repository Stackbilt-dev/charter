/**
 * Rules that name a file (#447): a rule whose text names the file by its
 * path, by a folder above it or by a glob binds that file, whichever module
 * holds the rule. `core.adf` saying "`packages/app/locales/*.json` is
 * overwritten by the sync" binds `packages/app/locales/de-DE.json`, although
 * no trigger routes there and a default module "applies to every file".
 *
 * Strict, so that prose is not read as a path. A mention binds only when it
 * is one of:
 * - `file`:   the file's own path from the repo root (or from the folder
 *             that holds `.ai/`);
 * - `glob`:   a pattern with `*`, `?` or `{a,b}` and at least one `/`, which
 *             matches the whole path as a shell glob would (`*` stays inside
 *             one folder, `**` crosses folders);
 * - `folder`: a path, written with a `/`, of a folder the file is in. Only
 *             in a load-bearing section, and only when the folder holds at
 *             most a quarter of the repository's files: "handlers live in
 *             `src/commands/`" describes a layout, and a rule about most of
 *             the repository is a default rule, which every file already
 *             follows;
 * - `name`:   the end of the file's path (`parser.ts`, `src/parser.ts`) when
 *             exactly one file in the repository ends that way.
 * A bare word is never a path. A bare file name such as `index.ts` or
 * `package.json`, which several files share, binds none of them: the rule
 * does not say which one it means. A glob without a folder (`*.json`) binds
 * nothing either, since it names a kind of file, not a place.
 *
 * Pure text matching against the repo's file list. No network.
 */

import * as path from 'node:path';
import { parseAdf } from '@stackbilt/adf';
import type { Manifest } from '@stackbilt/adf';
import { displayFrom } from './adf-ceilings';
import { sectionIndex } from './adf-manifest-register';
import { locate, readModuleText, sectionItems } from './adf-rule-source';

export type PathMentionKind = 'file' | 'glob' | 'folder' | 'name';

export interface PathRule {
  module: string;
  section: string;
  /** The section's weight, e.g. `load-bearing` or `advisory`; null when it has none. */
  weight: string | null;
  rule: string;
  /** The module file, repo-relative, and the rule's 1-based line. */
  file: string;
  line: number;
  /** The path, folder or glob in the rule's text that names the file, as written. */
  names: string;
  kind: PathMentionKind;
  /** The requested files (as labelled) this rule names. */
  for: string[];
}

const TOKEN = /[A-Za-z0-9_@.*?{},[\]~+-]/;
/** Path-like tokens of a rule's text: backtick spans without spaces, and bare tokens. */
export function pathMentions(text: string): string[] {
  const out = new Set<string>();
  const add = (raw: string): void => {
    let t = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    // Sentence punctuation after a path is not part of it; a trailing `/` is.
    t = t.replace(/[.,;:!?]+$/, '');
    if (t === '' || t.startsWith('/') || t.startsWith('../') || t.includes('//') || /^[A-Za-z]:/.test(t)) return;
    // A path has a folder or an extension in it; a plain word is not one.
    if (!/[A-Za-z0-9]/.test(t) || !/[/.]/.test(t)) return;
    out.add(t);
  };
  const rest = text.replace(/`([^`\n]+)`/g, (_all, span: string) => {
    if (!/\s/.test(span.trim())) add(span.trim());
    return ' ';
  });
  let token = '';
  let skip = false;
  for (const ch of `${rest} `) {
    if (TOKEN.test(ch) || ch === '/' || ch === '\\') {
      token += ch;
      continue;
    }
    // `https://host/x`, `C:\x`: a URL or a drive path, not a repo path.
    if (ch === ':' && token !== '') skip = true;
    if (token !== '' && !skip) add(token);
    if (ch !== ':') skip = false;
    token = '';
  }
  return [...out];
}

const GLOB_CHARS = /[*?{]/;

/** A shell glob as a RegExp over a `/`-separated path; null when it is not one this reads. */
export function globToRegExp(glob: string): RegExp | null {
  let re = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**/` crosses any number of folders, also none.
        if (glob[i + 2] === '/') {
          re += '(?:[^/]+/)*';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      depth++;
      re += '(?:';
    } else if (c === '}' && depth > 0) {
      depth--;
      re += ')';
    } else if (c === ',' && depth > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  if (depth !== 0) return null;
  try {
    return new RegExp(`^${re}$`);
  } catch {
    return null;
  }
}

/** The repository's files, to tell a name that one file has from a name that several share. */
export interface RepoFiles {
  /** How many repo files end with `/<tail>` or are `<tail>`. */
  endingWith(tail: string): number;
  /** The share (0 to 1) of the repo's files under `folder`, which ends with `/`. */
  share(folder: string): number;
}

/** A folder with a larger share of the repo's files than this is layout, not a place a rule is about. */
export const FOLDER_SHARE_LIMIT = 0.25;

export function repoFileIndex(files: readonly string[]): RepoFiles {
  const counts = new Map<string, number>();
  return {
    endingWith(tail) {
      let n = counts.get(tail);
      if (n === undefined) {
        const suffix = `/${tail}`;
        n = files.filter(f => f === tail || f.endsWith(suffix)).length;
        counts.set(tail, n);
      }
      return n;
    },
    share(folder) {
      let n = counts.get(folder);
      if (n === undefined) {
        n = files.filter(f => f.startsWith(folder)).length;
        counts.set(folder, n);
      }
      return files.length === 0 ? 0 : n / files.length;
    },
  };
}

/**
 * How `mention` names the file at `rel` (repo-relative, `/` separators), or
 * null when it does not. See the top of this file for each kind. A folder
 * counts only with `folders` (the rule is in a load-bearing section).
 */
export function mentionNames(mention: string, rel: string, repo: RepoFiles, folders = true): PathMentionKind | null {
  if (GLOB_CHARS.test(mention)) {
    if (!mention.includes('/')) return null;
    const re = globToRegExp(mention.endsWith('/') ? `${mention}**` : mention);
    return re !== null && re.test(rel) ? 'glob' : null;
  }
  // A root file named without a folder (`package.json`) is that file only when no other file shares the name.
  if (mention === rel) return mention.includes('/') || repo.endingWith(mention) <= 1 ? 'file' : null;
  const folder = mention.endsWith('/') ? mention : `${mention}/`;
  if (mention.includes('/') && rel.startsWith(folder)) {
    return folders && repo.share(folder) <= FOLDER_SHARE_LIMIT ? 'folder' : null;
  }
  if (mention.endsWith('/')) return null;
  // The end of the path: only a file name (it has an extension, or is a dotfile), and only when no other file shares it.
  const base = mention.split('/').pop() as string;
  if (!/^\.?[^.]+\.[A-Za-z0-9_.-]*[A-Za-z0-9]$|^\.[A-Za-z0-9_-]+$/.test(base)) return null;
  if (rel !== mention && !rel.endsWith(`/${mention}`)) return null;
  return repo.endingWith(mention) === 1 ? 'name' : null;
}

const KIND_ORDER: Record<PathMentionKind, number> = { file: 0, name: 1, glob: 2, folder: 3 };

export interface PathRuleInput {
  /** Repo-relative path, `/` separators; null when the file is outside the repo. */
  rel: string | null;
  /** The same file from the folder that holds `.ai/`, when that is not the repo root. */
  projectRel?: string | null;
  label: string;
}

/**
 * Every rule, in every module the manifest lists (default ones included),
 * whose text names one of `files`. Most exact first: the file itself, then a
 * name only it has, a glob, the deepest folder. A module that cannot be read
 * or parsed is skipped here (`readBindingRules` reports the ones that load).
 */
export function readPathRules(
  aiDir: string,
  manifest: Manifest,
  files: PathRuleInput[],
  root: string,
  repoFiles: readonly string[],
): PathRule[] {
  const inside = files.filter(f => f.rel !== null);
  if (inside.length === 0) return [];
  const repo = repoFileIndex(repoFiles);
  const modules = [...new Set([...manifest.defaultLoad, ...manifest.onDemand.map(m => m.path)])];
  const out: PathRule[] = [];
  for (const mod of modules) {
    const modPath = path.join(path.resolve(aiDir), mod);
    const raw = readModuleText(modPath);
    if (typeof raw !== 'string') continue;
    let sections;
    try {
      sections = parseAdf(raw).sections;
    } catch {
      continue;
    }
    const file = displayFrom(root, modPath);
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const index = sectionIndex(lines);
    const seen = new Map<string, number>();
    for (const section of sections) {
      const occurrence = seen.get(section.key) ?? 0;
      seen.set(section.key, occurrence + 1);
      // A section the parser keeps as one block of text (a list broken by a code fence, say) is read
      // line by line: each line is a rule of its own, and the whole block is not what names the file.
      const items = sectionItems(section).flatMap(item => item.includes('\n')
        ? item.split('\n').map(l => l.trim().replace(/^[-*]\s+/, '')).filter(l => l !== '')
        : [item]);
      let at: number[] | undefined;
      items.forEach((rule, i) => {
        const mentions = pathMentions(rule);
        if (mentions.length === 0) return;
        let best: { names: string; kind: PathMentionKind } | undefined;
        const owners: string[] = [];
        for (const f of inside) {
          let mine: { names: string; kind: PathMentionKind } | undefined;
          for (const rel of [f.rel, f.projectRel]) {
            if (!rel) continue;
            for (const names of mentions) {
              const kind = mentionNames(names, rel, repo, section.weight === 'load-bearing');
              if (kind === null) continue;
              const closer = mine === undefined || KIND_ORDER[kind] < KIND_ORDER[mine.kind] ||
                (kind === mine.kind && names.length > mine.names.length);
              if (closer) mine = { names, kind };
            }
          }
          if (mine === undefined) continue;
          owners.push(f.label);
          if (best === undefined || KIND_ORDER[mine.kind] < KIND_ORDER[best.kind]) best = mine;
        }
        if (best === undefined) return;
        at ??= locate(lines, section.key, items, occurrence, index);
        out.push({ module: mod, section: section.key, weight: section.weight ?? null, rule, file, line: at[i], names: best.names, kind: best.kind, for: owners });
      });
    }
  }
  return out
    .map((r, i) => ({ r, i }))
    .sort((a, b) => KIND_ORDER[a.r.kind] - KIND_ORDER[b.r.kind] || b.r.names.length - a.r.names.length || a.i - b.i)
    .map(({ r }) => r);
}
