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
    expect(result.signals).toContain('Contract pattern: rename/remove/change + JSON');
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
    ['remove riskOffenders key from validate output', 'field/key/property in JSON, output or response'],
    ['drop verdict property in evidence JSON', 'field/key/property in JSON, output or response'],
    ['rename verdict output field to status', 'rename/remove/change + output field'],
    ['evidence JSON: drop verdict', 'rename/remove/change + JSON'],
    ['renamed verdict to status in evidence json', 'rename/remove/change + JSON'],
    ['Fix(CLI): Rename Verdict To Status In ADF Evidence Json', 'rename/remove/change + JSON'],
    ['change JSON keys of audit report', 'JSON field/key/property/schema/output'],
    // output format
    ['fix: --format json emits a trailing banner', '--format json / --json'],
    ['fix: --format=json prints two documents', '--format json / --json'],
    ['change output format of charter audit', 'output format'],
    ['switch validate to machine-readable output', 'output format'],
    // exit codes
    ['fix(validate): return exit code 1 on warnings', 'exit/status code'],
    ['fix(cli): renaming exit codes', 'exit/status code'],
    ['fix: set process.exitCode to 2 on violations', 'exit/status code'],
    ['fix: exits non-zero when config is missing', 'exit with a code'],
    ['doctor exits with code 1 on warnings', 'exit with a code'],
    ['fix: correct HTTP status code for missing tenant', 'exit/status code'],
    // CLI flags and commands
    ['remove the --json flag', 'rename/remove/change + CLI flag'],
    ['rename `--ci` flag', 'rename/remove/change + CLI flag'],
    ['rename CLI option to config-dir', 'rename/remove/change + CLI flag'],
    ['rename adf evidence subcommand', 'rename/remove/change + CLI command'],
    // MCP tools and API responses
    ['rename getProjectContext MCP tool', 'rename/remove/change + MCP tool'],
    ['fix(serve): MCP getProjectState response omits measured', 'MCP tool output'],
    ['trim response payload of /evidence', 'API response shape'],
    // exported symbols
    ['refactor: rename exported type ChangeClass', 'rename/remove/change + exported symbol'],
    ['chore: remove public function parseLegacy', 'rename/remove/change + exported symbol'],
    // explicit breaking markers
    ['feat(cli)!: rename --ci to --check', 'conventional-commit breaking marker (type!:)'],
    ['refactor!: drop node 18 support', 'conventional-commit breaking marker (type!:)'],
    ['FEAT(CLI)!: Drop Legacy Output', 'conventional-commit breaking marker (type!:)'],
    ['feat: new evidence layout\n\nBREAKING CHANGE: verdict is now status', 'BREAKING CHANGE'],
    ['feat: drop verdict\n\nBREAKING-CHANGE: verdict removed', 'BREAKING CHANGE'],
  ])('classifies %j as CROSS_CUTTING via %s', (subject, label) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.signals).toContain(`Contract pattern: ${label}`);
  });

  it('reports HIGH confidence when several contract patterns match', () => {
    const result = heuristicClassify('remove riskOffenders key from validate --format json output');
    expect(result.suggestedClass).toBe('CROSS_CUTTING');
    expect(result.confidence).toBe('HIGH');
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
  ])('leaves %j as %s (no contract pattern)', (subject, expected) => {
    const result = heuristicClassify(subject);
    expect(result.suggestedClass).toBe(expected);
    expect(result.signals.some(s => s.startsWith('Contract pattern:'))).toBe(false);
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
