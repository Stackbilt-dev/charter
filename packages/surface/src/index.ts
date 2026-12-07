/**
 * @stackbilt/surface — API Surface Extraction
 *
 * Extracts two things from a project:
 *   1. HTTP routes (Hono, Express, itty-router) via regex matching
 *   2. Database schema (D1 schema.sql CREATE TABLE statements)
 *
 * Runtime dependency on Zod only — the schemas below are the authoritative
 * input/output contract shared by the CLI and MCP tool adapters.
 *
 * Trade-off: misses exotic patterns (dynamic route registration,
 * programmatic middleware chains). Captures the 95% case for Cloudflare
 * Worker projects, which is the primary use case for Charter.
 */

import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';

// ============================================================================
// Constants — exported so schema defaults and in-function fallbacks share
// the same source of truth (same pattern as DEFAULT_MAX_DEPTH in blast).
// ============================================================================

/** Default source file extensions scanned for HTTP route registrations. */
export const DEFAULT_SURFACE_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
];

/** Default directories skipped when walking the source tree. */
export const DEFAULT_SURFACE_IGNORE_DIRS: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  '.git',
  '.next',
  '.turbo',
  '.wrangler',
  '.claude',
  'coverage',
  '__tests__',
  '__mocks__',
  '__fixtures__',
];

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'all'];

/**
 * Where a scan result comes from. Only `implemented` results describe what the
 * scanned project itself exposes:
 *   - `generated`: the registration sits inside a string literal, so it is code
 *     the file emits (a scaffold or code generator), not code it runs.
 *   - `fixture` / `example` / `template`: the file lives in a fixtures,
 *     examples or templates directory at the repo root or a package root (or
 *     is named `*.fixture.*`, `*.example.*`, `*.template.*`).
 * These are heuristics: a scope other than `implemented` means "likely not
 * served", not proof.
 */
export const SURFACE_SCOPES = ['implemented', 'generated', 'fixture', 'example', 'template'] as const;
export type SurfaceScope = (typeof SURFACE_SCOPES)[number];

// File-name infixes are singular only: `email.templates.ts` or
// `user.samples.ts` is a module about templates or samples, often one that
// serves them, while `server.example.ts` is an example of a server.
const PATH_SCOPES: Array<{ scope: SurfaceScope; dir: RegExp; infix: RegExp }> = [
  { scope: 'fixture', dir: /^_*(?:fixtures?|testdata)_*$/i, infix: /\.fixture\./i },
  { scope: 'example', dir: /^_*(?:examples?|samples?|demos?)_*$/i, infix: /\.(?:example|sample)\./i },
  { scope: 'template', dir: /^_*(?:templates?)_*$/i, infix: /\.(?:template|tmpl)\./i },
];
/**
 * Directories that hold workspace packages: `packages/<name>/` is a package
 * root even when no package.json is passed in. extractSurface also treats
 * every directory with a package.json as a package root (`workers/api/`).
 */
const WORKSPACE_CONTAINERS = /^(?:packages|apps|libs|services|modules|plugins)$/i;
/** Test directories a fixtures directory may sit in: `test/fixtures/`. */
const TEST_DIRS = /^(?:tests?|spec|e2e)$/i;

/**
 * Classify a path (relative to the scan root) by its file name and by where it
 * sits. A fixtures, examples or templates directory only counts at the repo
 * root or a package root (`examples/`, `packages/x/templates/`), or directly
 * inside a test directory there (`test/fixtures/`). A package root is
 * `<container>/<name>/` for the containers `packages`, `apps`, `libs`,
 * `services`, `modules` and `plugins`, plus any directory in `packageRoots`
 * (scan-root-relative paths with `/`; extractSurface passes every directory
 * that holds a package.json). Under an app's own source tree
 * (`src/routes/templates/`, `src/fixtures/`) those are ordinary resource
 * names, so the path stays `implemented`. A path outside the scan root (with
 * `..`, or absolute) is judged by its file name only, so directories above the
 * root never count. File names count at any depth by their singular infix:
 * `*.fixture.*`, `*.example.*`, `*.sample.*`, `*.template.*`, `*.tmpl.*`.
 */
export function classifyPathScope(relPath: string, packageRoots?: ReadonlySet<string>): SurfaceScope {
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.');
  const fileName = segments.pop() ?? '';
  const outside = path.isAbsolute(relPath) || /^[A-Za-z]:/.test(normalized) || segments.includes('..');
  const anchored: string[] = [];
  if (!outside) {
    const bases = [0];
    if (segments.length > 2 && WORKSPACE_CONTAINERS.test(segments[0])) bases.push(2);
    if (packageRoots && packageRoots.size > 0) {
      let prefix = '';
      for (let k = 1; k < segments.length; k++) {
        prefix = k === 1 ? segments[0] : `${prefix}/${segments[k - 1]}`;
        if (packageRoots.has(prefix) && !bases.includes(k)) bases.push(k);
      }
    }
    for (const b of bases) {
      if (b >= segments.length) continue;
      anchored.push(segments[b]);
      if (TEST_DIRS.test(segments[b]) && b + 1 < segments.length) anchored.push(segments[b + 1]);
    }
  }
  for (const { scope, dir, infix } of PATH_SCOPES) {
    if (anchored.some((seg) => dir.test(seg)) || infix.test(fileName)) return scope;
  }
  return 'implemented';
}

// ============================================================================
// Zod schemas — authoritative runtime contract shared with CLI + MCP adapters
// ============================================================================

export const RouteSchema = z.object({
  method: z.string().describe('HTTP method, uppercased (GET, POST, …).'),
  path: z.string().describe('Route path as written in source, starting with `/`.'),
  file: z.string().describe('Source file, relative to the scan root.'),
  line: z.number().int().nonnegative().describe('1-based line number of the registration.'),
  framework: z
    .enum(['hono', 'express', 'itty', 'unknown'])
    .describe('Detected framework based on import statements in the file.'),
  prefix: z
    .string()
    .optional()
    .describe('Router prefix if detected via `.basePath(...)`.'),
  scope: z
    .enum(SURFACE_SCOPES)
    .optional()
    .describe(
      'Where the route comes from, a heuristic. Only `implemented` routes are likely endpoints the project serves; `generated` routes sit inside a string literal (code a generator emits), and `fixture`/`example`/`template` routes live under those directories. Always set by extractRoutes; treat a missing value as `implemented`.',
    ),
});

export const SchemaColumnSchema = z.object({
  name: z.string(),
  type: z.string().describe('Column type as written, uppercased with whitespace removed (e.g. VARCHAR(255)).'),
  nullable: z.boolean(),
  primaryKey: z.boolean(),
  unique: z.boolean(),
  defaultValue: z.string().optional(),
});

export const SchemaTableSchema = z.object({
  name: z.string(),
  columns: z.array(SchemaColumnSchema),
  file: z.string().describe('Source SQL file, relative to the scan root.'),
  line: z.number().int().positive().describe('1-based line number of the CREATE TABLE statement.'),
  scope: z
    .enum(SURFACE_SCOPES)
    .optional()
    .describe(
      'Where the table comes from: `implemented`, or `fixture`/`example`/`template` when the SQL file lives under those directories. Always set by extractSchema; treat a missing value as `implemented`.',
    ),
});

export type Route = z.infer<typeof RouteSchema>;
export type SchemaColumn = z.infer<typeof SchemaColumnSchema>;
export type SchemaTable = z.infer<typeof SchemaTableSchema>;

// ============================================================================
// Types
// ============================================================================

export interface Surface {
  root: string;
  routes: Route[];
  schemas: SchemaTable[];
  summary: {
    routeCount: number;
    schemaTableCount: number;
    routesByMethod: Record<string, number>;
    routesByFramework: Record<string, number>;
    /** Count of routes per scope (see SURFACE_SCOPES). Always set by extractSurface. */
    routesByScope?: Record<string, number>;
  };
}

export interface ExtractOptions {
  /** root directory (default: cwd) */
  root?: string;
  /** file extensions to scan for routes (default: ts, tsx, js, jsx, mjs) */
  extensions?: string[];
  /** directories to ignore */
  ignoreDirs?: string[];
  /** explicit schema file path(s); default: auto-detect schema.sql anywhere under root */
  schemaPaths?: string[];
  /** path patterns (relative to root, supports * and **) to exclude from scanning */
  excludeGlobs?: string[];
}

// ============================================================================
// File walking
// ============================================================================

/**
 * Match a relative path against a glob pattern.
 * Supports `*` (within a path segment) and `**` (across segments).
 * Plain strings without wildcards match if the relPath equals or is nested
 * under the pattern (i.e., prefix + `/`).
 */
function matchGlob(pattern: string, relPath: string): boolean {
  const p = relPath.replace(/\\/g, '/');
  const pat = pattern.replace(/\\/g, '/').replace(/\/$/, '');

  if (!pat.includes('*')) {
    return p === pat || p.startsWith(pat + '/');
  }

  // Escape regex metacharacters except * which we handle specially.
  const regexStr = pat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\x00')       // placeholder for **
    .replace(/\*/g, '[^/]*')        // * → within-segment wildcard
    .replace(/\x00\//g, '(?:[^/]+/)*')  // **/ → zero-or-more path segments
    .replace(/\x00/g, '.*');        // trailing ** → anything

  return new RegExp(`^(?:${regexStr})(?:/.*)?$`).test(p);
}

function walkFiles(
  dir: string,
  root: string,
  extensions: Set<string>,
  ignoreDirs: Set<string>,
  excludeGlobs: string[],
  out: string[] = [],
  packageRoots?: Set<string>
): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (excludeGlobs.length > 0 && excludeGlobs.some((g) => matchGlob(g, rel))) continue;
    if (entry.isDirectory()) {
      walkFiles(full, root, extensions, ignoreDirs, excludeGlobs, out, packageRoots);
    } else if (entry.isFile()) {
      if (extensions.has(path.extname(entry.name))) out.push(full);
      if (packageRoots && entry.name === 'package.json' && dir !== root) {
        packageRoots.add(path.relative(root, dir).replace(/\\/g, '/'));
      }
    }
  }
  return out;
}

// ============================================================================
// Route extraction
// ============================================================================

/**
 * Extract HTTP routes from a source file.
 *
 * Detects:
 *   - Hono / Express: `app.get('/path', handler)`, `router.post('/path', ...)`
 *   - Route prefix via `app.route('/api', subRouter)` or `.basePath('/api')`
 *   - itty-router: same pattern as Hono
 *
 * Returns routes with the source file path, line number and scope. A
 * registration that sits inside a string literal (code a generator emits) is
 * scoped `generated`; a file under a top-level or package-level fixtures,
 * examples or templates directory gives its routes that scope (see
 * classifyPathScope, which also reads `packageRoots`). Pass `filePath`
 * relative to the scan root.
 *
 * `generated` comes from a lexical heuristic, not a parser, and it leans
 * towards `implemented`, because calling a real route "not served" misleads
 * more than listing an emitted one. A registration is `generated` when all of
 * it (`app.get('/path'`) sits:
 *   - inside a quoted or template string that opens and closes on its own
 *     line (a template only when the whole-file scan saw the same template
 *     open and close there, and not in one of its `${...}` parts), read
 *     from the start of the line up to the first character the whole-file
 *     scan puts in a template the line did not open (so a line that starts
 *     inside a template or `${...}` gets no same-line claim), or
 *   - inside a multi-line template literal that the whole-file scan closed
 *     cleanly and that holds no other registration, that opens where an
 *     expression can start (after `=`, `(`, `,`, `:`, `return`, ..., also as
 *     a tagged template such as dedent`...` or String.raw`...` there), and
 *     whose closing backtick is followed by something that can follow an
 *     expression (`;`, `)`, `,`, `.`, an operator or a line break).
 * A quote that directly follows a word other than a keyword (`It's` in JSX
 * text) does not open a string, and a line that starts with `/` gets no
 * same-line claim (regex or division depends on the line before). JSX text
 * holding quotes or backticks on the same line as a route can still fool it.
 * Runs in time linear in the length of the source.
 */
export function extractRoutes(source: string, filePath: string, packageRoots?: ReadonlySet<string>): Route[] {
  const routes: Route[] = [];
  // Strip block comments and line comments before scanning, preserving line
  // numbers, and note which characters sit inside template literals.
  const scan = scanSource(source);
  const { stripped } = scan;
  const lines = stripped.split('\n');
  const pathScope = classifyPathScope(filePath, packageRoots);

  // Detect basePath (applies to this router within the file)
  let basePath: string | undefined;
  const basePathMatch = stripped.match(/\.basePath\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/);
  if (basePathMatch) basePath = basePathMatch[1];

  // Framework detection from import statements (use original source —
  // detectFramework only looks at import lines which aren't commented out)
  const framework = detectFramework(source);

  // Pattern: <identifier>.METHOD('/path', ...)
  // Requires the path to start with '/' to avoid matching arbitrary method calls
  // like obj.get(key) or list.post(item) that happen to share method names.
  const routePattern = new RegExp(
    `\\b([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\.\\s*(${HTTP_METHODS.join('|')})\\s*\\(\\s*['"\`](/[^'"\`]*)['"\`]`,
    'gi'
  );

  const found: Array<{ route: Route; onLine: boolean; template: number }> = [];
  const perTemplate = new Map<number, number>();
  let lineStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    routePattern.lastIndex = 0;
    // The line's own string spans, read once and only for a line with a
    // match, then walked in step with the matches (both come in order), so a
    // minified bundle with thousands of registrations on one line stays linear.
    let spans: Array<[number, number, boolean]> | undefined;
    let s = 0;
    let match: RegExpExecArray | null;
    while ((match = routePattern.exec(line)) !== null) {
      if (spans === undefined) spans = lineStringSpans(line, lineStart, scan);
      const start = match.index;
      const last = start + match[0].length - 1; // the path's closing quote
      while (s < spans.length && spans[s][1] <= start) s++;
      // In a template span, a match that starts in a `${...}` part is code.
      const onLine =
        s < spans.length &&
        spans[s][0] < start &&
        last < spans[s][1] &&
        (!spans[s][2] || scan.templateAt[lineStart + start] !== 0);
      let template = scan.templateAt[lineStart + start] - 1;
      if (template >= 0 && scan.templateAt[lineStart + last] - 1 !== template) template = -1;
      if (template >= 0) perTemplate.set(template, (perTemplate.get(template) ?? 0) + 1);
      found.push({
        onLine,
        template,
        route: {
          method: match[2].toUpperCase(),
          path: match[3],
          file: filePath,
          line: i + 1,
          framework,
          prefix: basePath,
        },
      });
    }
    lineStart += line.length + 1;
  }

  for (const { route, onLine, template } of found) {
    const t = template >= 0 ? scan.templates[template] : undefined;
    const inCleanTemplate =
      t !== undefined &&
      scan.balanced &&
      t.end !== -1 &&
      t.opensExpression &&
      perTemplate.get(template) === 1 &&
      closesExpression(stripped, t.end);
    const emitted = onLine || inCleanTemplate;
    route.scope = pathScope !== 'implemented' ? pathScope : emitted ? 'generated' : 'implemented';
    routes.push(route);
  }

  return routes;
}

/** Significant characters after which a `/` starts a regex literal, not a division. */
const REGEX_PRECEDERS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '~', '^']);
/** Keywords after which a `/` starts a regex literal. */
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'await', 'yield', 'void', 'else', 'delete', 'throw', 'new', 'do']);
/** Keywords a string literal may directly follow, as minified code writes them (`return"x"`, `from"hono"`). */
const QUOTE_KEYWORDS = new Set([...REGEX_KEYWORDS, 'instanceof', 'from', 'import', 'export', 'default', 'extends', 'as', 'satisfies']);
/** Characters or keywords after which a template literal can open an expression. */
const TEMPLATE_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '+', '=>']);
const TEMPLATE_KEYWORDS = new Set(['return', 'yield', 'await', 'case', 'default', 'export']);

const WORD_CHAR = /[A-Za-z0-9_$]/;
const SPACE = /\s/;

/**
 * The last significant token before `end` in `text`: an operator character
 * (`=>` as one token), a keyword or identifier, or `a` for a closing bracket,
 * quote or number, after which a `/` divides. It reads back only over
 * whitespace and one word, so the callers, which call it at a `/`, a quote or
 * a backtick, read each character a bounded number of times.
 */
function lastToken(text: string | string[], end: number): string {
  let j = end - 1;
  while (j >= 0 && SPACE.test(text[j])) j--;
  if (j < 0) return '';
  const ch = text[j];
  if (/[A-Za-z_$]/.test(ch)) {
    let k = j;
    while (k > 0 && WORD_CHAR.test(text[k - 1])) k--;
    let word = '';
    for (let m = k; m <= j; m++) word += text[m];
    return word;
  }
  if (ch === '>' && j > 0 && text[j - 1] === '=') return '=>';
  // `i++ / 2`: what follows `++` or `--` is never an operand, so `/` divides.
  if ((ch === '+' || ch === '-') && j > 0 && text[j - 1] === ch) return 'a';
  if (/[0-9)\]'"`}>]/.test(ch)) return 'a';
  return ch;
}

/**
 * Whether a `/` at `i` starts a regex literal. Never for `</`, or for `/>`
 * after a word (JSX tags), never after `}` or `>` (a block, an object or a JSX
 * tag), never after a postfix `++` or `--`, and only after an operator, an
 * opening bracket, `=>` or a keyword such as `return`.
 */
function startsRegex(text: string | string[], i: number, rawPrev: string, next: string): boolean {
  if (rawPrev === '<') return false;
  const tok = lastToken(text, i);
  // `/>` after a word closes a JSX tag, even after one such as `in`
  // (`<Fade in />`), and so does one that starts a line read on its own;
  // after an operator it opens a regex (`replace(/>/g, '')`).
  if (next === '>' && (tok === '' || /^[A-Za-z_$]/.test(tok))) return false;
  return REGEX_PRECEDERS.has(tok) || tok === '=>' || REGEX_KEYWORDS.has(tok);
}

/**
 * Whether a quote at `i` can open a string. In JavaScript a string never
 * directly follows an identifier or a number except after a keyword, so the
 * quote in JSX text such as `It's` or `Don't` is text, not a string.
 */
function opensQuote(text: string | string[], i: number): boolean {
  const prev = text[i - 1];
  if (prev === undefined || !WORD_CHAR.test(prev)) return true;
  return QUOTE_KEYWORDS.has(lastToken(text, i));
}

/**
 * Whether a backtick at `end` opens a template where an expression starts:
 * after `=`, `(`, `,`, `return` and the like, or as a tagged template
 * (dedent`...`, String.raw`...`) whose tag sits there.
 */
function opensTemplateExpression(text: string | string[], end: number): boolean {
  const tok = lastToken(text, end);
  if (TEMPLATE_PRECEDERS.has(tok) || TEMPLATE_KEYWORDS.has(tok)) return true;
  if (!/^[A-Za-z_$]/.test(tok) || QUOTE_KEYWORDS.has(tok)) return false;
  // Walk back over the tag, `a.b.c`, to what precedes it.
  let j = end - 1;
  for (;;) {
    while (j >= 0 && SPACE.test(text[j])) j--;
    while (j >= 0 && WORD_CHAR.test(text[j])) j--;
    let k = j;
    while (k >= 0 && SPACE.test(text[k])) k--;
    if (k >= 0 && text[k] === '.') {
      j = k - 1;
      continue;
    }
    break;
  }
  const before = lastToken(text, j + 1);
  return TEMPLATE_PRECEDERS.has(before) || TEMPLATE_KEYWORDS.has(before);
}

/**
 * Whether what follows the closing backtick at `end` can follow an
 * expression: `;`, `)`, `,`, `.`, an operator, or a line break before
 * anything but `<` or `{`. A backtick in JSX text that the scan took for a
 * closing one is usually followed by more text or by `</tag>`.
 */
function closesExpression(text: string, end: number): boolean {
  let j = end + 1;
  let newline = false;
  while (j < text.length && SPACE.test(text[j])) {
    if (text[j] === '\n') newline = true;
    j++;
  }
  if (j >= text.length) return true;
  const c = text[j];
  if (c === '<' || c === '{') return false;
  return newline || /[;),.\]}:+?=!&|]/.test(c);
}

/**
 * A function giving the index just past the regex literal that starts at `i`
 * of `text`, or -1 when none closes on its line. Results are shared between
 * calls, keyed by position and character-class state, so a line full of `/`
 * that never close (`(/[` repeated) is still read once, not once per `/`.
 */
function regexEnds(text: string): (i: number) => number {
  // memo[j * 2 + inClass] is the answer from that state, or -2 when unknown;
  // allocated on the first call, since most texts never need it.
  let memo: Int32Array | undefined;
  return (i: number): number => {
    if (memo === undefined) memo = new Int32Array(2 * (text.length + 2)).fill(-2);
    const visited: number[] = [];
    let j = i + 1;
    let inClass = 0;
    let result = -1;
    while (j < text.length && text[j] !== '\n') {
      const key = j * 2 + inClass;
      const known = memo[key];
      if (known !== -2) {
        result = known;
        break;
      }
      visited.push(key);
      const c = text[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '[') inClass = 1;
      else if (c === ']') inClass = 0;
      else if (c === '/' && inClass === 0) {
        result = j + 1;
        break;
      }
      j++;
    }
    for (const key of visited) memo[key] = result;
    return result;
  };
}

/**
 * The quoted and template strings that open and close on a comment-stripped
 * line, as [opening, closing, isTemplate] in order. A template span runs from
 * its opening backtick to its closing one, `${...}` parts included; a match
 * that starts inside a `${...}` part is code, which the caller checks. The
 * line is read on its own, so a mistake elsewhere in the file cannot add a
 * span, and it must agree with the whole-file scan: a template span needs that
 * scan to have seen the same template open and close on this line, and
 * reading stops at the first character that scan puts in a template body the
 * line did not open (a line that starts inside a template or `${...}`, for
 * example). Reading also stops where the line cannot be read further with
 * confidence: at `//`, at a string that does not close on the line, or at a
 * `/` that starts the line. One pass, so linear in the length of the line.
 */
function lineStringSpans(line: string, lineStart: number, scan: SourceScan): Array<[number, number, boolean]> {
  const spans: Array<[number, number, boolean]> = [];
  const regexEnd = regexEnds(line);
  const lineEnd = lineStart + line.length;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const at = scan.templateAt[lineStart + i];
    if (at !== 0 && !(ch === '`' && scan.templates[at - 1].start === lineStart + i)) break;
    if (ch === '/') {
      const next = line[i + 1] ?? '';
      if (next === '/') break;
      if (next !== '>' && lastToken(line, i) === '') break;
      if (startsRegex(line, i, line[i - 1] ?? '', next)) {
        const end = regexEnd(i);
        if (end !== -1) {
          i = end;
          continue;
        }
      }
      i++;
      continue;
    }
    if (ch === '`') {
      // The whole-file scan saw this template open here (checked above); it
      // must close on this line too. When that scan lost track somewhere
      // (`balanced` false), also require the line's next backtick to be the
      // close, so its reading of `${...}` parts is not trusted alone.
      const t = at === 0 ? undefined : scan.templates[at - 1];
      if (t === undefined || t.end === -1 || t.end >= lineEnd) break;
      const close = t.end - lineStart;
      if (!scan.balanced) {
        let j = i + 1;
        while (j < line.length && line[j] !== '`') j += line[j] === '\\' ? 2 : 1;
        if (j !== close) break;
      }
      spans.push([i, close, true]);
      i = close + 1;
      continue;
    }
    if ((ch === '"' || ch === "'") && opensQuote(line, i)) {
      let j = i + 1;
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
      if (j >= line.length) break; // unterminated on this line: no claim from here on
      if (scan.templateAt[lineStart + j] !== 0) break; // the file scan reads this quote as template text
      spans.push([i, j, false]);
      i = j + 1;
      continue;
    }
    i++;
  }
  return spans;
}

interface TemplateSpan {
  /** Index of the opening backtick. */
  start: number;
  /** Index of the closing backtick, or -1 when the file ends first. */
  end: number;
  /** The backtick follows `=`, `(`, `,`, `return` and the like (or is a tagged template there), where an expression starts. */
  opensExpression: boolean;
}

interface SourceScan {
  stripped: string;
  templateAt: Int32Array;
  templates: TemplateSpan[];
  balanced: boolean;
}

/**
 * Strip block and line comments from source, preserving line numbers and
 * length by replacing comment bodies with whitespace, and record the template
 * literals: `templateAt[i]` is the 1-based template whose body holds character
 * `i` (outside `${...}` interpolations), or 0. Quoted strings end at a newline,
 * as in JavaScript, a quote right after a non-keyword word opens none, and
 * regex literals are skipped. `balanced` is false when the file ends inside a
 * template or an interpolation, a sign the scan lost track somewhere, so its
 * templates should not be trusted. Linear in the length of the source.
 */
function scanSource(source: string): SourceScan {
  const n = source.length;
  const out: string[] = [];
  const templateAt = new Int32Array(n + 1);
  const templates: TemplateSpan[] = [];
  const regexEnd = regexEnds(source);
  // Brace depth and template at each open `${`; the template resumes at the
  // `}` that brings the depth back to that value.
  const interpolations: Array<{ depth: number; template: number }> = [];
  let braceDepth = 0;
  let balanced = true;
  let i = 0;

  const emit = (text: string, template = -1) => {
    for (let k = 0; k < text.length; k++) {
      if (template >= 0) templateAt[out.length] = template + 1;
      out.push(text[k]);
    }
  };

  // Scan a template body from just after a backtick or `}` until `${` (code
  // resumes inside an interpolation) or the closing backtick.
  const scanTemplate = (template: number) => {
    while (i < n) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < n) {
        emit(source.slice(i, i + 2), template);
        i += 2;
      } else if (ch === '`') {
        templates[template].end = out.length;
        emit(ch, template);
        i++;
        return;
      } else if (ch === '$' && source[i + 1] === '{') {
        emit('${', template);
        i += 2;
        interpolations.push({ depth: braceDepth, template });
        return;
      } else {
        emit(ch, template);
        i++;
      }
    }
    balanced = false;
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    if (ch === '/' && next === '*') {
      let j = i + 2;
      while (j < n - 1 && !(source[j] === '*' && source[j + 1] === '/')) j++;
      const end = Math.min(n, j + 2);
      emit(source.slice(i, end).replace(/[^\n]/g, ' '));
      i = end;
      continue;
    }
    if (ch === '/' && next === '/') {
      let j = i;
      while (j < n && source[j] !== '\n') j++;
      emit(' '.repeat(j - i));
      i = j;
      continue;
    }
    if (ch === '/' && startsRegex(out, out.length, source[i - 1] ?? '', next)) {
      const end = regexEnd(i);
      if (end !== -1) {
        emit(source.slice(i, end));
        i = end;
        continue;
      }
    }
    if ((ch === '"' || ch === "'") && opensQuote(out, out.length)) {
      let j = i + 1;
      while (j < n && source[j] !== ch && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      const end = j < n && source[j] === ch ? j + 1 : Math.min(j, n);
      emit(source.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '`') {
      const template = templates.length;
      templates.push({ start: out.length, end: -1, opensExpression: opensTemplateExpression(out, out.length) });
      emit(ch, template);
      i++;
      scanTemplate(template);
      continue;
    }
    const top = interpolations[interpolations.length - 1];
    if (ch === '}' && top !== undefined && top.depth === braceDepth) {
      interpolations.pop();
      emit(ch, top.template);
      i++;
      scanTemplate(top.template);
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth--;
    emit(ch);
    i++;
  }
  if (interpolations.length > 0) balanced = false;
  return { stripped: out.join(''), templateAt, templates, balanced };
}

function detectFramework(source: string): Route['framework'] {
  if (/from\s+['"`]hono['"`]/.test(source) || /require\s*\(\s*['"`]hono['"`]/.test(source)) {
    return 'hono';
  }
  if (/from\s+['"`]express['"`]/.test(source) || /require\s*\(\s*['"`]express['"`]/.test(source)) {
    return 'express';
  }
  if (/from\s+['"`]itty-router['"`]/.test(source)) return 'itty';
  return 'unknown';
}

// ============================================================================
// Schema extraction (D1 / SQLite CREATE TABLE)
// ============================================================================

/**
 * Extract tables and columns from a schema.sql file.
 * Parses CREATE TABLE statements, including column definitions and constraints.
 *
 * Handles:
 *   - Basic column types (TEXT, INTEGER, REAL, BLOB)
 *   - NOT NULL, PRIMARY KEY, UNIQUE, DEFAULT
 *   - Multi-column PRIMARY KEY, FOREIGN KEY clauses (flagged but not parsed as columns)
 */
export function extractSchema(source: string, filePath: string, packageRoots?: ReadonlySet<string>): SchemaTable[] {
  const tables: SchemaTable[] = [];
  // Match CREATE TABLE (with IF NOT EXISTS) ... ( ... );
  // Use a simple bracket-matching approach since SQL parens can nest.
  const stmtRegex = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"']?(\w+)[`"']?\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = stmtRegex.exec(source)) !== null) {
    const tableName = match[1];
    const bodyStart = match.index + match[0].length;
    const body = extractBalancedParens(source, bodyStart);
    if (body === null) continue;
    const lineNumber = source.slice(0, match.index).split('\n').length;
    const columns = parseColumns(body);
    tables.push({
      name: tableName,
      columns,
      file: filePath,
      line: lineNumber,
      scope: classifyPathScope(filePath, packageRoots),
    });
  }
  return tables;
}

/**
 * Given a position just after an opening paren, return the content up to
 * the matching closing paren (inclusive of nesting).
 */
function extractBalancedParens(source: string, start: number): string | null {
  let depth = 1;
  let i = start;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0) return source.slice(start, i);
    i++;
  }
  return null;
}

/**
 * Parse column definitions from a CREATE TABLE body.
 * Splits on commas at the top level (not inside parens) and filters out
 * table-level constraints.
 */
function parseColumns(body: string): SchemaColumn[] {
  const defs = splitTopLevelCommas(body);
  const columns: SchemaColumn[] = [];

  for (const rawDef of defs) {
    const def = rawDef.trim();
    if (!def) continue;

    // Skip table-level constraints
    const upper = def.toUpperCase();
    if (
      upper.startsWith('PRIMARY KEY') ||
      upper.startsWith('FOREIGN KEY') ||
      upper.startsWith('UNIQUE') ||
      upper.startsWith('CHECK') ||
      upper.startsWith('CONSTRAINT')
    ) {
      continue;
    }

    // Column name and type
    const tokenMatch = def.match(/^[`"']?(\w+)[`"']?\s+(\w+(?:\s*\([^)]*\))?)/);
    if (!tokenMatch) continue;
    const name = tokenMatch[1];
    const type = tokenMatch[2].toUpperCase().replace(/\s+/g, '');

    const rest = def.slice(tokenMatch[0].length).toUpperCase();
    const nullable = !/\bNOT\s+NULL\b/.test(rest);
    const primaryKey = /\bPRIMARY\s+KEY\b/.test(rest);
    const unique = /\bUNIQUE\b/.test(rest);
    const defaultValue = parseDefaultValue(def.slice(tokenMatch[0].length));

    columns.push({
      name,
      type,
      nullable,
      primaryKey,
      unique,
      defaultValue,
    });
  }

  return columns;
}

function parseDefaultValue(input: string): string | undefined {
  const match = /\bDEFAULT\b/i.exec(input);
  if (!match) return undefined;
  let cursor = match.index + match[0].length;
  while (cursor < input.length && /\s/.test(input[cursor])) cursor++;
  if (cursor >= input.length) return undefined;

  const lead = input[cursor];
  if (lead === '(') {
    return readBalancedValue(input, cursor, '(', ')');
  }
  if (lead === '\'' || lead === '"') {
    return readQuotedValue(input, cursor, lead);
  }

  const token = input.slice(cursor).match(/^[^\s,]+/);
  return token ? token[0] : undefined;
}

function readBalancedValue(input: string, start: number, open: string, close: string): string {
  let depth = 1;
  let i = start + 1;
  let quote: '\'' | '"' | null = null;

  while (i < input.length) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        const escaped = i + 1 < input.length && input[i + 1] === quote;
        if (escaped) {
          i += 2;
          continue;
        }
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === '\'' || ch === '"') {
      quote = ch;
      i++;
      continue;
    }
    if (ch === open) depth++;
    if (ch === close) depth--;
    i++;
    if (depth === 0) {
      return input.slice(start, i);
    }
  }

  return input.slice(start).trim();
}

function readQuotedValue(input: string, start: number, quote: '\'' | '"'): string {
  let i = start + 1;
  while (i < input.length) {
    if (input[i] === quote) {
      const escaped = i + 1 < input.length && input[i + 1] === quote;
      if (escaped) {
        i += 2;
        continue;
      }
      return input.slice(start, i + 1);
    }
    i++;
  }
  return input.slice(start).trim();
}

function splitTopLevelCommas(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current);
  return out;
}

// ============================================================================
// Top-level extraction
// ============================================================================

/**
 * Scan a project directory and return its full API surface (routes + schemas).
 */
export function extractSurface(options: ExtractOptions = {}): Surface {
  const root = path.resolve(options.root ?? '.');
  const extensions = new Set(options.extensions ?? DEFAULT_SURFACE_EXTENSIONS);
  const ignoreDirs = new Set([
    ...DEFAULT_SURFACE_IGNORE_DIRS,
    ...(options.ignoreDirs ?? []),
  ]);
  const excludeGlobs = options.excludeGlobs ?? [];

  // Routes
  const packageRoots = new Set<string>();
  const sourceFiles = walkFiles(root, root, extensions, ignoreDirs, excludeGlobs, [], packageRoots);
  const routes: Route[] = [];
  for (const file of sourceFiles) {
    // Skip test/spec files — their route strings are fixtures, not real routes
    const base = path.basename(file);
    if (/\.(test|spec)\.[mc]?[tj]sx?$/i.test(base)) continue;

    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    // Skip files that obviously don't contain route registrations
    if (!/\.(get|post|put|delete|patch|options|head|all)\s*\(/i.test(content)) continue;
    const fileRoutes = extractRoutes(content, path.relative(root, file), packageRoots);
    routes.push(...fileRoutes);
  }

  // Schemas
  const schemaFiles =
    options.schemaPaths ??
    walkFiles(root, root, new Set(['.sql']), ignoreDirs, excludeGlobs).filter((f) =>
      path.basename(f).toLowerCase().includes('schema')
    );
  const schemas: SchemaTable[] = [];
  for (const schemaFile of schemaFiles) {
    let content: string;
    try {
      content = fs.readFileSync(schemaFile, 'utf8');
    } catch {
      continue;
    }
    const tables = extractSchema(content, path.relative(root, schemaFile), packageRoots);
    schemas.push(...tables);
  }

  // Summary
  const routesByMethod: Record<string, number> = {};
  const routesByFramework: Record<string, number> = {};
  const routesByScope: Record<string, number> = {};
  for (const r of routes) {
    const scope = r.scope ?? 'implemented';
    routesByMethod[r.method] = (routesByMethod[r.method] ?? 0) + 1;
    routesByFramework[r.framework] = (routesByFramework[r.framework] ?? 0) + 1;
    routesByScope[scope] = (routesByScope[scope] ?? 0) + 1;
  }

  return {
    root,
    routes,
    schemas,
    summary: {
      routeCount: routes.length,
      schemaTableCount: schemas.length,
      routesByMethod,
      routesByFramework,
      routesByScope,
    },
  };
}

/**
 * Describe how many items fall in each non-`implemented` scope, e.g.
 * `17 generated, 2 example`, in SURFACE_SCOPES order.
 */
export function describeScopeCounts(items: ReadonlyArray<{ scope?: SurfaceScope }>): string {
  const counts = new Map<SurfaceScope, number>();
  for (const item of items) {
    const scope = item.scope ?? 'implemented';
    if (scope !== 'implemented') counts.set(scope, (counts.get(scope) ?? 0) + 1);
  }
  return SURFACE_SCOPES.filter((s) => counts.has(s))
    .map((s) => `${counts.get(s)} ${s}`)
    .join(', ');
}

/**
 * Format a surface as a compact markdown summary suitable for AI context
 * injection or an auto-generated `.ai/surface.adf` module.
 */
export function formatSurfaceMarkdown(surface: Surface): string {
  const lines: string[] = [];
  lines.push('# API Surface');
  lines.push('');
  lines.push(`**Routes:** ${surface.summary.routeCount}`);
  const outOfScope = surface.routes.filter((r) => (r.scope ?? 'implemented') !== 'implemented');
  if (outOfScope.length > 0) {
    const implemented = surface.routes.length - outOfScope.length;
    lines.push(`**Implemented routes:** ${implemented} (likely not served: ${describeScopeCounts(outOfScope)})`);
  }
  lines.push(`**Tables:** ${surface.summary.schemaTableCount}`);
  lines.push('');

  if (surface.routes.length > 0) {
    lines.push('## Routes');
    lines.push('');
    // Group by framework for readability
    const byFramework = new Map<string, Route[]>();
    for (const r of surface.routes) {
      if (!byFramework.has(r.framework)) byFramework.set(r.framework, []);
      byFramework.get(r.framework)!.push(r);
    }
    for (const [framework, routes] of byFramework) {
      lines.push(`### ${framework}`);
      for (const r of routes) {
        const fullPath = r.prefix ? `${r.prefix}${r.path}` : r.path;
        const scope = r.scope && r.scope !== 'implemented' ? ` (${r.scope})` : '';
        lines.push(`- \`${r.method} ${fullPath}\` — ${r.file}:${r.line}${scope}`);
      }
      lines.push('');
    }
  }

  if (surface.schemas.length > 0) {
    lines.push('## Schema');
    lines.push('');
    for (const t of surface.schemas) {
      lines.push(t.scope && t.scope !== 'implemented' ? `### ${t.name} (${t.scope})` : `### ${t.name}`);
      for (const c of t.columns) {
        const flags: string[] = [];
        if (c.primaryKey) flags.push('pk');
        if (c.unique) flags.push('unique');
        if (!c.nullable) flags.push('not null');
        const flagsStr = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
        lines.push(`- \`${c.name}\` ${c.type}${flagsStr}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

// ============================================================================
// Zod schemas — Input / Output contract for analyze()
// ============================================================================

export const SurfaceInputSchema = z.object({
  root: z
    .string()
    .optional()
    .default('.')
    .describe('Directory to scan. Defaults to the current working directory.'),
  extensions: z
    .array(z.string())
    .optional()
    .default([...DEFAULT_SURFACE_EXTENSIONS])
    .describe('File extensions scanned for HTTP route registrations (each with a leading dot).'),
  ignoreDirs: z
    .array(z.string())
    .optional()
    .default([])
    .describe('Extra directory names to skip in addition to the built-in ignore list.'),
  schemaPaths: z
    .array(z.string())
    .optional()
    .describe('Explicit paths to SQL schema files. When omitted, schema files are auto-detected under the scan root.'),
  excludeGlobs: z
    .array(z.string())
    .optional()
    .default([])
    .describe('Path patterns relative to root to exclude from scanning. Supports * (within-segment) and ** (multi-segment) wildcards.'),
});

export type SurfaceInput = z.infer<typeof SurfaceInputSchema>;

export const SurfaceOutputSchema = z.object({
  root: z.string().describe('Resolved absolute root directory the scan was performed from.'),
  routes: z.array(RouteSchema).describe('All HTTP routes discovered in the scanned source files.'),
  schemas: z.array(SchemaTableSchema).describe('All D1/SQLite tables discovered in schema SQL files.'),
  summary: z
    .object({
      routeCount: z.number().int().nonnegative(),
      schemaTableCount: z.number().int().nonnegative(),
      routesByMethod: z
        .record(z.string(), z.number().int().nonnegative())
        .describe('Count of routes grouped by uppercased HTTP method.'),
      routesByFramework: z
        .record(z.string(), z.number().int().nonnegative())
        .describe('Count of routes grouped by detected framework (hono/express/itty/unknown).'),
      routesByScope: z
        .record(z.string(), z.number().int().nonnegative())
        .optional()
        .describe('Count of routes grouped by scope (implemented/generated/fixture/example/template). Only `implemented` routes are likely endpoints the project serves. Always set by analyze.'),
    })
    .describe('Aggregate counts across the scanned project.'),
});

export type SurfaceOutput = z.infer<typeof SurfaceOutputSchema>;

// ============================================================================
// High-level analyze — the Core-Out entry point for CLI and MCP adapters
// ============================================================================

/**
 * Extract a project's API surface from a validated input.
 *
 * This is the function both the CLI and the MCP tool adapter call. Low-level
 * consumers can still use extractSurface / extractRoutes / extractSchema
 * directly.
 */
export function analyze(input: SurfaceInput): SurfaceOutput {
  return extractSurface({
    root: input.root,
    extensions: input.extensions,
    ignoreDirs: input.ignoreDirs,
    schemaPaths: input.schemaPaths,
    excludeGlobs: input.excludeGlobs,
  });
}
