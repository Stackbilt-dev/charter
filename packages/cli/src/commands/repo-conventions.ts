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

/** `file:line` of the first line of `rel` that matches, 1-based. */
function firstLineMatching(rel: string, pattern: RegExp): string | undefined {
  const text = readText(rel);
  if (text === undefined) return undefined;
  const index = text.split(/\r?\n/).findIndex((line) => pattern.test(line));
  return index === -1 ? undefined : `${rel}:${index + 1}`;
}

// ============================================================================
// Conventional Commits
// ============================================================================

const COMMITLINT_CONFIGS = [
  'commitlint.config.js', 'commitlint.config.cjs', 'commitlint.config.mjs', 'commitlint.config.ts',
  'commitlint.config.cts', 'commitlint.config.mts', '.commitlintrc', '.commitlintrc.json',
  '.commitlintrc.yaml', '.commitlintrc.yml', '.commitlintrc.js', '.commitlintrc.cjs', '.commitlintrc.mjs', '.commitlintrc.ts',
];
const CONTRIBUTING_FILES = ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md'];
const CONVENTIONAL_SUBJECT = /^(feat|fix|docs|chore|refactor|test|ci|build|perf|style|revert)(\([^)]+\))?!?: \S/;

/** How much of the log has to follow the convention before the log alone counts as evidence. */
export const COMMIT_LOG_SAMPLE = 100;
export const COMMIT_LOG_MIN_SAMPLE = 20;
export const COMMIT_LOG_MIN_SHARE = 0.9;

/**
 * Where the repository says it uses Conventional Commits: a commitlint config,
 * CONTRIBUTING, or a log that already follows it. Undefined when it says so nowhere.
 */
export function conventionalCommitsSource(): string | undefined {
  const config = COMMITLINT_CONFIGS.find((file) => readText(file) !== undefined);
  if (config) return config;
  try {
    const pkg = JSON.parse(readText('package.json') ?? '{}') as Record<string, unknown>;
    if (pkg && typeof pkg === 'object' && pkg.commitlint !== undefined) return 'package.json "commitlint"';
  } catch { /* unreadable package.json: no evidence */ }

  for (const file of CONTRIBUTING_FILES) {
    const where = firstLineMatching(file, /conventional[- ]commits?|conventionalcommits\.org/i);
    if (where) return where;
  }

  let subjects: string[];
  try {
    subjects = runGit(['log', '--no-merges', `-${COMMIT_LOG_SAMPLE}`, '--format=%s']).split(/\r?\n/).filter((s) => s.trim() !== '');
  } catch {
    return undefined; // not a git repository, no commits, or no git
  }
  if (subjects.length < COMMIT_LOG_MIN_SAMPLE) return undefined;
  const following = subjects.filter((s) => CONVENTIONAL_SUBJECT.test(s)).length;
  if (following / subjects.length < COMMIT_LOG_MIN_SHARE) return undefined;
  return `git log, ${following} of the last ${subjects.length} commit subjects`;
}

// ============================================================================
// README summary
// ============================================================================

const BLOCK_TAG = 'div|p|table|details|center|picture|sup|sub|a|span|h[1-6]|ul|ol|blockquote|section|header|footer|nav';
const OPEN_BLOCK = new RegExp(`<(?:${BLOCK_TAG})\\b[^>]*>`, 'gi');
const CLOSE_BLOCK = new RegExp(`</(?:${BLOCK_TAG})\\s*>`, 'gi');
const MAX_SUMMARY = 160;

/**
 * The first real sentence of prose in a README: not markup, not a badge row, not
 * text inside an HTML banner. Undefined when the README has none.
 */
export function readmeFirstSentence(markdown: string): string | undefined {
  const lines = markdown.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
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
    if (text !== undefined) return readmeFirstSentence(text);
  }
  return undefined;
}

// ============================================================================
// The repository's own policy on AI agents
// ============================================================================

const AI_POLICY_NAME = /^(ai|llm|genai)[-_ ]?(policy|usage|guidelines?|contributions?)(\.(md|txt|rst))?$/i;
const AI_POLICY_DIRS = ['.', '.github', 'docs'];
const AI_HEADING = /^#{1,6}\s.*\b(AI|LLMs?|generative|machine[- ]generated)\b/;

export interface AgentPolicyRef {
  /** Repo-relative file, forward slashes. */
  file: string;
  /** 1-based line where the policy starts. */
  line: number;
}

/**
 * Where the repository states its own policy on AI-assisted or autonomous
 * contributions: a file named for it (AI_POLICY.md), or a heading about it in
 * CONTRIBUTING. Charter only points at it; it does not interpret it.
 */
export function findAgentPolicy(): AgentPolicyRef | undefined {
  for (const dir of AI_POLICY_DIRS) {
    let names: string[];
    try {
      names = fs.readdirSync(path.resolve(dir)).sort();
    } catch {
      continue;
    }
    const name = names.find((n) => AI_POLICY_NAME.test(n) && readText(path.join(dir, n)) !== undefined);
    if (!name) continue;
    const file = dir === '.' ? name : `${dir}/${name}`;
    const first = (readText(file) ?? '').split(/\r?\n/).findIndex((l) => l.trim() !== '');
    return { file, line: Math.max(first, 0) + 1 };
  }
  for (const file of CONTRIBUTING_FILES) {
    const where = firstLineMatching(file, AI_HEADING);
    if (where) return { file, line: Number(where.slice(where.lastIndexOf(':') + 1)) };
  }
  return undefined;
}
