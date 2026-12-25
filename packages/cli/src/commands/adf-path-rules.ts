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
 * - `glob`:   a pattern with `*`, `?` or `{a,b}` that starts with a plain
 *             folder name and matches the whole path as a shell glob would
 *             (`*` stays inside one folder, `**` crosses folders). It has
 *             a folder's limits: it matches at most a quarter of the
 *             repository's files, and one that only says where (`src/**`,
 *             `docs/*`) needs a load-bearing section, as a folder does;
 * - `folder`: a path, written with a `/`, of a folder the file is in. Only
 *             in a load-bearing section, and only when the folder holds at
 *             most a quarter of the repository's files: "handlers live in
 *             `src/commands/`" describes a layout, and a rule about most of
 *             the repository is a default rule, which every file already
 *             follows;
 * - `name`:   the end of the file's path (`parser.ts`, `src/parser.ts`) when
 *             exactly one file in the repository ends that way, and it is
 *             this file (not one that is still to be written).
 * A bare word is never a path. A bare file name such as `index.ts` or
 * `package.json`, which several files share, binds none of them: the rule
 * does not say which one it means. A glob without a folder (`*.json`) binds
 * nothing either, since it names a kind of file, not a place; nor does
 * a glob that starts with `**`.
 *
 * Names are compared as git stores them, case and all: `SRC/Parser.ts` in a
 * rule does not name `src/Parser.ts`, also on Windows, where both open the
 * same file. Folding case would bind two files that differ only in case on
 * Linux to each other's rules. The file asked about is another matter: the
 * caller gives it as asked and by its name on disk (adf-preflight.ts).
 *
 * Pure text matching against the repo's file list. No network.
 */

import * as path from 'node:path';
import { parseAdf } from '@stackbilt/adf';
import type { AdfSection, Manifest } from '@stackbilt/adf';
import { displayFrom } from './adf-ceilings';
import { sectionIndex } from './adf-manifest-register';
import { readModuleText, sectionItems } from './adf-rule-source';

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

/** What a path may be made of. `[ ]` stay in, for names such as `app/[id]/page.tsx`. */
const TOKEN_RUN = /[A-Za-z0-9_@.*?{},[\]~+/\\-]+/g;
/**
 * What may stand right before a path, and right after it: space, a quote
 * (straight or curly), a bracket around it, sentence punctuation, a dash.
 */
const BEFORE = /[\s("'<[,;\u2018\u201C\u2013\u2014]/;
const AFTER = /[\s)"'>\];:!\u2019\u201D\u2013\u2014]/;
const MAX_MENTION = 256;
/**
 * Text in backticks or double quotes (straight or curly), on one line. No
 * span holds its own opening quote, so a line of unclosed quotes is read
 * once, not once for each quote.
 */
const QUOTED = /`([^`\n]+)`|"([^"\n]+)"|\u201C([^\u201C\u201D\n]+)\u201D/g;

function cleanPath(raw: string): string | null {
  let t = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  // Sentence punctuation after a path is not part of it; a trailing `/` is.
  // A loop from the end: `/[.,;:!?]+$/` tries every start in a long run of dots.
  let end = t.length;
  while (end > 0 && '.,;:!?'.includes(t[end - 1])) end--;
  t = t.slice(0, end);
  if (t === '' || t.length > MAX_MENTION || t.startsWith('/') || t.startsWith('~') || t.startsWith('../') || t.includes('//')) return null;
  // A path has a folder or an extension in it; a plain word is not one.
  if (!/[A-Za-z0-9]/.test(t) || !/[/.]/.test(t)) return null;
  return t;
}

/**
 * Paths with a space in them, which a rule can only write in backticks or
 * double quotes (`my pkg/s.ts`). Such a span names a file only by its whole
 * path: a part of it (`pkg/s.ts`) is not what the rule wrote, and most such
 * spans are commands.
 */
export function quotedSpacedPaths(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(QUOTED)) {
    const span = (m[1] ?? m[2] ?? m[3]).trim();
    const t = /\s/.test(span) ? cleanPath(span) : null;
    if (t !== null) out.add(t);
  }
  return [...out];
}

/**
 * Path-like tokens of a rule's text: backtick spans without spaces, and bare
 * tokens. A bare token counts only when it stands on its own: a piece of a
 * longer word cut at a character no path here has (`packages/<pkg>/test`,
 * `https://host/x`, `C:\x`, `$DIR/x`) is not the path the rule wrote, and
 * nor is a piece of a quoted text with spaces (`"my dir/a.ts"` is not
 * `dir/a.ts`). A `:` after a path is punctuation (`src/d.ts: generated`, a
 * map entry's key). Markdown emphasis around a path (`**src/a.ts**`) and one
 * bracket of `[see src/f.ts]` are taken off; `src/a.ts,src/b.ts` is two paths.
 * A backtick span is taken as written: `__tests__/__snapshots__` keeps its
 * underscores. Outside backticks, underscores around a path that has more of
 * them may be its own or emphasis (`_src/my_file.ts_`): both readings count.
 */
export function pathMentions(text: string): string[] {
  const out = new Set<string>();
  const add = (raw: string, code = false): void => {
    // `**src/a.ts**`, `*src/a.ts*`, `_src/a.ts_`: emphasis, not a glob or a name with underscores around it.
    // Not in backticks, where nothing is emphasis.
    const emphasis = code ? null : /^(\*\*|__|\*|_)(.+)\1$/.exec(raw);
    if (emphasis === null || !/[A-Za-z0-9]/.test(emphasis[2])) return one(raw);
    // `__tests__/__snapshots__` or `_src/my_file.ts_`: the underscores may be the names' own, so it is read both ways.
    if (emphasis[1].startsWith('_') && emphasis[2].includes(emphasis[1])) one(raw);
    one(emphasis[2]);
  };
  const one = (spelling: string): void => {
    let t = spelling;
    // `[src/f.ts]` is a Markdown link's text, and `src/f.ts]` the end of `[see src/f.ts]`: not names with brackets in them.
    if (/^\[[^[\]]+\]$/.test(t)) t = t.slice(1, -1);
    else if (t.endsWith(']') && !t.includes('[')) t = t.slice(0, -1);
    else if (t.startsWith('[') && !t.includes(']')) t = t.slice(1);
    // A comma outside braces separates two paths.
    const parts = t.includes(',') && !t.includes('{') ? t.split(',') : [t];
    for (const part of parts) {
      const clean = cleanPath(part);
      if (clean !== null) out.add(clean);
    }
  };
  const rest = text
    .replace(QUOTED, (_all, tick?: string, straight?: string, curly?: string) => {
      const span = (tick ?? straight ?? curly ?? '').trim();
      // Quoted text with a space is one thing (a command, or a path with a space): its words are not paths.
      if (/\s/.test(span)) return ' ';
      if (tick !== undefined) add(span, true);
      return tick !== undefined ? ' ' : ` ${span} `;
    })
    // `[text](target)`: two mentions, not one word.
    .replace(/\]\(/g, '] (');
  for (const m of rest.matchAll(TOKEN_RUN)) {
    const before = m.index === 0 ? ' ' : rest[m.index - 1];
    const after = rest[m.index + m[0].length] ?? ' ';
    if (BEFORE.test(before) && AFTER.test(after)) add(m[0]);
  }
  return [...out];
}

const GLOB_CHARS = /[*?{]/;
/** A glob may expand to this many plain patterns (`{a,b}{c,d}` is four); one that needs more is not read. */
const MAX_ALTERNATIVES = 64;

/** `{a,b}` groups written out, innermost first; null when unbalanced or past the limit. */
function expandBraces(glob: string): string[] | null {
  let done: string[] = [];
  let todo = [glob];
  while (todo.length > 0) {
    const next: string[] = [];
    for (const g of todo) {
      const close = g.indexOf('}');
      const open = close === -1 ? -1 : g.lastIndexOf('{', close);
      if (close === -1 && !g.includes('{')) {
        done.push(g);
        continue;
      }
      if (open === -1) return null;
      for (const part of g.slice(open + 1, close).split(',')) next.push(g.slice(0, open) + part + g.slice(close + 1));
    }
    if (done.length + next.length > MAX_ALTERNATIVES) return null;
    todo = next;
  }
  done = [...new Set(done)];
  return done;
}

/** One path segment against one pattern segment (`*`, `?`, literals): two pointers, back to the last `*` on a miss. */
function segmentMatches(pattern: string, name: string, work: GlobWork): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    work.left--;
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) {
      p++;
      n++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = n;
    } else if (star !== -1) {
      p = star + 1;
      n = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Pattern segments against path segments; a `**` segment takes any number of folders, also none. */
function segmentsMatch(pattern: string[], segments: string[], work: GlobWork): boolean {
  work.left -= pattern.length;
  // reach[j]: the pattern so far can end after `j` path segments. One row per pattern segment.
  let reach = new Array<boolean>(segments.length + 1).fill(false);
  reach[0] = true;
  for (const pat of pattern) {
    const next = new Array<boolean>(segments.length + 1).fill(false);
    if (pat === '**') {
      let any = false;
      for (let j = 0; j <= segments.length; j++) {
        any = any || reach[j];
        next[j] = any;
      }
    } else {
      for (let j = 0; j < segments.length; j++) {
        if (reach[j] && segmentMatches(pat, segments[j], work)) next[j + 1] = true;
      }
    }
    reach = next;
  }
  return reach[segments.length];
}

/**
 * How much matching the globs of one answer may still do, in steps (about one
 * per character compared). Matching one path is cheap; counting how much of
 * a large repository a glob matches is not, and a module can hold hundreds
 * of globs.
 */
export interface GlobWork {
  left: number;
}

/** Steps for one answer: about a second at worst, and far more than the rules of a real `.ai/` need. */
export const GLOB_WORK_LIMIT = 50_000_000;

export interface Glob {
  /** True when the glob matches the whole of `rel` (`/` separators). `work`, when given, is charged for the steps. */
  matches(rel: string, work?: GlobWork): boolean;
  /**
   * True when the glob says where and not what: its last segment is only
   * wildcards (`src/**`, `docs/*`), so it names a folder's contents.
   */
  folderLike: boolean;
  /** True when its first segment is a plain name, so it names a place in the repository. */
  rooted: boolean;
}

/**
 * A shell glob over a `/`-separated path: `*` and `?` stay inside one
 * segment, a `**` segment crosses folders (`**` inside a longer segment is
 * `*`), `{a,b}` is either. Null when the braces do not balance or expand to
 * more than MAX_ALTERNATIVES patterns. The work is bounded by pattern
 * segments x path segments x segment length for each alternative: the
 * pattern comes from repository text, so it must not be able to stall the
 * answer (a RegExp built from it could backtrack for minutes).
 */
export function compileGlob(glob: string): Glob | null {
  if (glob.length > MAX_MENTION) return null;
  const alternatives = expandBraces(glob);
  if (alternatives === null || alternatives.length === 0) return null;
  const patterns = alternatives.map(a => a.split('/').map(seg => (seg === '**' ? seg : seg.replace(/\*{2,}/g, '*'))));
  const wild = (seg: string): boolean => /^[*?]+$/.test(seg);
  return {
    matches: (rel, work = { left: Infinity }) => {
      const segments = rel.split('/');
      return patterns.some(p => segmentsMatch(p, segments, work));
    },
    folderLike: patterns.some(p => wild(p[p.length - 1])),
    rooted: patterns.every(p => p[0] !== '' && !/[*?]/.test(p[0])),
  };
}

/** The repository's files, to tell a name that one file has from a name that several share. */
export interface RepoFiles {
  /** How many repo files end with `/<tail>` or are `<tail>`. */
  endingWith(tail: string): number;
  /** True when `file` is one of the repo's files. */
  has(file: string): boolean;
  /** The share (0 to 1) of the repo's files under `folder`, which ends with `/`. */
  share(folder: string): number;
  /**
   * The share (0 to 1) of the repo's files that `glob` (as written, the cache
   * key) matches; null when the answer's glob work ran out before it was
   * counted. Such a glob is then listed in `unchecked`.
   */
  shareMatching(glob: string, matches: Glob['matches']): number | null;
  /** Globs that match an asked file but whose share of the repository could not be counted. */
  unchecked: string[];
}

/** A folder with a larger share of the repo's files than this is layout, not a place a rule is about. */
export const FOLDER_SHARE_LIMIT = 0.25;

export function repoFileIndex(files: readonly string[], work: GlobWork = { left: GLOB_WORK_LIMIT }): RepoFiles {
  const counts = new Map<string, number>();
  const unchecked: string[] = [];
  const all = new Set(files);
  return {
    unchecked,
    has: file => all.has(file),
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
    shareMatching(glob, matches) {
      const key = `glob\0${glob}`;
      let n = counts.get(key);
      if (n === undefined) {
        n = 0;
        for (const f of files) {
          if (work.left <= 0) break;
          if (matches(f, work)) n++;
        }
        if (work.left <= 0) {
          if (!unchecked.includes(glob)) unchecked.push(glob);
          return null;
        }
        counts.set(key, n);
      }
      return files.length === 0 ? 0 : n / files.length;
    },
  };
}

/**
 * How `mention` names the file at `rel` (repo-relative, `/` separators), or
 * null when it does not. See the top of this file for each kind. A folder
 * counts only with `folders` (the rule is in a load-bearing section). `self`
 * is the file's path from the repo root when `rel` is its path from the
 * folder that holds `.ai/`.
 */
export function mentionNames(mention: string, rel: string, repo: RepoFiles, folders = true, self = rel): PathMentionKind | null {
  // A name one file has names the asked file only when that one file is it: not a new `lib/parser.ts` beside `src/parser.ts`.
  const onlyMine = (): boolean => repo.endingWith(mention) === 1 && repo.has(self);
  if (GLOB_CHARS.test(mention)) {
    if (!mention.includes('/')) return null;
    const written = mention.endsWith('/') ? `${mention}**` : mention;
    const glob = compileGlob(written);
    // A glob must name a place (`**/*.ts` names a kind of file, as `*.ts` does), and has a folder's
    // limits: at most a quarter of the repository, and, when it only says where (`src/**`), a
    // load-bearing section.
    if (glob === null || !glob.rooted || !glob.matches(rel)) return null;
    if (glob.folderLike && !folders) return null;
    const share = repo.shareMatching(written, glob.matches);
    return share !== null && share <= FOLDER_SHARE_LIMIT ? 'glob' : null;
  }
  // A root file named without a folder (`package.json`) is that file only when no other file shares the name.
  if (mention === rel) return mention.includes('/') || repo.endingWith(mention) === 0 || onlyMine() ? 'file' : null;
  const folder = mention.endsWith('/') ? mention : `${mention}/`;
  if (mention.includes('/') && rel.startsWith(folder)) {
    return folders && repo.share(folder) <= FOLDER_SHARE_LIMIT ? 'folder' : null;
  }
  if (mention.endsWith('/')) return null;
  // The end of the path: only a file name (it has an extension, or is a dotfile), and only when no other file shares it.
  const base = mention.split('/').pop() as string;
  if (!/^\.?[^.]+\.[A-Za-z0-9_.-]*[A-Za-z0-9]$|^\.[A-Za-z0-9_-]+$/.test(base)) return null;
  if (rel !== mention && !rel.endsWith(`/${mention}`)) return null;
  return onlyMine() ? 'name' : null;
}

export interface RuleItem {
  /** The whole rule on one line: a wrapped item's lines joined by a space. */
  text: string;
  /** Its first line as written, to find it in the file. */
  first: string;
}

/**
 * A section's rules, each whole. The text on the header line
 * (`CONSTRAINTS: only for releases`) is a rule too. A wrapped list item, a
 * list broken by a code fence and `path: note` rows make the parser keep the
 * section as one block of text: see `rulesIn` for how it is taken apart.
 */
function ruleItems(section: AdfSection): RuleItem[] {
  return [...(section.inline ? [section.inline] : []), ...sectionItems(section)].flatMap(rulesIn);
}

/** A line that starts a rule of its own in a block of text: a bullet, or a `key: note` row. */
const RULE_START = /^(?:[-*]\s+\S|\S+:\s)/;

/**
 * The rules in one item of a section: one, or each rule of a section kept as
 * one block of text. A block is taken apart only when every line at the
 * margin, after the first (which may be the header line's text), is a bullet
 * or a `key: note` row. Any other block (prose wrapped at the margin, a list
 * with a code fence in it) is one rule, whole: where its rules start and end
 * is not known.
 */
export function rulesIn(block: string): RuleItem[] {
  const lines = block.split('\n').filter(l => l.trim() !== '');
  if (!lines.slice(1).every(l => /^\s/.test(l) || RULE_START.test(l))) {
    return [{ text: lines.map(l => l.trim()).join(' '), first: lines[0].trim() }];
  }
  const out: RuleItem[] = [];
  let current: string[] | undefined;
  const flush = (): void => {
    if (current) out.push({ text: current.join(' '), first: current[0] });
    current = undefined;
  };
  for (const line of lines) {
    if (/^\s/.test(line) && current) current.push(line.trim());
    else {
      flush();
      current = [line.trim().replace(/^[-*]\s+/, '')];
    }
  }
  flush();
  return out;
}

/** The 1-based line each item starts on, searched in order from the section's header line; the header line when not found. */
function locateItems(lines: string[], index: Array<{ line: number; key: string }>, key: string, occurrence: number, items: RuleItem[]): number[] {
  const header = index.filter(s => s.key === key)[occurrence]?.line;
  if (header === undefined) return items.map(() => 0);
  const end = index.find(s => s.line > header)?.line ?? lines.length;
  let cursor = header;
  return items.map((item) => {
    for (let i = cursor; i < end; i++) {
      if (lines[i].includes(item.first)) {
        // The next item may be on the same line only when this one is the header's own text.
        cursor = i === header ? i : i + 1;
        return i + 1;
      }
    }
    return header + 1;
  });
}

const KIND_ORDER: Record<PathMentionKind, number> = { file: 0, name: 1, glob: 2, folder: 3 };

/** One spelling of a requested file. A file given in two spellings (as asked, as on disk) is two inputs with one label. */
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
  return readPathRulesWithin(aiDir, manifest, files, root, repoFiles).rules;
}

export interface PathRulesResult {
  rules: PathRule[];
  /**
   * Globs in rules that match one of the files but were not counted against
   * the repository, because the answer's glob work (GLOB_WORK_LIMIT) ran out.
   * Whether they bind is unknown; empty in any ordinary `.ai/`.
   */
  unchecked: string[];
}

/** `readPathRules`, and the globs it could not finish checking within `work`. */
export function readPathRulesWithin(
  aiDir: string,
  manifest: Manifest,
  files: PathRuleInput[],
  root: string,
  repoFiles: readonly string[],
  work: GlobWork = { left: GLOB_WORK_LIMIT },
): PathRulesResult {
  const inside = files.filter(f => f.rel !== null);
  if (inside.length === 0) return { rules: [], unchecked: [] };
  const repo = repoFileIndex(repoFiles, work);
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
      const items = ruleItems(section);
      const at = locateItems(lines, index, section.key, occurrence, items);
      items.forEach((item, i) => {
        const mentions = pathMentions(item.text);
        const spaced = quotedSpacedPaths(item.text);
        if (mentions.length === 0 && spaced.length === 0) return;
        let best: { names: string; kind: PathMentionKind } | undefined;
        const owners: string[] = [];
        for (const f of inside) {
          let mine: { names: string; kind: PathMentionKind } | undefined;
          for (const rel of [f.rel, f.projectRel]) {
            if (!rel) continue;
            // A quoted path with a space names only the file with exactly that path.
            if (spaced.includes(rel)) mine = { names: rel, kind: 'file' };
            for (const names of mentions) {
              const kind = mentionNames(names, rel, repo, section.weight === 'load-bearing', f.rel as string);
              if (kind === null) continue;
              const closer = mine === undefined || KIND_ORDER[kind] < KIND_ORDER[mine.kind] ||
                (kind === mine.kind && names.length > mine.names.length);
              if (closer) mine = { names, kind };
            }
          }
          if (mine === undefined) continue;
          // One label per file: a file may be given in two spellings.
          if (!owners.includes(f.label)) owners.push(f.label);
          if (best === undefined || KIND_ORDER[mine.kind] < KIND_ORDER[best.kind]) best = mine;
        }
        if (best === undefined) return;
        out.push({ module: mod, section: section.key, weight: section.weight ?? null, rule: item.text, file, line: at[i], names: best.names, kind: best.kind, for: owners });
      });
    }
  }
  const rules = out
    .map((r, i) => ({ r, i }))
    .sort((a, b) => KIND_ORDER[a.r.kind] - KIND_ORDER[b.r.kind] || b.r.names.length - a.r.names.length || a.i - b.i)
    .map(({ r }) => r);
  return { rules, unchecked: repo.unchecked };
}
