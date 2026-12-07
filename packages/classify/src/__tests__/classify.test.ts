import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { heuristicClassify, determineRecommendation, formatChangeClassification } from '../index';
import type { ChangeClassification } from '@stackbilt/types';

describe('heuristicClassify', () => {
  it('classifies "readme" as SURFACE', () => {
    const result = heuristicClassify('update readme');
    expect(result.suggestedClass).toBe('SURFACE');
  });

  it('classifies "typo fix" as SURFACE', () => {
    const result = heuristicClassify('fix typo in docs');
    expect(result.suggestedClass).toBe('SURFACE');
  });

  it('classifies "OAuth integration" as CROSS_CUTTING', () => {
    const result = heuristicClassify('Add OAuth integration for partner API');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
  });

  it('classifies "database migration" as CROSS_CUTTING', () => {
    const result = heuristicClassify('database schema migration for users');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
  });

  it('returns HIGH confidence when multiple cross-cutting patterns match', () => {
    const result = heuristicClassify('api endpoint schema migration');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.confidence).toBe('HIGH');
  });

  it('classifies generic subject as LOCAL with LOW confidence', () => {
    const result = heuristicClassify('fix button color');
    expect(result.suggestedClass).toBe('LOCAL');
    expect(result.confidence).toBe('LOW');
  });

  it('returns signals for matched patterns', () => {
    const result = heuristicClassify('update readme documentation');
    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.signals.some(s => s.startsWith('Surface'))).toBe(true);
  });

  it('returns default signal for LOCAL classification', () => {
    const result = heuristicClassify('fix button color');
    expect(result.signals).toContain('No strong patterns detected - defaulting to LOCAL');
  });
});

describe('heuristicClassify contract changes (#446)', () => {
  it('classifies a rename inside evidence JSON as CROSS_CUTTING, not SURFACE', () => {
    const result = heuristicClassify('fix(cli): rename verdict to status in adf evidence JSON');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain('Contract pattern: breaking verb + JSON');
    // The rename pattern still matches and is still reported; it is outranked.
    expect(result.signals.some(s => s.startsWith('Surface pattern:'))).toBe(true);
  });

  it('classifies an exit-code change as CROSS_CUTTING, not LOCAL', () => {
    const result = heuristicClassify('fix(cli): exit 2 instead of 1 when evidence ceiling exceeded');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain('Contract pattern: exit with a code');
  });

  it.each([
    // JSON fields, keys, properties and output
    ['rename `verdict` JSON field to `status`', 'JSON field/key/property/schema/output'],
    ['remove riskOffenders key from validate output', 'field/key/property in JSON or output'],
    ['drop verdict property in evidence JSON', 'field/key/property in JSON or output'],
    ['rename verdict output field to status', 'breaking verb + output field'],
    ['evidence JSON: drop verdict', 'breaking verb + JSON'],
    // JSON as the last word of a sentence or clause
    ['fix(cli): rename verdict to status in adf evidence JSON.', 'breaking verb + JSON'],
    ['rename verdict to status in evidence JSON, and in text output', 'breaking verb + JSON'],
    ['rename verdict (in evidence JSON)', 'breaking verb + JSON'],
    ['rename verdict in evidence JSON: status replaces it', 'breaking verb + JSON'],
    ['rename verdict in evidence JSON; update docs', 'breaking verb + JSON'],
    ['rename verdict in evidence JSON and text output', 'breaking verb + JSON'],
    ['renamed verdict to status in evidence json', 'breaking verb + JSON'],
    ['Fix(CLI): Rename Verdict To Status In ADF Evidence Json', 'breaking verb + JSON'],
    ['change JSON keys of audit report', 'JSON field/key/property/schema/output'],
    // a JSON document named by what it is
    ['rename verdict in the JSON report', 'breaking verb + JSON'],
    ['drop verdict from the JSON payload', 'breaking verb + JSON'],
    // output format
    ['fix: --format json emits a trailing banner', '--format json / --json'],
    ['fix: --format=json prints two documents', '--format json / --json'],
    ['change output format of charter audit', 'output format'],
    ['switch validate to machine-readable output', 'output format'],
    // exit codes this program sets
    ['fix(validate): return exit code 1 on warnings', 'return an exit code'],
    ['fix(cli): renaming exit codes', 'breaking verb + exit code'],
    ['fix: set process.exitCode to 2 on violations', 'exit code with a number'],
    ['fix: exits non-zero when config is missing', 'exit with a code'],
    ['doctor exits with code 1 on warnings', 'exit with a code'],
    ['fix: exit code 2 instead of 1 for violations', 'exit code with a number'],
    ['fix(cli): the exit code is now 2 for usage errors', 'exit code with a number'],
    ['fix: exit code for usage errors is 2, not 1', 'exit code with a number'],
    ['fix(cli): exit status 2 on usage errors', 'exit code with a number'],
    ['fix: use exit code 2 for usage errors', 'exit code with a number'],
    ['fix: change HTTP status code for missing tenant', 'breaking verb + exit code'],
    // a program named near the exit wording does not hide this one's exit code (#446 round 5)
    ['fix(cli): exit 2 instead of 1 when git exits 128', 'exit with a code'],
    ['fix(cli): `npx charter doctor` exits 1 on WARN', 'exit with a code'],
    ['fix(cli): pnpm charter validate exits 2', 'exit with a code'],
    ['fix(cli): under GitHub Actions exit 1 on drift', 'exit with a code'],
    ['fix(hook): git hook exits 1 on violations', 'exit with a code'],
    ['fix(cli): exit 2 instead of 1 (git-style)', 'exit with a code'],
    ['fix(cli): on node 18 exit 1 instead of crashing', 'exit with a code'],
    ['fix(cli): in docker exit 2 when the socket is missing', 'exit with a code'],
    ['fix(cli): exit code of git-hook mode is now 2', 'exit code with a number'],
    ['feat(cli): drop exit code 3 (git)', 'exit code with a number'],
    ['fix(cli): exit 2 when git is dirty', 'exit with a code'],
    // the noun first, the verb after
    ['adf evidence JSON renames verdict to status', 'breaking verb + JSON'],
    ['evidence JSON drops verdict', 'breaking verb + JSON'],
    ['the getProjectContext MCP tool is removed', 'breaking verb + MCP tool'],
    // CLI flags and commands
    ['remove the --json flag', 'breaking verb + CLI flag'],
    ['remove the json flag', 'breaking verb + CLI flag'],
    ['rename `--ci` flag', 'breaking verb + CLI flag'],
    ['rename CLI option to config-dir', 'breaking verb + CLI flag'],
    ['rename --ci to --check', 'breaking verb + CLI flag'],
    ['drop the option --legacy', 'breaking verb + CLI flag'],
    ['feat(cli): rename --ci', 'CLI flag renamed or removed'],
    ['feat(cli): rename --ci → --check', 'CLI flag renamed or removed'],
    ['feat(cli): --ci -> --check', 'CLI flag renamed or removed'],
    ['feat(cli): --ci is now --check', 'CLI flag renamed or removed'],
    ['feat(cli): remove the --legacy.', 'CLI flag renamed or removed'],
    ['rename adf evidence subcommand', 'breaking verb + CLI command'],
    // MCP tools and API responses
    ['rename getProjectContext MCP tool', 'breaking verb + MCP tool'],
    ['fix(serve): MCP charter_context tool removed', 'breaking verb + MCP tool'],
    ['feat(mcp): rename charter_context tool to charter_state', 'breaking verb + tool in an mcp-scoped commit'],
    ['fix(serve): MCP getProjectState response omits measured', 'MCP tool output'],
    ['change response payload of /evidence', 'breaking verb + API response'],
    ['response body of /evidence: drop the verdict key', 'breaking verb + API response'],
    // exported symbols
    ['refactor: rename exported type ChangeClass', 'breaking verb + exported symbol'],
    ['chore: remove public function parseLegacy', 'breaking verb + exported symbol'],
    // explicit breaking markers
    ['feat(cli)!: rename --ci to --check', 'conventional-commit breaking marker (type!:)'],
    ['refactor!: drop node 18 support', 'conventional-commit breaking marker (type!:)'],
    ['FEAT(CLI)!: Drop Legacy Output', 'conventional-commit breaking marker (type!:)'],
    ['feat(cli) !: drop legacy output', 'conventional-commit breaking marker (type!:)'],
    ['feat(cli)(adf)!: drop legacy output', 'conventional-commit breaking marker (type!:)'],
    ['[skip ci] feat!: drop legacy output', 'conventional-commit breaking marker (type!:)'],
    ['chore: squash\n\n* feat(cli)!: drop legacy output', 'conventional-commit breaking marker (type!:)'],
    ['feat: new evidence layout\n\nBREAKING CHANGE: verdict is now status', 'BREAKING CHANGE footer'],
    ['feat: drop verdict\n\nBREAKING-CHANGE: verdict removed', 'BREAKING CHANGE footer'],
    ['feat: drop verdict\n\nBREAKING CHANGES: verdict removed', 'BREAKING CHANGE footer'],
    ['feat: drop verdict\n\n    BREAKING CHANGE: verdict removed', 'BREAKING CHANGE footer'],
    // a footer or marker counts on every line, code blocks included (#446 rounds 5 and 6)
    ['fix(cli): tidy\n\n```charter classify --ci``` now exits\n\nBREAKING CHANGE: --ci renamed to --check', 'BREAKING CHANGE footer'],
    ['fix(cli): tidy\n\n````\n```\ninner\n````\n\nBREAKING CHANGE: --ci renamed', 'BREAKING CHANGE footer'],
    ['fix(cli): tidy\n\n```js\nx\n```bash\nmore\n```\n\nBREAKING CHANGE: --ci renamed', 'BREAKING CHANGE footer'],
    ['fix(cli): tidy\n\n~~~\nx\n```\nstill inside\n~~~\nfeat!: real', 'conventional-commit breaking marker (type!:)'],
    ['fix: tidy\n\n\t```\nBREAKING CHANGE: --ci renamed to --check\n\t```', 'BREAKING CHANGE footer'],
    ['fix: tidy\n\n\t~~~\nfeat(cli)!: drop the json flag\n~~~', 'conventional-commit breaking marker (type!:)'],
    ['fix: tidy\n~~~\rcode\r~~~\nBREAKING CHANGE: --ci renamed to --check\n~~~\nz\n~~~', 'BREAKING CHANGE footer'],
    ['fix: tidy\r\r~~~\rcode\r~~~\rBREAKING CHANGE: --ci renamed to --check', 'BREAKING CHANGE footer'],
    ['fix: tidy\n\n- ```\n  code\n  ```\nBREAKING CHANGE: --ci renamed to --check\n```\nz\n```', 'BREAKING CHANGE footer'],
    ['fix: squash\n\n* feat: add x\n  ```\n  ex\n  ```\n* feat(cli)!: drop the json flag\n* docs: y', 'conventional-commit breaking marker (type!:)'],
    ['fix: tidy\n\n<!--\n```\n-->\nBREAKING CHANGE: --ci renamed to --check\n```', 'BREAKING CHANGE footer'],
    ['fix: tidy\n\n```code``` text\nBREAKING CHANGE: --ci renamed to --check\n```', 'BREAKING CHANGE footer'],
    // a contract noun followed directly by "changes"
    ['JSON output changes', 'JSON field/key/property/schema/output'],
    ['evidence JSON field changes', 'JSON field/key/property/schema/output'],
    ['evidence JSON changes', 'breaking verb + JSON'],
    ['MCP tool changes', 'breaking verb + MCP tool'],
    ['CLI flag changes', 'breaking verb + CLI flag'],
    ['exit code changes for usage errors', 'breaking verb + exit code'],
  ])('classifies %j as CROSS_CUTTING via %s', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: ${label}`);
  });

  // Noun first, verb after: every noun form must take its whole token, or the
  // separator before the verb has nothing to match (#446 round 9).
  const NOUN_FORMS: ReadonlyArray<[type: string, noun: string, label: string]> = [
    ['fix', 'evidence JSON', 'JSON'],
    ['fix', 'JSON report', 'JSON'],
    ['fix', 'JSON payload', 'JSON'],
    ['fix', 'JSON response', 'JSON'],
    ['fix', 'JSON document', 'JSON'],
    ['fix', 'JSON object', 'JSON'],
    ['fix', 'JSON body', 'JSON'],
    ['fix', 'output field', 'output field'],
    ['fix', 'exit code', 'exit code'],
    ['fix', 'HTTP status code', 'exit code'],
    ['fix', 'return code', 'exit code'],
    ['fix', '--json flag', 'CLI flag'],
    ['fix', 'json flag', 'CLI flag'],
    ['fix', 'option --config', 'CLI flag'],
    ['fix', 'flag `--config`', 'CLI flag'],
    ['fix', 'options --config-dir', 'CLI flag'],
    ['fix', 'CLI option', 'CLI flag'],
    ['fix', '--ci to --check', 'CLI flag'],
    ['fix', '--ci with `--check-all`', 'CLI flag'],
    ['fix', 'subcommand', 'CLI command'],
    ['fix', 'MCP tool', 'MCP tool'],
    ['fix', 'MCP charter_context tool', 'MCP tool'],
    ['refactor', 'exported type', 'exported symbol'],
    ['refactor', 'public function', 'exported symbol'],
    ['refactor', 'exported `heuristicClassify`', 'exported symbol'],
    ['refactor', 'exported `Classifier.run()`', 'exported symbol'],
    ['fix', 'response body', 'API response'],
    ['fix', 'response shape', 'API response'],
  ];

  it.each(NOUN_FORMS.flatMap(([type, noun, label]) => [
    [`${type}: ${noun} renamed`, label],
    [`${type}: ${noun} was removed`, label],
    [`${type}: ${noun} changes`, label],
  ]))('classifies noun-first %j as CROSS_CUTTING via breaking verb + %s', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: breaking verb + ${label}`);
  });

  it.each([
    ['fix(cli): option --config renamed to --dir', 'CLI flag'],
    ['fix(cli): option --config changes', 'CLI flag'],
    ['fix(cli): options --config and --format removed', 'CLI flag'],
    ['refactor: exported `heuristicClassify` renamed to `classify`', 'exported symbol'],
    ['refactor: exported `heuristicClassify` changes', 'exported symbol'],
    ['feat(mcp): tool renamed', 'tool in an mcp-scoped commit'],
    ['feat(mcp): tool changes', 'tool in an mcp-scoped commit'],
    // an unclosed backtick still names the exported symbol
    ['refactor: rename exported `heuristicClassify', 'exported symbol'],
    ['refactor: exported `heuristicClassify renamed', 'exported symbol'],
  ])('classifies noun-first %j as CROSS_CUTTING via breaking verb + %s', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: breaking verb + ${label}`);
  });

  it('reports HIGH confidence for two independent contract signals', () => {
    const result = heuristicClassify('evidence JSON drops verdict; doctor exits 2 on warnings');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain('Contract pattern: breaking verb + JSON');
    expect(result.signals).toContain('Contract pattern: exit with a code');
    expect(result.confidence).toBe('HIGH');
  });

  it.each([
    // one concept matched by two patterns
    'add field to json output',
    'remove riskOffenders key from validate --format json output',
    // one phrase matched by two concepts (--json and the flag rule)
    'remove the --json flag',
    // an old cross-cutting pattern and a contract pattern on the same words
    'rename verdict in the evidence JSON schema',
  ])('counts dependent signals once: %j is MEDIUM', (subject) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    const raising = result.signals.filter(s => s.startsWith('Contract pattern:') || s.startsWith('Cross-cutting pattern:'));
    expect(raising.length).toBeGreaterThan(1);
    expect(result.confidence).toBe('MEDIUM');
  });

  it.each([
    // a breaking marker and the surface it breaks are two concepts
    ['feat(cli)!: rename --ci', 'HIGH'],
    // an exit code and JSON output are two concepts
    ['change exit code in JSON output', 'HIGH'],
    // the marker alone, or one surface alone, is one
    ['feat(cli)!: x', 'MEDIUM'],
    ['feat(cli): rename --ci', 'MEDIUM'],
  ])('scores %j as %s: confidence counts distinct concepts', (subject, confidence) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.confidence).toBe(confidence);
  });

  it.each([
    // cross-cutting words between a verb and its contract noun are still independent signals
    'fix: remove auth and database fields from evidence JSON',
    'change api response schema',
    'remove auth database deploy pipeline in evidence JSON',
  ])('keeps the HIGH confidence the cross-cutting patterns give: %j', (subject) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals.some(s => s.startsWith('Contract pattern:'))).toBe(true);
    expect(result.confidence).toBe('HIGH');
  });

  it.each([
    ['docs: explain exit codes', 'LOCAL'],
    ['docs(readme): document the --json flag', 'SURFACE'],
    ['test: assert exit code 2 on bad input', 'LOCAL'],
    ['test: rename json output fixture', 'SURFACE'],
    ['style: rename exported type in evidence JSON', 'SURFACE'],
    ['ci: drop the --json flag from the release job', 'LOCAL'],
    ['chore(deps): bump json5 and drop --legacy flag', 'LOCAL'],
    ['chore(deps-dev): bump vitest and drop --legacy flag', 'LOCAL'],
  ])('does not raise the non-behaviour commit %j with contract patterns (stays %s)', (subject, expected) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe(expected);
    expect(result.signals.some(s => s.startsWith('Contract pattern:'))).toBe(false);
  });

  it.each([
    ['docs(readme): document the --json flag', 'a docs commit'],
    ['chore(deps): bump json5 and drop --legacy flag', 'a chore(deps) commit'],
    ['chore(deps-dev): bump vitest and drop --legacy flag', 'a chore(deps-dev) commit'],
  ])('says which contract patterns it skipped for %j', (subject, kind) => {
    const result = heuristicClassify(subject);
    expect(result.signals).toContain(`Contract patterns skipped: ${kind} does not change behaviour`);
  });

  it('leaves the skip note off a CROSS_CUTTING result, whose class does not depend on it', () => {
    const result = heuristicClassify('docs: document the --json flag\n\nauth database');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.confidence).toBe('HIGH');
    expect(result.signals.some(s => s.startsWith('Contract patterns skipped'))).toBe(false);
  });

  it.each([
    ['docs!: drop the legacy exit code table', 'conventional-commit breaking marker (type!:)'],
    ['test: rename fixtures\n\nBREAKING CHANGE: exits 2 on bad input', 'exit with a code'],
    ['chore(deps): bump x\n\n* feat(cli)!: drop --json flag', 'breaking verb + CLI flag'],
    ['docs: x\n\n    BREAKING CHANGE: drop --json', '--format json / --json'],
    ['docs: fix typo\n\n```\nfeat!: example\n```\nfeat!: real', 'conventional-commit breaking marker (type!:)'],
    ['docs: fix typo\n\n```\nfeat!: example', 'conventional-commit breaking marker (type!:)'],
    ['docs: tidy\n\n\t```\nBREAKING CHANGE: --ci renamed to --check\n\t```', 'BREAKING CHANGE footer'],
  ])('still raises a non-behaviour commit with a breaking marker: %j', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: ${label}`);
  });

  it.each([
    ['docs: explain exit codes\n\nNote!: read twice', 'LOCAL'],
    ['test: add cases\n\nTODO!: cover windows', 'LOCAL'],
    ['docs: x\n\nWARNING!: do not merge', 'LOCAL'],
    ['docs: x\n\nhttp!: x', 'LOCAL'],
  ])('does not take %j as a breaking marker (stays %s)', (subject, expected) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe(expected);
    expect(result.signals.some(s => s.startsWith('Contract pattern:'))).toBe(false);
  });

  it.each([
    // Known false hit, kept on purpose: an example marker or footer quoted in a code block counts.
    ['docs: fix typo\n\n```\nfeat!: example\n```', 'conventional-commit breaking marker (type!:)'],
    ['docs: x\n\n   ```sh\nfeat!: example\n   ```', 'conventional-commit breaking marker (type!:)'],
    ['docs: x\n\n```\r\nfeat!: example\r\n```\r\n', 'conventional-commit breaking marker (type!:)'],
    ['docs: x\n\n~~~\nfeat!: example\n~~~', 'conventional-commit breaking marker (type!:)'],
    ['docs: x\n\n~~~~\nfeat!: example\n~~~\n~~~~', 'conventional-commit breaking marker (type!:)'],
    ['docs: x\n\n```\nBREAKING CHANGE: example\n```', 'BREAKING CHANGE footer'],
  ])('counts the example marker quoted in a code block in %j (known false hit)', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: ${label}`);
  });

  it.each([
    // Known false hits, kept on purpose: a false CROSS_CUTTING costs a review,
    // a false LOCAL lets a break through. Another program's exit code:
    ['fix: retry when git exits 128', 'exit with a code'],
    ['fix: surface stderr when git exits non-zero', 'exit with a code'],
    ['fix: npm exits 1 on audit warnings, ignore it', 'exit with a code'],
    ['fix: handle exit code 128 from git', 'exit code with a number'],
    ['fix: handle exit status 128 of git', 'exit code with a number'],
    ['fix: handle changed exit code of git 2.45', 'breaking verb + exit code'],
    ['fix: x\n\nThe walk stopped with exit 128 (git ls-tree HEAD failed: not a tree)', 'exit with a code'],
    // exit codes described rather than changed, and a flag that ends a build command
    ['feat: document exit codes 0, 1 and 2', 'exit code with a number'],
    ['chore: remove --frozen-lockfile', 'CLI flag renamed or removed'],
  ])('raises the known false hit %j (via %s)', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: ${label}`);
  });

  it.each([
    ['refactor: rename local variable', 'SURFACE'],
    ['rename helper function', 'SURFACE'],
    ['refactor: rename options parameter', 'SURFACE'],
    ['refactor: rename internal option', 'SURFACE'],
    ['refactor: rename unexported helper', 'SURFACE'],
    ['fix(cli): rename internal helper in classify command', 'SURFACE'],
    ['rename test file', 'SURFACE'],
    ['rename CHANGELOG headings', 'SURFACE'],
    ['fix typo in package.json', 'SURFACE'],
    ['rename config.json to settings.json', 'SURFACE'],
    ['refactor: rename variable in JSON parser', 'SURFACE'],
    ['rename parseJson helper', 'SURFACE'],
    ['rename JSON.parse wrapper', 'SURFACE'],
    ['fix exit button label', 'SURFACE'],
    ['exit early from loop when list is empty', 'LOCAL'],
    ['add --dry-run flag to adf tidy', 'LOCAL'],
    ['chore: remove unused flag variable', 'LOCAL'],
    ['fix: handle ! in names', 'LOCAL'],
    ['update changelog', 'LOCAL'],
    // "breaking change" in prose is not the Conventional Commits footer
    ['feat: add x\n\nAll additive, no breaking changes.', 'LOCAL'],
    ['feat: add evidence summary (all additive, no breaking changes)', 'LOCAL'],
    ['fix: non-breaking change to the report', 'LOCAL'],
    ['feat: add x\n\nThis is not a breaking change: nothing is removed.', 'LOCAL'],
    // a bare --flag in a build or CI command line is not this project's CLI contract
    ['fix(ci): drop --frozen-lockfile', 'LOCAL'],
    ['fix(build): remove --frozen-lockfile from install', 'LOCAL'],
    ['ci: replace npm ci --ignore-scripts', 'LOCAL'],
    ['chore: remove stale --ci references from scripts', 'LOCAL'],
    // JSON as a modifier of an implementation noun, or a config or cache file
    ['refactor: rename json variable', 'SURFACE'],
    ['remove json dependency', 'LOCAL'],
    ['drop node from tsconfig json', 'LOCAL'],
    ['change outputs in turbo json', 'LOCAL'],
    ['remove stale entries from cache JSON', 'LOCAL'],
    // parsing someone else's response is not changing our contract
    ['fix: handle malformed JSON responses from backends', 'LOCAL'],
    ['fix: response body parsing', 'LOCAL'],
    ['handle response body', 'LOCAL'],
    // a code named without a change verb or a number is read, not changed
    ['fix: handle non-zero exit code from git', 'LOCAL'],
    ['fix: check return code of spawned process', 'LOCAL'],
    ['fix(git): read exit status of git log', 'LOCAL'],
    ['fix: log status code on fetch failure', 'LOCAL'],
    // a number that is not the exit code
    ['fix: log exit code in 2 places', 'LOCAL'],
    ['fix: show exit code and stderr for 3 retries', 'LOCAL'],
    ['fix(ui): show exit code in 2 columns', 'LOCAL'],
    // "changes" counts only right after the contract noun
    ['changes in evidence JSON', 'LOCAL'],
    ['fix: changes to the exit code docs', 'LOCAL'],
    // "exported", "subcommand" and "MCP tool" as modifiers, not the thing changed
    ['fix(report): exported CSV drops header row', 'LOCAL'],
    ['refactor: rename non-exported helper', 'SURFACE'],
    ['refactor: rename variable in subcommand helper', 'SURFACE'],
    ['fix: change log level for mcp tool calls', 'LOCAL'],
    // verb and contract noun too far apart, or on different lines
    ['rename the helper that we call after the build finishes in evidence JSON', 'SURFACE'],
    ['feat: rename helper\n\nSee evidence JSON.', 'SURFACE'],
    ['rename helper\rSee evidence JSON', 'SURFACE'],
    ['rename helper See evidence JSON', 'SURFACE'],
    ['rename helper See evidence JSON', 'SURFACE'],
  ])('leaves %j as %s (no contract pattern)', (subject, expected) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe(expected);
    expect(result.signals.some(s => s.startsWith('Contract pattern:'))).toBe(false);
  });
});

describe('heuristicClassify never lowers what the cross-cutting patterns give (#446)', () => {
  // The classifier before #446: CROSS_CUTTING when any of these match, HIGH when two or more do.
  const BEFORE_446 = [
    /\b(schema|migration|data model|database)\b/i,
    /\b(api|endpoint|contract|interface change)\b/i,
    /\b(workflow|orchestration|pipeline|dag)\b/i,
    /\b(integration|third[- ]?party|external)\b/i,
    /\b(infrastructure|deploy|cicd|github action)\b/i,
    /\b(auth|security|permission|rbac|oauth)\b/i,
    /\b(multi[- ]?service|cross[- ]?cutting|system[- ]?wide)\b/i,
  ];
  const RANK = { LOW: 0, MEDIUM: 1, HIGH: 2 } as const;

  function corpus(): string[] {
    const words = ['auth', 'database', 'deploy', 'pipeline', 'api', 'schema', 'integration', 'security', 'endpoint', 'migration', 'multi-service'];
    const templates = [
      'fix: remove {a} and {b} fields from evidence JSON',
      'change {a} response schema for {b}',
      'remove {a} {b} in evidence JSON',
      'rename {a} --json flag for {b}',
      'feat(cli): rename {a} {b} --ci',
      '{a} exit code is now 2 for {b}',
      'drop the {a} key in {b} output',
      'rename {a} MCP tool {b}',
      'feat(cli)!: {a} {b}',
      'remove exported type {a} {b}',
      'docs: rename {a} json flag for {b}',
      'chore(deps): drop {a} {b} --legacy flag',
      'fix: x\n\nchange {a} {b} json output\nBREAKING CHANGE: {a}',
    ];
    const out: string[] = [];
    for (const t of templates) {
      for (const a of words) {
        for (const b of words) out.push(t.replaceAll('{a}', a).replaceAll('{b}', b));
      }
    }
    // Random token strings, as in the fuzzer used for the linear-time tests.
    const tokens = ['rename', 'drop', 'change', 'remove', 'json', 'JSON', '--json', 'flag', 'exit', 'code', '2', 'git',
      'mcp', 'tool', 'output', 'field', 'in', 'of', 'is', 'now', 'auth', 'api', 'schema', 'deploy', 'database', '!:', 'feat',
      'docs:', 'BREAKING CHANGE:', '\n', ' ', '-', '--', '`', '(', ')'];
    let seed = 446;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 5000; i++) {
      let s = '';
      for (let j = 0, n = 3 + rand(10); j < n; j++) s += tokens[rand(tokens.length)] + (rand(3) ? ' ' : '');
      out.push(s);
    }
    // This repository's own commit messages, when the checkout has history.
    try {
      const log = execFileSync('git', ['log', '--format=%B%x00', '-n', '2000'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const message of log.split('\0')) {
        const text = message.trim();
        if (text) out.push(text, text.split('\n')[0]);
      }
    } catch {
      // no git or no history: the generated corpus still runs
    }
    return out;
  }

  it('is CROSS_CUTTING with at least the old confidence wherever the old patterns were', () => {
    const lowered: string[] = [];
    let checked = 0;
    for (const text of corpus()) {
      const matched = BEFORE_446.filter(p => p.test(text)).length;
      if (matched === 0) continue;
      checked++;
      const before = matched >= 2 ? 'HIGH' : 'MEDIUM';
      const result = heuristicClassify(text);
      if (result.suggestedClass !== 'CROSS_CUTTING' || RANK[result.confidence] < RANK[before]) {
        lowered.push(`${before} -> ${result.suggestedClass}/${result.confidence}: ${JSON.stringify(text.slice(0, 80))}`);
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(lowered).toEqual([]);
  });
});

describe('heuristicClassify keeps every match of the earlier flag and exported nouns (#446)', () => {
  // The flag and exported-symbol nouns grew to take a whole flag or quoted name,
  // so a verb can follow them. They must still match everything the shorter
  // nouns matched before that change (commit 40991bd), copied here.
  const VERB = String.raw`\b(?:renam(?:e|es|ed|ing)|remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|delet(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|ed|ing)|restructur(?:e|es|ed|ing)|reshap(?:e|es|ed|ing))\b`;
  const SEP = String.raw`[^\w\n\r\u2028\u2029]+`;
  const NEAR = String.raw`(?:${SEP}\w+){0,6}${SEP}`;
  const EARLIER_NOUNS = [
    String.raw`\b(?:flags?|options?)[ \t]+\x60?--[a-z]`,
    String.raw`(?<![\w-])--[a-z][\w-]*\x60?[ \t]+(?:to|with|into|by)[ \t]+\x60?--[a-z]`,
    String.raw`(?<![\w-])exported[ \t]+\x60`,
  ].map(noun => new RegExp(String.raw`${VERB}${NEAR}(${noun})|(${noun})${NEAR}${VERB}|(${noun})[ \t]+changes\b`, 'i'));

  it.each([
    'refactor: rename exported ``heuristicClassify``',
    'refactor: rename exported ` heuristicClassify`',
    'refactor: rename exported `@stackbilt/classify default`',
    'refactor: remove exported `@stackbilt/classify',
    'refactor: remove exported `$state',
    'refactor: deprecate exported `(subject) => Result` signature',
  ])('classifies %j as CROSS_CUTTING via breaking verb + exported symbol', (subject) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain('Contract pattern: breaking verb + exported symbol');
  });

  it.each([
    'refactor: option --a-replace',
    'refactor: the --a- to --b--drop',
    'feat: --c-d to --b--replace',
  ])('still classifies %j, a verb inside the flag after a one-letter part, as CROSS_CUTTING', (subject) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain('Contract pattern: breaking verb + CLI flag');
  });

  it('is CROSS_CUTTING wherever an earlier flag or exported noun matched', () => {
    const verbs = ['rename', 'removed', 'deprecate', 'changes'];
    const heads = ['exported `', 'exported ``', 'exported ` ', 'exported ', 'option ', 'options `', 'flag `', 'flags ', 'option --', '--a to ', '--a with `'];
    const bodies = ['name', '@x/y z', '$s', '(a) => b', '--config', '--c-d', '--c`', '--', '-', 'a b', '`x`', 'a.b()', '!', '', '--x--', '--a-drop', '--b--rename', '"x"', "'x'"];
    const tails = ['', '`', '``', ' ', ' renamed', ' changes', '` renamed', ' x renamed', '-', '.', ' and --b removed', ' to --b'];
    const missed: string[] = [];
    let earlier = 0;
    for (const verb of verbs) {
      for (const head of heads) {
        for (const body of bodies) {
          for (const tail of tails) {
            for (const subject of [`refactor: ${verb} ${head}${body}${tail}`, `refactor: ${head}${body}${tail} ${verb}`]) {
              if (!EARLIER_NOUNS.some(p => p.test(subject))) continue;
              earlier++;
              if (heuristicClassify(subject).suggestedClass !== 'CROSS_CUTTING') missed.push(subject);
            }
          }
        }
      }
    }
    expect(earlier).toBeGreaterThan(1000);
    expect(missed).toEqual([]);
  });
});

describe('heuristicClassify runs in linear time (#446)', () => {
  // The bounds are loose so a loaded CI runner cannot fail them; the quadratic
  // patterns these tests caught took 5-17 seconds on the 99,000-character inputs.
  const BOUND_MS = 500;
  const triggers = [
    'mcp', 'MCP tool', 'json', '--json', '--format', 'rename', 'remove', 'drop', 'change',
    'field', 'key in', 'exit', 'exits with', 'exit code', 'response', 'output', 'public',
    'exported', 'cli', 'flag', 'option', '--ci', 'subcommand', 'BREAKING CHANGE', 'feat(cli',
    'git exits', 'exit 1 (git', '[skip ci]', '--a is now', 'tsconfig', '```', 'exit code is',
  ];
  const fillers = ['-', ' ', '\n', '\t', '`', '- ', 'a-', '--', 'json ', 'rename ', 'drop --x ', '(', '[a]'];

  it(`classifies 200 characters of filler after every trigger word in under ${BOUND_MS} ms each`, () => {
    heuristicClassify('warm up the regex engine');
    for (const trigger of triggers) {
      for (const filler of fillers) {
        const fill = filler.repeat(Math.ceil(200 / filler.length)).slice(0, 200);
        for (const input of [
          trigger + fill,
          trigger + fill + 'x',
          `feat(serve): add tool\n\nThis changes how the ${trigger}\n${fill}\nNotes.`,
        ]) {
          const start = performance.now();
          heuristicClassify(input);
          expect(performance.now() - start, JSON.stringify(input.slice(0, 40))).toBeLessThan(BOUND_MS);
        }
      }
    }
  });

  it(`classifies a 10,000-character body full of trigger phrases in under ${BOUND_MS} ms`, () => {
    const phrase = 'rename verdict in evidence JSON field key in the json output --json flag exit 2 mcp tool response body ';
    const body = 'feat: x\n\n' + phrase.repeat(Math.ceil(10000 / phrase.length));
    const start = performance.now();
    heuristicClassify(body);
    expect(performance.now() - start).toBeLessThan(BOUND_MS);
  });

  it(`classifies the Markdown-rule body that used to backtrack for seconds in under ${BOUND_MS} ms`, () => {
    const start = performance.now();
    heuristicClassify('feat(serve): add tool\n\nThis changes how the MCP\n' + '-'.repeat(72) + '\nNotes.');
    expect(performance.now() - start).toBeLessThan(BOUND_MS);
  });

  const phrase = 'rename verdict in evidence JSON field key in the json output --json flag exit 2 mcp tool response body --a--a rename--- a-- ';
  it.each([
    ['--a--a… (99,000 chars)', '--a'.repeat(33000)],
    ['rename---… (99,000 chars)', 'rename---'.repeat(11000)],
    ['a--… (99,000 chars)', 'a--'.repeat(33000)],
    ['rename---… then a flag and JSON', 'rename---'.repeat(11000) + ' --x flag json'],
    ['--a--a… then a verb and an option', '--a'.repeat(33000) + ' rename option --x'],
    ['git exits 1… (99,000 chars)', 'git exits 1 '.repeat(8250)],
    ['exit 1 (git… (99,000 chars)', 'exit 1 (git\n'.repeat(8250)],
    ['* feat!: x… (99,000 chars)', '* feat!: x\n'.repeat(9000)],
    ['```… (99,000 chars)', '```\n'.repeat(24750)],
    ['``` then 11,000 feat!: lines (99,000 chars)', 'docs: x\n\n```\n' + 'feat!: x\n'.repeat(11000)],
    ['~~~~ and ~~~ lines… (99,000 chars)', 'docs: x\n\n' + '~~~~\n~~~\nfeat!: x\n'.repeat(5500)],
    ['a 99,000-character run of backticks', 'docs: x\n\n' + '`'.repeat(99000)],
    ['option --a then 99,000 dashes', 'fix: option --a' + '-'.repeat(99000)],
    ['--a to --b then 99,000 dashes', 'fix: --a to --b' + '-'.repeat(99000)],
    ['exported ` then 99,000 exclamation marks', 'fix: exported `' + '!'.repeat(99000)],
    ['exported `a… (99,000 chars)', 'exported `a '.repeat(8250)],
    ['exit code a a a… (99,000 chars)', 'exit code a a a a '.repeat(5500)],
    ['a 65,536-character body (the GitHub PR-body cap)', ('feat: x\n\n' + phrase.repeat(Math.ceil(65536 / phrase.length))).slice(0, 65536)],
  ])(`classifies %s in under ${BOUND_MS} ms`, (_name, input) => {
    heuristicClassify('warm up the regex engine');
    const start = performance.now();
    heuristicClassify(input);
    expect(performance.now() - start).toBeLessThan(BOUND_MS);
  });
});

describe('formatChangeClassification export boundary', () => {
  it('is exported as a function', () => {
    expect(typeof formatChangeClassification).toBe('function');
  });

  it('returns a markdown string with required sections', () => {
    const classification: ChangeClassification = {
      id: 'test-1',
      subjectType: 'PR',
      subjectReference: 'PR-42',
      subjectSummary: 'Add new auth middleware',
      changeClass: 'CROSS_CUTTING',
      affectedSystems: ['auth-service', 'api-gateway'],
      affectedCount: 2,
      policyViolations: [],
      governanceStatus: 'CLEAR',
      temporalAnalysisId: null,
      recommendation: 'ESCALATE',
      mitigations: [],
      rationale: 'Cross-cutting change requires architecture review.',
      projectId: null,
      createdAt: '2026-01-01T00:00:00Z',
    };
    const output = formatChangeClassification(classification);
    expect(typeof output).toBe('string');
    expect(output).toContain('CROSS_CUTTING');
    expect(output).toContain('ESCALATE');
    expect(output).toContain('auth-service');
  });
});

describe('determineRecommendation', () => {
  it('returns REJECT for VIOLATION status', () => {
    expect(determineRecommendation('SURFACE', 'VIOLATION', false)).toBe('REJECT');
  });

  it('returns ESCALATE for NEEDS_REVIEW status', () => {
    expect(determineRecommendation('LOCAL', 'NEEDS_REVIEW', false)).toBe('ESCALATE');
  });

  it('returns ESCALATE for CROSS_CUTTING without mitigations', () => {
    expect(determineRecommendation('CROSS_CUTTING', 'CLEAR', false)).toBe('ESCALATE');
  });

  it('returns APPROVE_WITH_MITIGATIONS for CROSS_CUTTING with mitigations', () => {
    expect(determineRecommendation('CROSS_CUTTING', 'CLEAR', true)).toBe('APPROVE_WITH_MITIGATIONS');
  });

  it('returns APPROVE for SURFACE with CLEAR status', () => {
    expect(determineRecommendation('SURFACE', 'CLEAR', false)).toBe('APPROVE');
  });

  it('returns APPROVE_WITH_MITIGATIONS when mitigations required', () => {
    expect(determineRecommendation('LOCAL', 'CLEAR', true)).toBe('APPROVE_WITH_MITIGATIONS');
  });
});
