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
 * formats, CLI flags, MCP tool output, API responses, exported symbols, and
 * explicit breaking-change markers. Under semver these are contract changes,
 * so a match makes the change CROSS_CUTTING whatever surface pattern also
 * matched ("rename X in evidence JSON" is not a cosmetic rename).
 *
 * `json` counts only as a word of its own: `package.json` and `parseJson` do
 * not match, and neither does `JSON` naming an implementation detail such as
 * `JSON parser` or `JSON.parse`.
 */
const JSON_WORD = String.raw`(?<![.\w])json\b(?!\.)(?![\s-]+(?:pars\w*|helpers?|utils?|utilit\w*|lib\w*|serializ\w*|readers?|loaders?|files?|imports?|modules?)\b)`;

/** Verbs that turn a named contract surface into a contract break. */
const BREAKING_VERB = String.raw`\b(?:renam(?:e|es|ed|ing)|remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|delet(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|es|ed|ing)|restructur(?:e|es|ed|ing)|reshap(?:e|es|ed|ing))\b`;

/**
 * Contract surfaces that are a break only together with a verb from
 * BREAKING_VERB, in either order ("rename X in evidence JSON", "evidence JSON:
 * drop X"). Each one reports its own signal.
 */
const VERB_CONTRACT_NOUNS: ReadonlyArray<{ label: string; noun: string }> = [
  { label: 'JSON', noun: JSON_WORD },
  {
    label: 'CLI flag',
    noun: String.raw`(?:^|[\s\x60'"(])--[a-z][\w-]*|\b(?:cli|command[- ]line)\s+(?:flags?|options?|arguments?|args?)\b`,
  },
  { label: 'CLI command', noun: String.raw`\bsub-?commands?\b|\bcli\s+commands?\b` },
  { label: 'MCP tool', noun: String.raw`\bmcp\s+tools?\b` },
  {
    label: 'exported symbol',
    noun: String.raw`\bexported\b|\bpublic\s+(?:functions?|types?|methods?|class(?:es)?|interfaces?|exports?|symbols?)\b`,
  },
  { label: 'output field', noun: String.raw`\boutput\s+(?:fields?|keys?|propert(?:y|ies))\b` },
];

const CONTRACT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: 'conventional-commit breaking marker (type!:)',
    pattern: /^\s*[a-z]+(?:\([^)]*\))?!:/i,
  },
  {
    label: 'BREAKING CHANGE',
    pattern: /\bbreaking[ -]changes?\b/i,
  },
  {
    label: 'JSON field/key/property/schema/output',
    pattern: new RegExp(String.raw`(?<![.\w])json[ -](?:fields?|keys?|propert(?:y|ies)|schemas?|outputs?|shapes?|payloads?|responses?|envelopes?|structures?|formats?|contracts?)\b`, 'i'),
  },
  {
    label: 'field/key/property in JSON, output or response',
    pattern: /\b(?:fields?|keys?|propert(?:y|ies))\s+(?:in|of|from|to)\s+(?:the\s+)?(?:[\w-]+\s+){0,3}(?:json|outputs?|responses?|payloads?|envelopes?)\b/i,
  },
  {
    label: '--format json / --json',
    pattern: /--(?:format[= ]json|json)\b/i,
  },
  {
    label: 'output format',
    pattern: /\b(?:output[- ]formats?|machine[- ]readable)\b/i,
  },
  {
    label: 'exit/status code',
    pattern: /\b(?:exit[- ]?(?:codes?|status(?:es)?)|(?:status|return)[- ]?codes?)\b/i,
  },
  {
    label: 'exit with a code',
    pattern: /\bexit(?:s|ed|ing)?\s+(?:with\s+)?(?:code\s+)?(?:\d+|non[- ]?zero|zero)\b/i,
  },
  {
    label: 'API response shape',
    pattern: /\bresponses?\s+(?:shapes?|schemas?|bod(?:y|ies)|payloads?|formats?|fields?|keys?|envelopes?)\b/i,
  },
  {
    label: 'MCP tool output',
    pattern: /\bmcp\b(?:[\s-]+[\w-]+){0,3}?[\s-]+(?:outputs?|responses?|results?|schemas?|payloads?)\b/i,
  },
  ...VERB_CONTRACT_NOUNS.map(({ label, noun }) => ({
    label: `rename/remove/change + ${label}`,
    pattern: new RegExp(String.raw`^(?=[\s\S]*${BREAKING_VERB})(?=[\s\S]*(?:${noun}))`, 'i'),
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

  for (const { label, pattern } of CONTRACT_PATTERNS) {
    if (pattern.test(subject)) {
      signals.push(`Contract pattern: ${label}`);
    }
  }

  const surfaceSignals = signals.filter(s => s.startsWith('Surface'));
  // A contract change outranks every surface pattern, so it counts as cross-cutting.
  const crossCuttingSignals = signals.filter(
    s => s.startsWith('Cross-cutting') || s.startsWith('Contract')
  );

  if (crossCuttingSignals.length > 0) {
    return {
      suggestedClass: 'CROSS_CUTTING',
      confidence: crossCuttingSignals.length >= 2 ? 'HIGH' : 'MEDIUM',
      signals,
    };
  }

  if (surfaceSignals.length > 0 && crossCuttingSignals.length === 0) {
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
