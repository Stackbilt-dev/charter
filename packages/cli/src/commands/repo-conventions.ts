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
import { cleanRepoText } from './repo-text';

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
const CONTRIBUTING_FILES = ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md'];
const CONVENTIONAL_TYPES = ['feat', 'fix', 'docs', 'chore', 'refactor', 'test', 'ci', 'build', 'perf', 'style', 'revert'];
const CONVENTIONAL_SUBJECT = new RegExp(`^(${CONVENTIONAL_TYPES.join('|')})(\\([^)]+\\))?!?: \\S`);
const MENTIONS_CONVENTION = /conventional[- ]commits?|conventionalcommits\.org/i;
/** A sentence that mentions the convention to turn it down ("we do NOT use ...") or only to ask about it. */
const TURNS_IT_DOWN = /\b(not|never|no longer|don't|do not|doesn't|does not|won't|without|instead of|rather than|unlike|no need|optional|feel free)\b|n't\b|\?/i;
/** A commitlint config that extends the Conventional Commits preset. The file is read as text, never run. */
const CONVENTIONAL_PRESET = /@commitlint\/config-conventional|config-angular|conventional-changelog-conventionalcommits/;

/** How much of the log has to follow the convention before the log alone counts as evidence. */
export const COMMIT_LOG_SAMPLE = 100;
export const COMMIT_LOG_MIN_SAMPLE = 20;
export const COMMIT_LOG_MIN_SHARE = 0.9;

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
 * Where the repository says it uses Conventional Commits, read rather than
 * guessed: a commitlint config that extends the conventional preset, a line of
 * CONTRIBUTING that asks for it, or a log that already follows it. Undefined
 * when it says so nowhere, and when CONTRIBUTING mentions the convention only to
 * turn it down: then the log does not overrule it. The citation is built from
 * fixed words, numbers and the type names of the convention itself.
 */
export function conventionalCommitsSource(): string | undefined {
  // What CONTRIBUTING says comes first: a "we do not use it" settles the question.
  let asked: string | undefined;
  for (const file of CONTRIBUTING_FILES) {
    const text = readText(file);
    if (text === undefined) continue;
    const lines = withoutCodeFences(text);
    const mentions = lines.map((line, i) => ({ line, i })).filter(({ line }) => MENTIONS_CONVENTION.test(line));
    if (mentions.some(({ line }) => TURNS_IT_DOWN.test(line))) return undefined;
    if (mentions.length > 0 && asked === undefined) asked = `${file}:${mentions[0].i + 1}`;
  }

  const config = COMMITLINT_CONFIGS.find((file) => CONVENTIONAL_PRESET.test(readText(file) ?? ''));
  if (config) return `${config} extends the conventional preset`;
  try {
    const pkg = JSON.parse((readText('package.json') ?? '{}').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    if (pkg && typeof pkg === 'object' && CONVENTIONAL_PRESET.test(JSON.stringify(pkg.commitlint ?? ''))) {
      return 'package.json "commitlint" extends the conventional preset';
    }
  } catch { /* unreadable package.json: no evidence */ }

  if (asked) return asked;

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
    if (text !== undefined) return cleanRepoText(readmeFirstSentence(text), MAX_SUMMARY) || undefined;
  }
  return undefined;
}

// ============================================================================
// The repository's own policy on AI agents
// ============================================================================

const AI_WORD = '(?:AI|LLMs?|GenAI|generative AI|machine[- ]generated|AI[- ](?:assisted|generated))';
/** A file named for a policy: AI_POLICY.md, LLM-POLICY.txt. */
const AI_POLICY_NAME = /^(ai|llm|genai)[-_ ]?policy(\.(md|txt|rst))?$/i;
/** A file whose name could also be product documentation (docs/ai-usage.md): its text has to be about contributing. */
const AI_MAYBE_POLICY_NAME = /^(ai|llm|genai)[-_ ]?(usage|guidelines?|contributions?)(\.(md|txt|rst))?$/i;
const AI_POLICY_DIRS = ['.', '.github', 'docs'];
/** A section heading (not the document title) that pairs AI with a policy word: "## AI Usage Policy", "### Use of LLMs". */
const AI_HEADING = new RegExp(`^#{2,6}\\s.*(?:\\b${AI_WORD}\\b.*\\b(?:policy|usage|use|disclosure|contributions?|generated|assisted|tools?)\\b|\\b(?:use|usage|policy)\\b.*\\b${AI_WORD}\\b)`, 'i');
const ABOUT_CONTRIBUTING = /\b(contribut\w+|pull requests?|maintainers?|patch(es)?|commits?|code review|reviewers?)\b/i;

export interface AgentPolicyRef {
  /** Repo-relative file, forward slashes. */
  file: string;
  /** 1-based line where the policy starts. */
  line: number;
}

/**
 * Where the repository states its own policy on AI-assisted or autonomous
 * contributions: a file named for it (AI_POLICY.md), or a section about it in
 * CONTRIBUTING. Charter only points at it; it does not interpret it. A file
 * that documents a product's AI feature, a title such as "Contributing to the
 * AI SDK" and a comment inside a code block are not a policy.
 */
export function findAgentPolicy(): AgentPolicyRef | undefined {
  for (const dir of AI_POLICY_DIRS) {
    let names: string[];
    try {
      names = fs.readdirSync(path.resolve(dir)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const named = AI_POLICY_NAME.test(name);
      if (!named && !AI_MAYBE_POLICY_NAME.test(name)) continue;
      const file = dir === '.' ? name : `${dir}/${name}`;
      const text = readText(file);
      if (text === undefined) continue;
      // Under docs/, or with a looser name, the text has to speak of contributions.
      if ((!named || dir === 'docs') && !ABOUT_CONTRIBUTING.test(text)) continue;
      const first = text.split(/\r?\n/).findIndex((l) => l.trim() !== '');
      return { file, line: Math.max(first, 0) + 1 };
    }
  }
  for (const file of CONTRIBUTING_FILES) {
    const text = readText(file);
    if (text === undefined) continue;
    const index = withoutCodeFences(text).findIndex((line) => AI_HEADING.test(line));
    if (index !== -1) return { file, line: index + 1 };
  }
  return undefined;
}
