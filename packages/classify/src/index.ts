/**
 * Change Classification (Heuristic)
 *
 * Classifies changes as SURFACE/LOCAL/CROSS_CUTTING using pattern matching.
 * No LLM required — pure heuristics, runs in <5ms.
 *
 * Extracted from Charter Cloud (Operating Charter §6.1).
 */

import type {
  ChangeClass,
  GovernanceStatus,
  ChangeRecommendation,
  ChangeClassification,
} from '@stackbilt/types';

// ============================================================================
// Classification Patterns
// ============================================================================

const SURFACE_PATTERNS = [
  /\b(readme|doc|comment|typo|spelling|label|text|copy|i18n|localization)\b/i,
  /\b(rename|naming|variable name|constant name)\b/i,
  /\.(md|txt|json)$/i,
];

const CROSS_CUTTING_PATTERNS = [
  /\b(schema|migration|data model|database)\b/i,
  /\b(api|endpoint|contract|interface change)\b/i,
  /\b(workflow|orchestration|pipeline|dag)\b/i,
  /\b(integration|third[- ]?party|external)\b/i,
  /\b(infrastructure|deploy|cicd|github action)\b/i,
  /\b(auth|security|permission|rbac|oauth)\b/i,
  /\b(multi[- ]?service|cross[- ]?cutting|system[- ]?wide)\b/i,
];

/**
 * Machine-facing contract changes: JSON fields and output, exit codes, output
 * formats, CLI flags and commands, MCP tool output, API responses, exported
 * symbols, and explicit breaking-change markers. Under semver these are
 * contract changes, so a match makes the change CROSS_CUTTING whatever surface
 * pattern also matched ("rename X in evidence JSON" is not a cosmetic rename).
 *
 * Matching stays linear in the length of the text, bodies included (#446):
 * - adjacent quantified parts never match the same character (words are `\w+`,
 *   separators exclude `\w`);
 * - a pattern that starts with a repeatable run (`--flag`) is anchored with a
 *   lookbehind, so it is tried once per run, not from every position inside it.
 */

/** Line terminators; a separator never crosses one. */
const LINE_END = String.raw`\n\r  `;

/** A separator between two words on one line. */
const SEP = String.raw`[^\w${LINE_END}]+`;

/** Up to six words between a verb and the contract surface it acts on, on the same line. */
const NEAR = String.raw`(?:${SEP}\w+){0,6}${SEP}`;

/** Verbs that turn a named contract surface into a contract break. */
const BREAKING_VERB = String.raw`\b(?:renam(?:e|es|ed|ing)|remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|delet(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|es|ed|ing)|restructur(?:e|es|ed|ing)|reshap(?:e|es|ed|ing))\b`;

/** Words that can follow a head noun without the noun modifying them. */
const CONNECTIVE = String.raw`(?:and|or|of|to|in|into|for|from|when|with|on|instead|now|no|not|so|by|as|is|are|was|were)\b`;

/**
 * The end of a head noun. The next word, if any, is a connective or a change
 * verb ("evidence JSON drops verdict"), not a noun that this one modifies
 * ("JSON parser", "subcommand helper", "MCP tool calls").
 */
const HEAD_END = String.raw`(?![\w-]|\.\w|[ \t]+(?!${CONNECTIVE}|${BREAKING_VERB})[a-z])`;

/**
 * `json` as a head noun: "in evidence JSON", "evidence JSON: drop verdict",
 * "JSON." Not `package.json`, `parseJson`, `--json` or `JSON.parse`, and not a
 * modifier ("JSON parser", "json variable"); "JSON field" and "JSON output"
 * have their own pattern.
 */
const JSON_HEAD = String.raw`(?<![.\w-])json${HEAD_END}`;

/**
 * A `--flag` counts as a CLI contract only when the text names it as a flag or
 * option ("--json flag", "option --config", "CLI flag") or renames one flag to
 * another ("--ci to --check"). A bare `--flag` is usually an argument in a
 * build or CI command line ("drop --frozen-lockfile"), not this project's CLI.
 */
const CLI_FLAG = [
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:flags?|options?|switch(?:es)?)${HEAD_END}`,
  String.raw`\b(?:flags?|options?)[ \t]+\x60?--[a-z]`,
  String.raw`\b(?:cli|command[- ]line)[ \t]+(?:flags?|options?|arguments?|args?)${HEAD_END}`,
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:to|with|into|by)[ \t]+\x60?--[a-z]`,
].join('|');

/** An exit, status or return code named as a noun ("exit codes", "exitCode", "HTTP status code"). */
const EXIT_CODE_NOUN = String.raw`\b(?:exit[- ]?(?:codes?|status(?:es)?)|(?:status|return)[- ]?codes?)${HEAD_END}`;

type ContractConcept = 'breaking' | 'json-output' | 'exit-code' | 'cli' | 'mcp' | 'exported' | 'response';

/**
 * Contract surfaces that are a break only with a verb from BREAKING_VERB on
 * the same line, at most six words away, before or after the noun ("rename
 * verdict to status in adf evidence JSON", "evidence JSON drops verdict").
 */
const VERB_CONTRACT_NOUNS: ReadonlyArray<{ label: string; concept: ContractConcept; noun: string }> = [
  { label: 'JSON', concept: 'json-output', noun: JSON_HEAD },
  { label: 'output field', concept: 'json-output', noun: String.raw`\boutput[ \t]+(?:fields?|keys?|propert(?:y|ies))${HEAD_END}` },
  { label: 'exit code', concept: 'exit-code', noun: EXIT_CODE_NOUN },
  { label: 'CLI flag', concept: 'cli', noun: CLI_FLAG },
  { label: 'CLI command', concept: 'cli', noun: String.raw`\b(?:sub-?commands?|cli[ \t]+commands?)${HEAD_END}` },
  { label: 'MCP tool', concept: 'mcp', noun: String.raw`\bmcp[ \t]+tools?${HEAD_END}` },
  {
    label: 'exported symbol',
    concept: 'exported',
    noun: String.raw`(?<![\w-])(?:exported|public)[ \t]+(?:functions?|types?|methods?|class(?:es)?|interfaces?|exports?|symbols?|consts?|constants?|enums?|hooks?|components?)\b|(?<![\w-])exported[ \t]+\x60`,
  },
  {
    label: 'API response',
    concept: 'response',
    noun: String.raw`\bresponses?[ \t]+(?:shapes?|schemas?|bod(?:y|ies)|payloads?|formats?|fields?|keys?|envelopes?)${HEAD_END}`,
  },
];

/** `verb … noun` or `noun … verb`, at most six words apart on one line. */
function nearVerb(noun: string): RegExp {
  return new RegExp(String.raw`${BREAKING_VERB}${NEAR}(?:${noun})|(?:${noun})${NEAR}${BREAKING_VERB}`, 'i');
}

/**
 * The Conventional Commits footer token: uppercase, at the start of a line.
 * "no breaking changes" and "non-breaking change" in prose do not match.
 */
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

/** A contract pattern, with an optional cheap pre-check that must match before it runs. */
interface ContractPattern {
  label: string;
  concept: ContractConcept;
  pattern: RegExp;
  requires?: RegExp;
}

const CONTRACT_PATTERNS: ReadonlyArray<ContractPattern> = [
  {
    label: 'conventional-commit breaking marker (type!:)',
    concept: 'breaking',
    pattern: /^\s*[a-z]+(?:\([^)\n]*\))?!:/i,
  },
  { label: 'BREAKING CHANGE footer', concept: 'breaking', pattern: BREAKING_FOOTER },
  {
    label: 'JSON field/key/property/schema/output',
    concept: 'json-output',
    pattern: new RegExp(String.raw`(?<![.\w-])json[ \t-](?:fields?|keys?|propert(?:y|ies)|schemas?|outputs?|shapes?|envelopes?|structures?|formats?|contracts?)${HEAD_END}`, 'i'),
  },
  {
    label: 'field/key/property in JSON or output',
    concept: 'json-output',
    pattern: new RegExp(String.raw`\b(?:fields?|keys?|propert(?:y|ies))[ \t]+(?:in|of|from|to)[ \t]+(?:[\w-]+[ \t]+){0,3}(?:json|outputs?|envelopes?)${HEAD_END}`, 'i'),
  },
  {
    label: '--format json / --json',
    concept: 'json-output',
    pattern: /(?<![\w-])--(?:format[= ]json|json)\b/i,
  },
  {
    label: 'output format',
    concept: 'json-output',
    pattern: /\b(?:output[- ]formats?|machine[- ]readable)\b/i,
  },
  {
    // "exit 2 instead of 1", "exits non-zero", "exits with code 1": what this program does.
    label: 'exit with a code',
    concept: 'exit-code',
    pattern: /\bexit(?:s|ed|ing)?[ \t]+(?:with[ \t]+(?:(?:exit[ \t]+)?(?:code|status)[ \t]+)?)?(?:\d+|non[- ]?zero|zero)\b/i,
  },
  {
    label: 'return an exit code',
    concept: 'exit-code',
    pattern: /\breturn(?:s|ed|ing)?[ \t]+(?:an?[ \t]+)?(?:exit|status)[ \t]+code[ \t]+(?:of[ \t]+)?(?:\d+|non[- ]?zero|zero)\b/i,
  },
  {
    label: 'set the exit code',
    concept: 'exit-code',
    pattern: /\bexit[- ]?code[ \t]*(?:to[ \t]+|=[ \t]*)\d+\b/i,
  },
  {
    label: 'exit code N instead of M',
    concept: 'exit-code',
    pattern: /\b(?:exit[- ]?(?:code|status)|status[- ]?code)[ \t]+\d+[ \t]+instead[ \t]+of\b/i,
  },
  {
    label: 'MCP tool output',
    concept: 'mcp',
    pattern: /\bmcp(?:[ \t]+[\w-]+){0,3}?[ \t]+(?:outputs?|responses?|results?|schemas?|payloads?)\b/i,
  },
  ...VERB_CONTRACT_NOUNS.map(({ label, concept, noun }) => ({
    label: `rename/remove/change + ${label}`,
    concept,
    pattern: nearVerb(noun),
    // Text full of verbs but without the noun (or the reverse) skips the proximity scan.
    requires: new RegExp(noun, 'i'),
  })),
];

const BREAKING_VERB_RE = new RegExp(BREAKING_VERB, 'i');

/**
 * Conventional-commit types that cannot change behaviour (docs, tests, style,
 * CI, dependency bumps). Contract patterns do not raise them, unless the
 * commit carries the `!` marker (then the type is followed by `!`, not `:`)
 * or a BREAKING CHANGE footer.
 */
const NON_BEHAVIOUR_TYPE = /^\s*(?:(docs|test|tests|style|ci)(?:\([^)\n]*\))?|(chore|build)\(deps(?:-dev)?\)):/i;

/** Where a cross-cutting or contract signal matched, and which concept it stands for. */
interface SignalHit {
  concept: string;
  start: number;
  end: number;
}

/**
 * The number of independent signals. Two signals are dependent when they
 * stand for the same concept ("JSON field" and "field in JSON output") or
 * matched overlapping text ("remove the --json flag" matches `--json` and the
 * flag rule; "JSON schema" matches the schema and the JSON patterns).
 */
function countIndependent(hits: SignalHit[]): number {
  const parent = hits.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i];
    return i;
  };
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const a = hits[i];
      const b = hits[j];
      if (a.concept === b.concept || (a.start < b.end && b.start < a.end)) {
        parent[find(i)] = find(j);
      }
    }
  }
  return new Set(hits.map((_, i) => find(i))).size;
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Heuristic classification based on subject content.
 * Returns a suggested classification with confidence and signal list.
 *
 * Precedence: any cross-cutting or contract pattern gives CROSS_CUTTING, so a
 * contract change is never SURFACE or LOCAL; otherwise any surface pattern
 * gives SURFACE; otherwise LOCAL. Confidence is HIGH for two or more
 * independent signals. The text may include the commit body, in which case a
 * `BREAKING CHANGE:` footer is seen too.
 */
export function heuristicClassify(subject: string): {
  suggestedClass: ChangeClass;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  signals: string[];
} {
  const signals: string[] = [];
  const hits: SignalHit[] = [];

  for (const pattern of SURFACE_PATTERNS) {
    if (pattern.test(subject)) {
      signals.push(`Surface pattern: ${pattern.source}`);
    }
  }

  CROSS_CUTTING_PATTERNS.forEach((pattern, i) => {
    const match = pattern.exec(subject);
    if (match) {
      signals.push(`Cross-cutting pattern: ${pattern.source}`);
      hits.push({ concept: `cross-cutting-${i}`, start: match.index, end: match.index + match[0].length });
    }
  });

  const nonBehaviour = NON_BEHAVIOUR_TYPE.exec(subject);
  const skipContract = nonBehaviour !== null && !BREAKING_FOOTER.test(subject);
  const hasVerb = BREAKING_VERB_RE.test(subject);
  let skipped = false;
  for (const { label, concept, pattern, requires } of CONTRACT_PATTERNS) {
    if (requires && (!hasVerb || !requires.test(subject))) continue;
    const match = pattern.exec(subject);
    if (!match) continue;
    if (skipContract) {
      skipped = true;
      continue;
    }
    signals.push(`Contract pattern: ${label}`);
    hits.push({ concept, start: match.index, end: match.index + match[0].length });
  }
  const notes = skipped && nonBehaviour
    ? [`Contract patterns skipped: a ${(nonBehaviour[1] ?? `${nonBehaviour[2]}(deps)`).toLowerCase()} commit does not change behaviour`]
    : [];

  const surfaceSignals = signals.filter(s => s.startsWith('Surface'));
  // A contract change outranks every surface pattern, so it counts as cross-cutting.
  const independent = countIndependent(hits);

  if (independent > 0) {
    return {
      suggestedClass: 'CROSS_CUTTING',
      confidence: independent >= 2 ? 'HIGH' : 'MEDIUM',
      signals: [...signals, ...notes],
    };
  }

  if (surfaceSignals.length > 0) {
    return {
      suggestedClass: 'SURFACE',
      confidence: surfaceSignals.length >= 2 ? 'HIGH' : 'MEDIUM',
      signals: [...signals, ...notes],
    };
  }

  return {
    suggestedClass: 'LOCAL',
    confidence: 'LOW',
    signals: ['No strong patterns detected - defaulting to LOCAL', ...notes],
  };
}

/**
 * Determine recommendation based on classification and governance status.
 */
export function determineRecommendation(
  changeClass: ChangeClass,
  governanceStatus: GovernanceStatus,
  mitigationsRequired: boolean
): ChangeRecommendation {
  if (governanceStatus === 'VIOLATION') return 'REJECT';
  if (governanceStatus === 'NEEDS_REVIEW') return 'ESCALATE';
  if (changeClass === 'CROSS_CUTTING') {
    return mitigationsRequired ? 'APPROVE_WITH_MITIGATIONS' : 'ESCALATE';
  }
  if (mitigationsRequired) return 'APPROVE_WITH_MITIGATIONS';
  return 'APPROVE';
}

/**
 * Format a change classification for human-readable display.
 */
export function formatChangeClassification(classification: ChangeClassification): string {
  const sections: string[] = [];

  const classBadge = classification.changeClass === 'CROSS_CUTTING' ? '🔴'
    : classification.changeClass === 'LOCAL' ? '🟡'
    : '🟢';

  sections.push(`## ${classBadge} Change Classification: ${classification.changeClass}`);
  sections.push(`**Subject:** ${classification.subjectSummary}`);
  sections.push(`**Type:** ${classification.subjectType} | **Created:** ${classification.createdAt.split('T')[0]}`);

  if (classification.affectedSystems.length > 0) {
    sections.push(`\n### Affected Systems (${classification.affectedCount})`);
    for (const system of classification.affectedSystems) {
      sections.push(`- ${system}`);
    }
  }

  const statusIcon = classification.governanceStatus === 'CLEAR' ? '✅'
    : classification.governanceStatus === 'VIOLATION' ? '❌'
    : '⚠️';
  sections.push(`\n### Governance Status: ${statusIcon} ${classification.governanceStatus}`);

  if (classification.policyViolations.length > 0) {
    sections.push('**Policy Violations:**');
    for (const violation of classification.policyViolations) {
      sections.push(`- ${violation}`);
    }
  }

  const recIcon = classification.recommendation === 'APPROVE' ? '✅'
    : classification.recommendation === 'APPROVE_WITH_MITIGATIONS' ? '⚠️'
    : classification.recommendation === 'REJECT' ? '❌'
    : '🔄';
  sections.push(`\n### Recommendation: ${recIcon} ${classification.recommendation}`);

  if (classification.rationale) {
    sections.push(`**Rationale:** ${classification.rationale}`);
  }

  if (classification.mitigations.length > 0) {
    sections.push('\n**Required Mitigations:**');
    for (const mitigation of classification.mitigations) {
      sections.push(`- ${mitigation}`);
    }
  }

  return sections.join('\n');
}
