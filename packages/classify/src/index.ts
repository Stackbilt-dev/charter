/**
 * Change Classification (Heuristic)
 *
 * Classifies changes as SURFACE/LOCAL/CROSS_CUTTING using pattern matching.
 * No LLM required — pure heuristics, linear in the length of the text.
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

/**
 * Verbs that turn a named contract surface into a contract break. "changes" is
 * left out, because in commit text it is usually the noun; it counts only
 * right after the contract noun ("MCP tool changes", see `nearVerb`).
 */
const BREAKING_VERB = String.raw`\b(?:renam(?:e|es|ed|ing)|remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|delet(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|ed|ing)|restructur(?:e|es|ed|ing)|reshap(?:e|es|ed|ing))\b`;

/** Words that can follow a head noun without the noun modifying them. */
const CONNECTIVE = String.raw`(?:and|or|of|to|in|into|for|from|when|with|on|instead|now|no|not|so|by|as|is|are|was|were)\b`;

/**
 * The end of a head noun. The next word, if any, is a connective or a change
 * verb ("evidence JSON drops verdict", "MCP tool changes"), not a noun that
 * this one modifies ("JSON parser", "subcommand helper", "MCP tool calls").
 */
const HEAD_END = String.raw`(?![\w-]|\.\w|[ \t]+(?!${CONNECTIVE}|${BREAKING_VERB}|changes\b)[a-z])`;

/**
 * The word `json`, not part of a file name or identifier (`package.json`,
 * `parseJson`, `--json`) and not a config or cache file named in words
 * ("tsconfig json", "turbo json", "cache JSON").
 */
const JSON_WORD = String.raw`(?<![.\w-])(?<!\b(?:tsconfig|jsconfig|turbo|package|cache|config|lock|settings|eslint|tslint|composer|manifest|vercel|wrangler|renovate|lerna|nx|deno|app)[ \t]+)json`;

/**
 * `json` as a head noun: "in evidence JSON", "evidence JSON: drop verdict",
 * "JSON." Not `JSON.parse`, and not a modifier ("JSON parser", "json
 * variable"); "JSON field" and "JSON output" have their own pattern.
 */
const JSON_HEAD = String.raw`${JSON_WORD}${HEAD_END}`;

/** A JSON document named by what it is: "JSON report", "JSON payload", "JSON body". */
const JSON_DOCUMENT = String.raw`${JSON_WORD}[ \t]+(?:reports?|payloads?|responses?|documents?|objects?|bod(?:y|ies))${HEAD_END}`;

/**
 * A `--flag` counts as a CLI contract only when the text names it as a flag or
 * option ("--json flag", "option --config", "CLI flag", "json flag") or renames
 * one flag to another ("--ci to --check"). A bare `--flag` is usually an
 * argument in a build or CI command line ("drop --frozen-lockfile"), not this
 * project's CLI.
 */
const CLI_FLAG = [
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:flags?|options?|switch(?:es)?)${HEAD_END}`,
  String.raw`\b(?:flags?|options?)[ \t]+\x60?--[a-z]`,
  String.raw`\b(?:cli|command[- ]line)[ \t]+(?:flags?|options?|arguments?|args?)${HEAD_END}`,
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:to|with|into|by)[ \t]+\x60?--[a-z]`,
  String.raw`${JSON_WORD}[ \t]+(?:flags?|options?)${HEAD_END}`,
].join('|');

/**
 * One flag renamed or removed without the word "flag": "--ci → --check",
 * "--ci is now --check", and a rename or remove verb whose object is a bare
 * `--flag` that ends the clause ("rename --ci", "remove the --legacy.").
 */
const FLAG_RENAMED = new RegExp([
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]*(?:→|->|=>)[ \t]*\x60?--[a-z]`,
  String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:is|are)[ \t]+now[ \t]+\x60?--[a-z]`,
  String.raw`\b(?:renam|remov|delet|deprecat)(?:e|es|ed|ing)[ \t]+(?:the[ \t]+)?\x60?--[a-z][\w-]*\x60?(?=[ \t]*(?:$|[\n\r\u2028\u2029.,;:!?)]))`,
].join('|'), 'gi');

/** An exit, status or return code named as a noun ("exit codes", "exitCode", "HTTP status code"). */
const EXIT_CODE_NOUN = String.raw`\b(?:exit[- ]?(?:codes?|status(?:es)?)|(?:status|return)[- ]?codes?)${HEAD_END}`;

type ContractConcept = 'breaking' | 'json-output' | 'exit-code' | 'cli' | 'mcp' | 'exported' | 'response';

/**
 * Contract surfaces that are a break only with a verb from BREAKING_VERB on
 * the same line, at most six words away, before or after the noun ("rename
 * verdict to status in adf evidence JSON", "evidence JSON drops verdict").
 */
const VERB_CONTRACT_NOUNS: ReadonlyArray<{ label: string; concept: ContractConcept; noun: string }> = [
  { label: 'JSON', concept: 'json-output', noun: `${JSON_HEAD}|${JSON_DOCUMENT}` },
  { label: 'output field', concept: 'json-output', noun: String.raw`\boutput[ \t]+(?:fields?|keys?|propert(?:y|ies))${HEAD_END}` },
  { label: 'exit code', concept: 'exit-code', noun: EXIT_CODE_NOUN },
  { label: 'CLI flag', concept: 'cli', noun: CLI_FLAG },
  { label: 'CLI command', concept: 'cli', noun: String.raw`\b(?:sub-?commands?|cli[ \t]+commands?)${HEAD_END}` },
  // "MCP tool", "MCP charter_context tool"
  { label: 'MCP tool', concept: 'mcp', noun: String.raw`\bmcp(?:[ \t]+\x60?[\w-]+\x60?)?[ \t]+tools?${HEAD_END}` },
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

/**
 * `verb … noun` or `noun … verb`, at most six words apart on one line, or the
 * noun followed directly by "changes" ("MCP tool changes"). The noun is
 * captured (group 1, 2 or 3), so a hit records where the contract surface is,
 * not the words between it and the verb.
 */
function nearVerb(noun: string): RegExp {
  return new RegExp(String.raw`${BREAKING_VERB}${NEAR}(${noun})|(${noun})${NEAR}${BREAKING_VERB}|(${noun})[ \t]+changes\b`, 'gi');
}

/**
 * The Conventional Commits breaking-change marker on any line outside a fenced
 * code block, so a squashed body line "* feat(cli)!: drop --json flag" counts:
 * `feat!:`, `feat(cli)!:`, `feat(a)(b)!:`, `feat(cli) !:`, `[skip ci] feat!:`,
 * `- feat!:`. Only the Conventional Commits types count, so "TODO!:" and
 * "Note!:" do not.
 */
const BREAKING_MARKER = /^[ \t]*(?:[*-][ \t]+)?(?:\[[^\]\n\r]*\][ \t]*)*(?:feat|fix|refactor|perf|build|ci|chore|docs|style|test|revert)(?:\([^)\n\r]*\))*[ \t]*!:/gim;

/** A CommonMark fence opener: three or more backticks or tildes; a backtick fence's info string has no backtick. */
const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})([\s\S]*)$/;

/** A fence closer: only fence characters and trailing whitespace. */
const FENCE_CLOSE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * The text with fenced code blocks blanked out, offsets unchanged. Fences
 * follow CommonMark: the closer uses the opener's character, at least as many
 * of them, and nothing after it. A fence that is never closed hides nothing,
 * so malformed text errs toward escalation.
 */
function withoutFences(text: string): string {
  if (!text.includes('```') && !text.includes('~~~')) return text;
  const lines = text.split('\n');
  let fence: { char: string; length: number; first: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (!fence) {
      const open = FENCE_OPEN.exec(line);
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = { char: open[1][0], length: open[1].length, first: i };
      }
      continue;
    }
    const close = FENCE_CLOSE.exec(line);
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
      for (let j = fence.first; j <= i; j++) lines[j] = lines[j].replace(/[^\r]/g, ' ');
      fence = null;
    }
  }
  return lines.join('\n');
}

/**
 * The Conventional Commits footer token: uppercase, at the start of a line
 * (indentation allowed). "no breaking changes" and "non-breaking change" in
 * prose do not match.
 */
const BREAKING_FOOTER = /^[ \t]*BREAKING[ -]CHANGES?:/gm;

/** A contract pattern, with an optional cheap pre-check that must match before it runs. */
interface ContractPattern {
  label: string;
  concept: ContractConcept;
  pattern: RegExp;
  requires?: RegExp;
  /** The pattern comes from `nearVerb` and captures the noun. */
  verbBound?: boolean;
  /** Read the text with fenced code blocks blanked out. */
  unfenced?: boolean;
}

/** "feat(mcp): …", "fix(serve,mcp): …": a commit scoped to the MCP server, where "tool" means an MCP tool. */
const MCP_SCOPE = /^[ \t]*[a-z]+\((?:[\w-]+,[ \t]*)*mcp(?:,[ \t]*[\w-]+)*\)/i;

/** Explicit breaking-change markers; they also lift the non-behaviour commit-type skip. */
const BREAKING_CONTRACTS: ReadonlyArray<ContractPattern> = [
  { label: 'conventional-commit breaking marker (type!:)', concept: 'breaking', pattern: BREAKING_MARKER, unfenced: true },
  { label: 'BREAKING CHANGE footer', concept: 'breaking', pattern: BREAKING_FOOTER, unfenced: true },
];

const CONTRACT_PATTERNS: ReadonlyArray<ContractPattern> = [
  ...BREAKING_CONTRACTS,
  {
    label: 'JSON field/key/property/schema/output',
    concept: 'json-output',
    pattern: new RegExp(String.raw`${JSON_WORD}[ \t-](?:fields?|keys?|propert(?:y|ies)|schemas?|outputs?|shapes?|envelopes?|structures?|formats?|contracts?)${HEAD_END}`, 'gi'),
  },
  {
    label: 'field/key/property in JSON or output',
    concept: 'json-output',
    pattern: new RegExp(String.raw`\b(?:fields?|keys?|propert(?:y|ies))[ \t]+(?:in|of|from|to)[ \t]+(?:[\w-]+[ \t]+){0,3}(?:json|outputs?|envelopes?)${HEAD_END}`, 'gi'),
  },
  {
    label: '--format json / --json',
    concept: 'json-output',
    pattern: /(?<![\w-])--(?:format[= ]json|json)\b/gi,
  },
  {
    label: 'output format',
    concept: 'json-output',
    pattern: /\b(?:output[- ]formats?|machine[- ]readable)\b/gi,
  },
  { label: 'CLI flag renamed or removed', concept: 'cli', pattern: FLAG_RENAMED },
  {
    // "exit 2 instead of 1", "exits non-zero", "exits with code 1": what this program does.
    label: 'exit with a code',
    concept: 'exit-code',
    pattern: /\bexit(?:s|ed|ing)?[ \t]+(?:with[ \t]+(?:(?:exit[ \t]+)?(?:code|status)[ \t]+)?)?(?:\d+|non[- ]?zero|zero)\b/gi,
  },
  {
    label: 'return an exit code',
    concept: 'exit-code',
    pattern: /\breturn(?:s|ed|ing)?[ \t]+(?:an?[ \t]+)?(?:exit|status)[ \t]+code[ \t]+(?:of[ \t]+)?(?:\d+|non[- ]?zero|zero)\b/gi,
  },
  {
    // "exit code 2", "exit status 2 on usage errors", "the exit code is now 2",
    // "exit code for usage errors is 2, not 1", "exitCode = 2", "exit code to 2";
    // not "log exit code in 2 places".
    label: 'exit code with a number',
    concept: 'exit-code',
    pattern: /\bexit[- ]?(?:codes?|status(?:es)?)(?:(?:[ \t]+[a-z][\w-]*){0,4}[ \t]+(?:is|are|to|of|now|becomes?|was|from))?(?:[ \t]*[=:])?[ \t]*\d+\b/gi,
  },
  {
    label: 'MCP tool output',
    concept: 'mcp',
    pattern: /\bmcp(?:[ \t]+[\w-]+){0,3}?[ \t]+(?:outputs?|responses?|results?|schemas?|payloads?)\b/gi,
  },
  ...VERB_CONTRACT_NOUNS.map(({ label, concept, noun }) => ({
    label: `breaking verb + ${label}`,
    concept,
    pattern: nearVerb(noun),
    // Text full of verbs but without the noun (or the reverse) skips the proximity scan.
    requires: new RegExp(noun, 'i'),
    verbBound: true,
  })),
  {
    label: 'breaking verb + tool in an mcp-scoped commit',
    concept: 'mcp',
    pattern: nearVerb(String.raw`\btools?${HEAD_END}`),
    requires: MCP_SCOPE,
    verbBound: true,
  },
];

const BREAKING_VERB_RE = new RegExp(String.raw`${BREAKING_VERB}|\bchanges\b`, 'i');

/**
 * Conventional-commit types that cannot change behaviour (docs, tests, style,
 * CI, dependency bumps). Contract patterns do not raise them, unless the
 * commit carries the `!` marker (on the subject, the type is then followed by
 * `!`, not `:`; on a body line it is a BREAKING_MARKER) or a BREAKING CHANGE
 * footer. Group 1 is the type for the note; group 2 is a deps scope.
 */
const NON_BEHAVIOUR_TYPE = /^\s*(?:(docs|test|tests|style|ci)(?:\([^)\n]*\))?|((?:chore|build)\(deps(?:-dev)?\))):/i;

/**
 * The first match of a contract pattern, as the span of the contract surface
 * it names. `unfenced` is the text with fenced code blocks blanked out.
 */
function findContract(
  { pattern, verbBound, unfenced: readUnfenced }: ContractPattern,
  text: string,
  unfenced: string,
): { start: number; end: number } | null {
  pattern.lastIndex = 0;
  const match = pattern.exec(readUnfenced ? unfenced : text);
  pattern.lastIndex = 0;
  if (!match) return null;
  const start = match.index;
  const end = start + match[0].length;
  if (!verbBound) return { start, end };
  // Group 1 ends the `verb … noun` alternative; group 2 or 3 starts the others.
  return match[1] !== undefined
    ? { start: end - match[1].length, end }
    : { start, end: start + (match[2] ?? match[3] ?? match[0]).length };
}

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
 * flag rule; "JSON schema" matches the schema and the JSON patterns). A
 * verb-plus-noun hit covers only the noun, so cross-cutting words between the
 * verb and the noun ("remove auth and database fields from evidence JSON")
 * stay independent.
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
 * change that matches a contract pattern is not SURFACE or LOCAL; otherwise
 * any surface pattern gives SURFACE; otherwise LOCAL. Confidence is HIGH for
 * two or more independent signals, and never lower than the cross-cutting
 * patterns alone give. The text may include the commit body, in which case a
 * `BREAKING CHANGE:` footer or a squashed `type!:` line is seen too.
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

  const crossCuttingCount = hits.length;

  const nonBehaviour = NON_BEHAVIOUR_TYPE.exec(subject);
  const unfenced = withoutFences(subject);
  const breaking = nonBehaviour !== null && BREAKING_CONTRACTS.some(contract => findContract(contract, subject, unfenced) !== null);
  const skipContract = nonBehaviour !== null && !breaking;
  const hasVerb = BREAKING_VERB_RE.test(subject);
  let skipped = false;
  for (const contract of CONTRACT_PATTERNS) {
    const { label, concept, requires } = contract;
    if (requires && (!hasVerb || !requires.test(subject))) continue;
    const span = findContract(contract, subject, unfenced);
    if (!span) continue;
    if (skipContract) {
      skipped = true;
      continue;
    }
    signals.push(`Contract pattern: ${label}`);
    hits.push({ concept, ...span });
  }
  const notes = skipped && nonBehaviour
    ? [`Contract patterns skipped: a ${(nonBehaviour[1] ?? nonBehaviour[2]).toLowerCase()} commit does not change behaviour`]
    : [];

  const surfaceSignals = signals.filter(s => s.startsWith('Surface'));
  // A contract change outranks every surface pattern, so it counts as cross-cutting.
  // Never fewer than the cross-cutting patterns alone, so contract patterns
  // cannot lower the confidence those patterns give.
  const independent = Math.max(countIndependent(hits), crossCuttingCount);

  if (independent > 0) {
    // The skip note is left out: the class does not depend on what was skipped.
    return {
      suggestedClass: 'CROSS_CUTTING',
      confidence: independent >= 2 ? 'HIGH' : 'MEDIUM',
      signals,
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
