/**
 * Conventions read from the repository itself: cited, or absent.
 *
 * Whatever bootstrap and populate write about a repository has to come from that
 * repository. Each finder here returns what it found together with where it
 * found it, or nothing. None of them guesses, and none of them runs repo code.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { runGit } from '../git-helpers';
import { cleanRepoText, isPlainRepoPath } from './repo-text';

// ============================================================================
// Sourced rules
// ============================================================================

const SOURCE_SUFFIX = /\s*\(source: [^()]*(?:\([^()]*\)[^()]*)*\)$/;

/** `rule (source: where)`: a constraint that says where it comes from. */
export function withSource(rule: string, source: string): string {
  return `${rule} (source: ${source})`;
}

/** The rule without its `(source: ...)` suffix, so a rule is the same rule when its evidence changes. */
export function stripSource(value: string): string {
  return value.replace(SOURCE_SUFFIX, '');
}

/** The `where` of a `(source: where)` suffix, if the value has one. */
export function sourceOf(value: string): string | undefined {
  const match = SOURCE_SUFFIX.exec(value);
  return match ? match[0].trim().slice('(source: '.length, -1) : undefined;
}

function readText(rel: string): string | undefined {
  try {
    const full = path.resolve(rel);
    return fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf-8') : undefined;
  } catch {
    return undefined;
  }
}

// ============================================================================
// Conventional Commits
// ============================================================================

const COMMITLINT_CONFIGS = [
  'commitlint.config.js', 'commitlint.config.cjs', 'commitlint.config.mjs', 'commitlint.config.ts',
  'commitlint.config.cts', 'commitlint.config.mts', '.commitlintrc', '.commitlintrc.json',
  '.commitlintrc.yaml', '.commitlintrc.yml', '.commitlintrc.js', '.commitlintrc.cjs', '.commitlintrc.mjs', '.commitlintrc.ts',
];
const CONVENTIONAL_TYPES = ['feat', 'fix', 'docs', 'chore', 'refactor', 'test', 'ci', 'build', 'perf', 'style', 'revert'];
const CONVENTIONAL_SUBJECT = new RegExp(`^(${CONVENTIONAL_TYPES.join('|')})(\\([^)]+\\))?!?: \\S`);
/** A commitlint config that extends the Conventional Commits preset. The file is read as text, never run. */
const CONVENTIONAL_PRESET = /@commitlint\/config-conventional|config-angular|conventional-changelog-conventionalcommits/;

/** How much of the log has to follow the convention before the log alone counts as evidence. */
export const COMMIT_LOG_SAMPLE = 100;
export const COMMIT_LOG_MIN_SAMPLE = 20;
export const COMMIT_LOG_MIN_SHARE = 0.9;

/** Config text without its comments (block, `//` and `#` lines): a preset that is commented out is not in force. */
function withoutComments(text: string): string {
  // A scan, since a regex is quadratic on many unclosed `/*`. An unclosed one is no comment: `'packages/*'` is a glob.
  let code = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('/*', at);
    const close = open === -1 ? -1 : text.indexOf('*/', open + 2);
    if (close === -1) break;
    code += text.slice(at, open);
    at = close + 2;
  }
  return (code + text.slice(at))
    .split(/\r?\n/)
    // `[^]`, not `.`: a dot stops at U+2028, and the search then starts again at every `//`.
    .map((line) => line.replace(/^\s*#[^]*$/, '').replace(/(^|[^:"'])\/\/[^]*$/, '$1'))
    .join('\n');
}

/** The text with fenced code blocks blanked, line numbers unchanged. */
function withoutCodeFences(text: string): string[] {
  let fence: string | undefined;
  return text.split(/\r?\n/).map((line) => {
    const open = /^\s*(```+|~~~+)/.exec(line);
    if (fence !== undefined) {
      if (open && open[1].startsWith(fence)) fence = undefined;
      return '';
    }
    if (open) { fence = open[1]; return ''; }
    return line;
  });
}

/**
 * What in the repository enforces or shows Conventional Commits: a commitlint
 * config that extends the conventional preset, or a log that already follows
 * the convention. Undefined otherwise. Prose is not a source: a sentence in
 * CONTRIBUTING can ask for the convention, turn it down or only mention it, and
 * Charter does not decide which (see `conventionalCommitsMention`). The citation
 * is built from fixed words, numbers and the type names of the convention itself.
 */
export function conventionalCommitsSource(): string | undefined {
  const config = COMMITLINT_CONFIGS.find((file) => CONVENTIONAL_PRESET.test(withoutComments(readText(file) ?? '')));
  if (config) return `${config} extends the conventional preset`;
  try {
    const pkg = JSON.parse((readText('package.json') ?? '{}').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    if (pkg && typeof pkg === 'object' && CONVENTIONAL_PRESET.test(JSON.stringify(pkg.commitlint ?? ''))) {
      return 'package.json "commitlint" extends the conventional preset';
    }
  } catch { /* unreadable package.json: no evidence */ }

  let subjects: string[];
  try {
    subjects = runGit(['log', '--no-merges', `-${COMMIT_LOG_SAMPLE}`, '--format=%s']).split(/\r?\n/).filter((s) => s.trim() !== '');
  } catch {
    return undefined; // not a git repository, no commits, or no git
  }
  if (subjects.length < COMMIT_LOG_MIN_SAMPLE) return undefined;
  const used = new Map<string, number>();
  for (const subject of subjects) {
    const type = CONVENTIONAL_SUBJECT.exec(subject)?.[1];
    if (type) used.set(type, (used.get(type) ?? 0) + 1);
  }
  const following = [...used.values()].reduce((a, b) => a + b, 0);
  if (following / subjects.length < COMMIT_LOG_MIN_SHARE) return undefined;
  // The types are the ones this log uses, most used first: no list the repository does not show.
  const types = [...used.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([type]) => type);
  return `git log, ${following} of the last ${subjects.length} commit subjects; types used: ${types.join(', ')}`;
}

/** `file:line` of the first line of a contributing guide that names Conventional Commits. Reported, never interpreted. */
export function conventionalCommitsMention(): string | undefined {
  for (const file of guideFiles().filter((f) => /contribut/i.test(f))) {
    const index = withoutCodeFences(readText(file) ?? '').findIndex((line) => /conventional[- ]commits?|conventionalcommits\.org/i.test(line));
    if (index !== -1) return `${file}:${index + 1}`;
  }
  return undefined;
}

// ============================================================================
// README summary
// ============================================================================

const BLOCK_TAG = 'div|p|table|details|center|picture|sup|sub|a|span|h[1-6]|ul|ol|blockquote|section|header|footer|nav';
const OPEN_BLOCK = new RegExp(`<(?:${BLOCK_TAG})\\b[^>]*>`, 'gi');
const CLOSE_BLOCK = new RegExp(`</(?:${BLOCK_TAG})\\s*>`, 'gi');
const MAX_SUMMARY = 160;
/** How much of a README, and of each line, is searched for its first sentence: some patterns below are quadratic on hostile text. */
const README_HEAD = 64 * 1024;
const README_LINE = 4 * 1024;

/**
 * The text without its HTML comments. One that is never closed runs to the end, as in a
 * browser: a `<!--` that reached a compiled CLAUDE.md would hide the rules after it.
 * `cleanRepoText` takes out one that the text on both sides of a comment puts together.
 */
function withoutHtmlComments(text: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<!--', at);
    out += text.slice(at, open === -1 ? undefined : open);
    const close = open === -1 ? -1 : text.indexOf('-->', open + 4);
    if (close === -1) return out;
    at = close + 3;
  }
}

/**
 * The first real sentence of prose in a README: not markup, not a badge row, not
 * text inside an HTML banner. Undefined when the README has none.
 */
export function readmeFirstSentence(markdown: string): string | undefined {
  const lines = withoutHtmlComments(markdown.slice(0, README_HEAD)).split(/\r?\n/).map((line) => line.slice(0, README_LINE));
  const paragraph: string[] = [];
  let htmlDepth = 0;
  let fence: string | undefined;
  let afterBlank = true;
  let inAdmonition = false;

  for (const line of lines) {
    // A quoted tagline (`> Tiny HTTP client`) is prose; an admonition (`> [!NOTE]`) is not.
    if (/^>\s*\[!/.test(line)) inAdmonition = true;
    else if (!line.startsWith('>')) inAdmonition = false;
    const raw = inAdmonition ? line : line.replace(/^>\s?/, '');
    const startsParagraph = afterBlank;
    afterBlank = raw.trim() === '';
    const fenceMatch = /^\s*(```+|~~~+)/.exec(raw);
    if (fence !== undefined) {
      if (fenceMatch && fenceMatch[1].startsWith(fence)) fence = undefined;
      continue;
    }
    if (fenceMatch) {
      if (paragraph.length > 0) break;
      fence = fenceMatch[1];
      continue;
    }

    // Text inside an HTML block (a centered logo, a sponsor banner) is not the
    // summary, except a markdown paragraph of its own: unindented, after a blank line.
    const wasInside = htmlDepth > 0;
    htmlDepth = Math.max(0, htmlDepth + (raw.match(OPEN_BLOCK)?.length ?? 0) - (raw.match(CLOSE_BLOCK)?.length ?? 0));
    const isMarkupLine = /^\s*</.test(raw);
    const ownParagraph = !isMarkupLine && /^\S/.test(raw) && (startsParagraph || paragraph.length > 0);
    if (isMarkupLine || ((wasInside || htmlDepth > 0) && !ownParagraph)) {
      if (paragraph.length > 0) break;
      continue;
    }
    // A setext underline makes the lines above it a heading, not a summary.
    if (paragraph.length > 0 && /^\s*(=+|-+)\s*$/.test(raw)) {
      paragraph.length = 0;
      continue;
    }

    const text = raw
      .replace(/<[^>]+>/g, ' ')                       // inline tags
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')          // images
      .replace(/\[\s*\]\([^)]*\)/g, ' ')              // links left empty by a removed badge
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')        // links → their text
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')       // reference links → their text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(\*\*|__)(.+)\1$/, '$2');           // a line that is bold as a whole

    if (text === '') {
      if (paragraph.length > 0) break;
      continue;
    }
    // Headings, setext underlines, quotes and admonitions, tables, rules, list items, link definitions.
    if (/^(#|>|\||[-=*_]{3,}\s*$|[-*+] |\d+[.)] |\[[^\]]+\]:)/.test(text)) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(text);
  }

  const prose = paragraph.join(' ').trim();
  // A sentence has words in it: a row of badge labels or a lone URL is not one.
  if ((prose.match(/[A-Za-z]{2,}/g) ?? []).length < 4) return undefined;
  const sentenceEnd = /[.!?](?=\s+[A-Z"'`(\[]|\s*$)/.exec(prose);
  const sentence = sentenceEnd ? prose.slice(0, sentenceEnd.index + 1) : prose;
  return sentence.length > MAX_SUMMARY ? `${sentence.slice(0, MAX_SUMMARY - 3).trimEnd()}...` : sentence;
}

/** The first real sentence of the repository's README, if it has one. */
export function readReadmeSummary(): string | undefined {
  for (const name of ['README.md', 'readme.md', 'Readme.md']) {
    const text = readText(name);
    if (text !== undefined) return cleanRepoText(readmeFirstSentence(text), MAX_SUMMARY) || undefined;
  }
  return undefined;
}

// ============================================================================
// Where the repository speaks about AI
// ============================================================================

const GUIDE_DIRS = ['.', '.github', 'docs'];
const GUIDE_NAME = /^(contributing|contribute|code_of_conduct)(\.(md|txt|rst))?$/i;

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(path.resolve(dir)).sort();
  } catch {
    return [];
  }
}

/** The contributing guides and codes of conduct in the root, .github and docs. */
function guideFiles(): string[] {
  return GUIDE_DIRS.flatMap((dir) => listDir(dir).filter((name) => GUIDE_NAME.test(name)).map((name) => (dir === '.' ? name : `${dir}/${name}`)));
}

/** A file name's words, lower case: `AIToolPolicy.md` and `AI_USAGE_POLICY.md` both hold "ai" and "policy". */
function nameWords(name: string): string[] {
  return name
    .replace(/\.[A-Za-z]+$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isAiPolicyName(name: string): boolean {
  const words = nameWords(name);
  return words.includes('policy') && words.some((w) => w === 'ai' || w === 'llm' || w === 'llms' || w === 'agent' || w === 'agents');
}

/** A heading that names AI, LLMs, generative AI or machine-generated code. Not read any further than that. */
const AI_HEADING = /^#{1,6}\s.*(?:\b(?:AI|LLMs?|GenAI)\b|\bgenerative ai\b|\bmachine[- ]generated\b)/;
const AI_HEADING_ANY_CASE = /^#{1,6}\s.*\b(?:generative ai|machine[- ]generated)\b/i;

export interface AgentPolicyRef {
  /**
   * Repo-relative file, forward slashes. Left out when its name is not an ordinary
   * path (`isPlainRepoPath`): a file name is the repository's text, and one that
   * reads as a sentence is not repeated to an agent.
   */
  file?: string;
  /** The folder it is in, from Charter's own list: `.`, `.github` or `docs`. */
  dir: string;
  /** 1-based line: 1 for a file found by its name, the heading's line otherwise. */
  line: number;
  /** `file`: named for an AI policy. `heading`: a heading in a contributing guide or code of conduct that names AI. */
  kind: 'file' | 'heading';
}

/**
 * Where the repository speaks about AI: a file named for an AI policy
 * (AI_POLICY.md, AIToolPolicy.md, .github/AGENT_POLICY.md), or a heading that
 * names AI in a contributing guide or code of conduct. Charter says where and
 * does not read what it says, so a heading about an AI feature of the product
 * costs one line of context and nothing false is stated.
 */
export function findAgentPolicy(): AgentPolicyRef | undefined {
  for (const dir of GUIDE_DIRS) {
    const inDir = (name: string) => (dir === '.' ? name : `${dir}/${name}`);
    const names = listDir(dir).filter((name) => isAiPolicyName(name) && readText(inDir(name)) !== undefined);
    // A name that can be cited comes first; any other is pointed at by its folder only.
    const plain = names.find((name) => isPlainRepoPath(inDir(name)));
    if (plain) return { file: inDir(plain), dir, line: 1, kind: 'file' };
    if (names.length > 0) return { dir, line: 1, kind: 'file' };
  }
  for (const file of guideFiles()) {
    const index = withoutCodeFences(readText(file) ?? '').findIndex((line) => AI_HEADING.test(line) || AI_HEADING_ANY_CASE.test(line));
    if (index !== -1) return { file, dir: path.posix.dirname(file), line: index + 1, kind: 'heading' };
  }
  return undefined;
}

/**
 * One true sentence for either kind, used in core.adf and in bootstrap's warning.
 * The file is named only when its path is an ordinary one; otherwise the sentence
 * says which folder it is in, in Charter's own words.
 */
export function describeAgentPolicy(ref: AgentPolicyRef): string {
  const file = isPlainRepoPath(ref.file) ? ref.file : undefined;
  const folder = GUIDE_DIRS.includes(ref.dir) && ref.dir !== '.' ? `${ref.dir}/` : 'the repository root';
  if (ref.kind === 'file') return `${file ?? `a file in ${folder}`} is named as an AI policy; read it before contributing`;
  return `${file ? `${file}:${Number(ref.line) || 1}` : `a guide in ${folder}`} has a heading that mentions AI; read it before contributing`;
}
