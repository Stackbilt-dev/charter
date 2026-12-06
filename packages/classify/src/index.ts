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
 * Every pattern is written so that no two adjacent quantified parts can match
 * the same character (words are `\w+`, separators exclude `\w`), so matching
 * stays linear in the subject length, bodies included (#446).
 */

/** A separator between words on one line: never a word character or a newline. */
const SEP = String.raw`[^\w\n]+`;

/** Up to six words between a verb and the contract surface it acts on, on the same line. */
const NEAR = String.raw`(?:${SEP}\w+){0,6}${SEP}`;

/**
 * `json` as the head noun of a phrase: "in evidence JSON", "evidence JSON:",
 * "JSON." It does not match `package.json`, `parseJson`, `--json`, `JSON.parse`,
 * or `JSON` used as a modifier ("JSON parser", "json variable", "json
 * dependency"); the modifier forms that are contract nouns ("JSON field",
 * "JSON output") have their own pattern.
 */
const JSON_HEAD = String.raw`(?<![.\w-])json(?![\w-]|\.\w|[ \t]+(?!(?:and|or|to|in|into|for|from|when|with|on|instead|now|so|by|as|is|are)\b)[a-z])`;

/** Verbs that turn a named contract surface into a contract break. */
const BREAKING_VERB = String.raw`\b(?:renam(?:e|es|ed|ing)|remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|delet(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|es|ed|ing)|restructur(?:e|es|ed|ing)|reshap(?:e|es|ed|ing))\b`;

/**
 * A `--flag` counts as a CLI contract only when the subject names it as a flag
 * or option ("--json flag", "option --config", "CLI flag") or renames one flag
 * to another ("--ci to --check"). A bare `--flag` is usually an argument in a
 * build or CI command line ("drop --frozen-lockfile"), not this project's CLI.
 */
const CLI_FLAG = [
  String.raw`--[a-z][\w-]*\x60?[ \t]+(?:flags?|options?|switch(?:es)?)\b`,
  String.raw`\b(?:flags?|options?)[ \t]+\x60?--[a-z]`,
  String.raw`\b(?:cli|command[- ]line)[ \t]+(?:flags?|options?|arguments?|args?)\b`,
  String.raw`--[a-z][\w-]*\x60?[ \t]+(?:to|with|into|by)[ \t]+\x60?--[a-z]`,
].join('|');

type ContractConcept = 'breaking' | 'json-output' | 'exit-code' | 'cli' | 'mcp' | 'exported' | 'response';

/**
 * Contract surfaces that are a break only with a verb from BREAKING_VERB on
 * the same line, at most six words away, in either order ("rename verdict to
 * status in adf evidence JSON", "evidence JSON: drop verdict").
 */
const VERB_CONTRACT_NOUNS: ReadonlyArray<{ label: string; concept: ContractConcept; noun: string }> = [
  { label: 'JSON', concept: 'json-output', noun: JSON_HEAD },
  { label: 'output field', concept: 'json-output', noun: String.raw`\boutput[ \t]+(?:fields?|keys?|propert(?:y|ies))\b` },
  { label: 'CLI flag', concept: 'cli', noun: CLI_FLAG },
  { label: 'CLI command', concept: 'cli', noun: String.raw`\bsub-?commands?\b|\bcli[ \t]+commands?\b` },
  { label: 'MCP tool', concept: 'mcp', noun: String.raw`\bmcp[ \t]+tools?\b` },
  {
    label: 'exported symbol',
    concept: 'exported',
    noun: String.raw`\bexported\b|\bpublic[ \t]+(?:functions?|types?|methods?|class(?:es)?|interfaces?|exports?|symbols?)\b`,
  },
  {
    label: 'API response',
    concept: 'response',
    noun: String.raw`\bresponses?[ \t]+(?:shapes?|schemas?|bod(?:y|ies)|payloads?|formats?|fields?|keys?|envelopes?)\b`,
  },
];

/** `verb … noun` or `noun … verb`, at most six words apart on one line. */
function nearVerb(noun: string): RegExp {
  return new RegExp(String.raw`${BREAKING_VERB}${NEAR}(?:${noun})|(?:${noun})${NEAR}${BREAKING_VERB}`, 'i');
}

const CONTRACT_PATTERNS: ReadonlyArray<{ label: string; concept: ContractConcept; pattern: RegExp }> = [
  {
    label: 'conventional-commit breaking marker (type!:)',
    concept: 'breaking',
    pattern: /^\s*[a-z]+(?:\([^)\n]*\))?!:/i,
  },
  {
    // The Conventional Commits footer token: uppercase, at the start of a line.
    // "no breaking changes" and "non-breaking change" in prose do not match.
    label: 'BREAKING CHANGE footer',
    concept: 'breaking',
    pattern: /^BREAKING[ -]CHANGE:/m,
  },
  {
    label: 'JSON field/key/property/schema/output',
    concept: 'json-output',
    pattern: /(?<![.\w-])json[ \t-](?:fields?|keys?|propert(?:y|ies)|schemas?|outputs?|shapes?|envelopes?|structures?|formats?|contracts?)\b/i,
  },
  {
    label: 'field/key/property in JSON or output',
    concept: 'json-output',
    pattern: /\b(?:fields?|keys?|propert(?:y|ies))[ \t]+(?:in|of|from|to)[ \t]+(?:[\w-]+[ \t]+){0,3}(?:json|outputs?|envelopes?)\b(?!\.\w)/i,
  },
  {
    label: '--format json / --json',
    concept: 'json-output',
    pattern: /--(?:format[= ]json|json)\b/i,
  },
  {
    label: 'output format',
    concept: 'json-output',
    pattern: /\b(?:output[- ]formats?|machine[- ]readable)\b/i,
  },
  {
    label: 'exit/status code',
    concept: 'exit-code',
    pattern: /\b(?:exit[- ]?(?:codes?|status(?:es)?)|(?:status|return)[- ]?codes?)\b/i,
  },
  {
    label: 'exit with a code',
    concept: 'exit-code',
    pattern: /\bexit(?:s|ed|ing)?[ \t]+(?:with[ \t]+)?(?:code[ \t]+)?(?:\d+|non[- ]?zero|zero)\b/i,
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
  })),
];

// ============================================================================
// Public API
// ============================================================================

/**
 * Heuristic classification based on subject content.
 * Returns a suggested classification with confidence and signal list.
 *
 * Precedence: any cross-cutting or contract pattern gives CROSS_CUTTING, so a
 * contract change is never SURFACE or LOCAL; otherwise any surface pattern
 * gives SURFACE; otherwise LOCAL. The subject may include the commit body, in
 * which case a `BREAKING CHANGE:` footer is seen too.
 */
export function heuristicClassify(subject: string): {
  suggestedClass: ChangeClass;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  signals: string[];
} {
  const signals: string[] = [];

  for (const pattern of SURFACE_PATTERNS) {
    if (pattern.test(subject)) {
      signals.push(`Surface pattern: ${pattern.source}`);
    }
  }

  for (const pattern of CROSS_CUTTING_PATTERNS) {
    if (pattern.test(subject)) {
      signals.push(`Cross-cutting pattern: ${pattern.source}`);
    }
  }

  const contractConcepts = new Set<ContractConcept>();
  for (const { label, concept, pattern } of CONTRACT_PATTERNS) {
    if (pattern.test(subject)) {
      signals.push(`Contract pattern: ${label}`);
      contractConcepts.add(concept);
    }
  }

  const surfaceSignals = signals.filter(s => s.startsWith('Surface'));
  // A contract change outranks every surface pattern, so it counts as cross-cutting.
  // Overlapping contract patterns for one concept (say "field in JSON output",
  // which matches two JSON patterns) count once, so HIGH means two independent signals.
  const crossCuttingCount =
    signals.filter(s => s.startsWith('Cross-cutting')).length + contractConcepts.size;

  if (crossCuttingCount > 0) {
    return {
      suggestedClass: 'CROSS_CUTTING',
      confidence: crossCuttingCount >= 2 ? 'HIGH' : 'MEDIUM',
      signals,
    };
  }

  if (surfaceSignals.length > 0) {
    return {
      suggestedClass: 'SURFACE',
      confidence: surfaceSignals.length >= 2 ? 'HIGH' : 'MEDIUM',
      signals,
    };
  }

  return {
    suggestedClass: 'LOCAL',
    confidence: 'LOW',
    signals: ['No strong patterns detected - defaulting to LOCAL'],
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
