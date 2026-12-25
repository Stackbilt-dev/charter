import { describe, it, expect } from 'vitest';
import { classifyElement, buildMigrationPlan } from '../content-classifier';
import type { TriggerMap } from '../content-classifier';
import type { MarkdownElement, MarkdownSection } from '../markdown-parser';
import { parseMarkdownSections } from '../markdown-parser';

const triggerMap: TriggerMap = {
  'frontend.adf': ['react', 'css', 'ui'],
  'backend.adf': ['api', 'node', 'db'],
};

function rule(content: string, strength: 'imperative' | 'advisory' | 'neutral' = 'neutral'): MarkdownElement {
  return { type: 'rule', content, strength };
}

function prose(content: string): MarkdownElement {
  return { type: 'prose', content };
}

describe('classifyElement', () => {
  describe('heading-based routing (no triggerMap)', () => {
    it('routes to frontend.adf when heading mentions UI', () => {
      const result = classifyElement(rule('Use PascalCase'), 'UI Components');
      expect(result.targetModule).toBe('frontend.adf');
    });

    it('routes to backend.adf when heading mentions API', () => {
      const result = classifyElement(rule('Validate inputs'), 'API Endpoints');
      expect(result.targetModule).toBe('backend.adf');
    });

    it('routes verification headings to qa.adf', () => {
      const result = classifyElement(rule('Run contract tests before release'), 'Verification');
      expect(result.targetModule).toBe('qa.adf');
    });

    it('routes to core.adf for generic headings', () => {
      const result = classifyElement(rule('Use conventional commits'), 'Conventions');
      expect(result.targetModule).toBe('core.adf');
    });
  });

  describe('content-based fallback routing (with triggerMap)', () => {
    it('routes React content under generic heading to frontend.adf', () => {
      const result = classifyElement(rule('React components use PascalCase.tsx'), 'Conventions', triggerMap);
      expect(result.targetModule).toBe('frontend.adf');
    });

    it('routes API content under generic heading to backend.adf', () => {
      const result = classifyElement(rule('All API routes require auth middleware'), 'Stack', triggerMap);
      expect(result.targetModule).toBe('backend.adf');
    });

    it('routes DB content under generic heading to backend.adf', () => {
      const result = classifyElement(rule('Run DB migrations before deploy'), 'General', triggerMap);
      expect(result.targetModule).toBe('backend.adf');
    });

    it('routes CSS content to frontend.adf', () => {
      const result = classifyElement(rule('Use CSS modules for scoped styles'), 'Stack', triggerMap);
      expect(result.targetModule).toBe('frontend.adf');
    });

    it('chooses the module with the strongest trigger match instead of first match', () => {
      const qaTriggerMap: TriggerMap = {
        'infra.adf': ['ci', 'pipeline', 'artifact'],
        'qa.adf': ['test', 'playwright', 'evidence', 'auditability'],
      };
      const result = classifyElement(
        rule('Playwright test evidence is uploaded from the CI pipeline for auditability'),
        'Checklist',
        qaTriggerMap,
      );
      expect(result.targetModule).toBe('qa.adf');
    });

    it('stays on core.adf when no trigger keyword matches', () => {
      const result = classifyElement(rule('Use conventional commits'), 'Conventions', triggerMap);
      expect(result.targetModule).toBe('core.adf');
    });

    it('does not override heading-based routing when heading already matches', () => {
      const result = classifyElement(rule('Validate API inputs'), 'UI Components', triggerMap);
      expect(result.targetModule).toBe('frontend.adf');
    });
  });

  describe('STAY patterns', () => {
    it('marks WSL-specific content as STAY', () => {
      const result = classifyElement(rule('Configure credential.helper for WSL'), 'Environment');
      expect(result.decision).toBe('STAY');
    });
  });

  describe('classification decisions', () => {
    it('classifies imperative rules as load-bearing CONSTRAINTS', () => {
      const result = classifyElement(rule('NEVER commit secrets', 'imperative'), 'General', triggerMap);
      expect(result.decision).toBe('MIGRATE');
      expect(result.targetSection).toBe('CONSTRAINTS');
      expect(result.weight).toBe('load-bearing');
    });

    it('classifies advisory rules as ADVISORY', () => {
      const result = classifyElement(rule('Prefer TypeScript', 'advisory'), 'General', triggerMap);
      expect(result.decision).toBe('MIGRATE');
      expect(result.targetSection).toBe('ADVISORY');
      expect(result.weight).toBe('advisory');
    });

    it('classifies prose as CONTEXT', () => {
      const result = classifyElement(prose('The system architecture uses layers'), 'Overview');
      expect(result.decision).toBe('MIGRATE');
      expect(result.targetSection).toBe('CONTEXT');
    });
  });
});

describe('buildMigrationPlan', () => {
  it('routes items using triggerMap when provided (separate headings)', () => {
    // Use separate headings to test per-element routing without sibling coherence
    const sections: MarkdownSection[] = [
      { heading: 'Frontend', elements: [rule('React components use PascalCase')] },
      { heading: 'Backend', elements: [rule('API routes use kebab-case')] },
      { heading: 'General', elements: [rule('Use conventional commits')] },
    ];

    const plan = buildMigrationPlan(sections, undefined, triggerMap);

    const frontendItems = plan.migrateItems.filter(i => i.classification.targetModule === 'frontend.adf');
    const backendItems = plan.migrateItems.filter(i => i.classification.targetModule === 'backend.adf');
    const coreItems = plan.migrateItems.filter(i => i.classification.targetModule === 'core.adf');

    expect(frontendItems).toHaveLength(1);
    expect(frontendItems[0].element.content).toContain('React');

    expect(backendItems).toHaveLength(1);
    expect(backendItems[0].element.content).toContain('API');

    expect(coreItems).toHaveLength(1);
    expect(coreItems[0].element.content).toContain('conventional commits');
  });

  it('works without triggerMap (backward compatible)', () => {
    const sections: MarkdownSection[] = [
      {
        heading: 'Conventions',
        elements: [rule('React components use PascalCase')],
      },
    ];

    const plan = buildMigrationPlan(sections);
    expect(plan.migrateItems[0].classification.targetModule).toBe('core.adf');
  });
});

// ============================================================================
// Meta-comment filtering (#51d)
// ============================================================================

describe('meta-comment filtering', () => {
  it('marks "This file is managed by Charter" as STAY', () => {
    const result = classifyElement(prose('This file is managed by Charter.'), 'General');
    expect(result.decision).toBe('STAY');
    expect(result.reason).toContain('Meta-comment');
  });

  it('marks "auto-generated by charter" as STAY', () => {
    const result = classifyElement(prose('Auto-generated by Charter during bootstrap.'), 'General');
    expect(result.decision).toBe('STAY');
  });

  it('marks "rules live in .ai/" as STAY', () => {
    const result = classifyElement(prose('All rules live in .ai/ modules.'), 'General');
    expect(result.decision).toBe('STAY');
  });

  it('marks "Pre-Charter" blockquotes as STAY', () => {
    const result = classifyElement(prose('Pre-Charter. When stackbiltcharter is bootstrapped, this content will be migrated.'), 'General');
    expect(result.decision).toBe('STAY');
  });

  it('does not mark regular prose as meta-comment', () => {
    const result = classifyElement(prose('The architecture uses a modular layer system.'), 'General');
    expect(result.decision).toBe('MIGRATE');
  });
});

// ============================================================================
// Heading-level STAY — operational/session-protocol headings (#198)
// ============================================================================

describe('heading-level STAY for operational headings (#198)', () => {
  it('returns STAY for imperative items under "Session Registration"', () => {
    const result = classifyElement(rule('ALWAYS run: stackd register', 'imperative'), 'Session Registration');
    expect(result.decision).toBe('STAY');
    expect(result.reason).toContain('Operational');
  });

  it('returns STAY for items under "Session Protocol"', () => {
    const result = classifyElement(rule('Submit the job via stackd submit', 'neutral'), 'Session Protocol');
    expect(result.decision).toBe('STAY');
  });

  it('returns STAY for items under "AEGIS Task Provenance"', () => {
    const result = classifyElement(prose('Record provenance in AEGIS.'), 'AEGIS Task Provenance');
    expect(result.decision).toBe('STAY');
  });

  it('returns STAY for items under "Receipt" heading', () => {
    const result = classifyElement(prose('Attach stackd receipt to PR.'), 'Receipt');
    expect(result.decision).toBe('STAY');
  });

  it('does NOT suppress migration for regular domain headings', () => {
    const result = classifyElement(rule('NEVER commit secrets', 'imperative'), 'API Endpoints', triggerMap);
    expect(result.decision).toBe('MIGRATE');
  });
});

// ============================================================================
// Table-block classification (#51a)
// ============================================================================

describe('table-block classification', () => {
  it('classifies table-block as CONTEXT advisory', () => {
    const el: MarkdownElement = {
      type: 'table-block' as MarkdownElement['type'],
      content: '| Method | Path | Purpose |\n|--------|------|------|\n| GET | /api/users | List users |',
    };
    const result = classifyElement(el, 'Endpoints');
    expect(result.decision).toBe('MIGRATE');
    expect(result.targetSection).toBe('CONTEXT');
    expect(result.weight).toBe('advisory');
  });
});

// ============================================================================
// Sibling coherence (#51c)
// ============================================================================

describe('sibling coherence', () => {
  it('re-routes minority-module items to match the majority under the same heading', () => {
    const sections: MarkdownSection[] = [
      {
        heading: 'Constraints',
        elements: [
          rule('TypeScript strict mode enabled'),
          rule('Vitest for all testing'),
          rule('Astronomy Engine API for calculations'),
          // The last one might content-route to backend.adf due to "API"
        ],
      },
    ];

    const plan = buildMigrationPlan(sections, undefined, triggerMap);
    const modules = plan.migrateItems.map(i => i.classification.targetModule);
    // All should be the same module (sibling coherence)
    const unique = [...new Set(modules)];
    expect(unique).toHaveLength(1);
  });
});

// ============================================================================
// QA phrase override routing (#44, #45)
// ============================================================================

describe('QA phrase override routing', () => {
  const mixedTriggerMap: TriggerMap = {
    'infra.adf': ['ci', 'pipeline', 'artifact', 'deploy'],
    'backend.adf': ['api', 'database', 'migration'],
    'qa.adf': ['test', 'smoke', 'contract', 'evidence'],
  };

  it('routes "smoke test" bullet to qa.adf even when infra keywords dominate (#44)', () => {
    // "ci pipeline artifact" would win on raw keyword count vs single "smoke test"
    const result = classifyElement(
      rule('Run smoke tests against the CI pipeline artifact before promoting'),
      'Checklist',
      mixedTriggerMap,
    );
    expect(result.targetModule).toBe('qa.adf');
    expect(result.routingTrace?.phraseOverride).toBe('qa.adf');
  });

  it('routes "contract test" bullet to qa.adf even when backend keywords coexist (#45)', () => {
    // "api", "database", "migration" would score 3 for backend vs 1 "contract" for qa
    const result = classifyElement(
      rule('Run contract tests for all API and database migration endpoints'),
      'Release',
      mixedTriggerMap,
    );
    expect(result.targetModule).toBe('qa.adf');
    expect(result.routingTrace?.phraseOverride).toBe('qa.adf');
  });

  it('routes "schema compat" bullet to qa.adf', () => {
    const result = classifyElement(
      rule('Verify schema compat before every deploy'),
      'Checklist',
      mixedTriggerMap,
    );
    expect(result.targetModule).toBe('qa.adf');
  });

  it('routes "approval gate" bullet to qa.adf', () => {
    const result = classifyElement(
      rule('All deploys must pass the approval gate'),
      'Checklist',
      mixedTriggerMap,
    );
    expect(result.targetModule).toBe('qa.adf');
  });

  it('does NOT fire phrase override when qa.adf is absent from triggerMap', () => {
    // Without qa.adf in the map, phrase override cannot fire — falls through to keyword scoring
    const infraOnly: TriggerMap = {
      'infra.adf': ['ci', 'pipeline', 'artifact'],
    };
    const result = classifyElement(
      rule('Run smoke tests against the CI pipeline artifact'),
      'Checklist',
      infraOnly,
    );
    // Falls back to keyword scoring: ci+pipeline+artifact → infra.adf wins
    expect(result.targetModule).toBe('infra.adf');
    expect(result.routingTrace?.phraseOverride).toBeUndefined();
  });
});

// ============================================================================
// Routing trace observability (#46)
// ============================================================================

describe('routing trace (#46)', () => {
  const traceMap: TriggerMap = {
    'frontend.adf': ['react', 'css', 'ui'],
    'backend.adf': ['api', 'node', 'db'],
    'qa.adf': ['test', 'smoke', 'contract'],
  };

  it('attaches routingTrace when content-based routing fires', () => {
    const result = classifyElement(
      rule('React components use PascalCase'),
      'Conventions',
      traceMap,
    );
    expect(result.routingTrace).toBeDefined();
    expect(result.routingTrace?.headingModule).toBe('core.adf');
    expect(result.routingTrace?.candidateScores).toBeDefined();
    expect(result.routingTrace?.candidateScores['frontend.adf']).toBeGreaterThan(0);
  });

  it('populates phraseOverride when a QA phrase pattern matches', () => {
    const result = classifyElement(
      rule('Run smoke tests against staging before release'),
      'Checklist',
      traceMap,
    );
    expect(result.routingTrace?.phraseOverride).toBe('qa.adf');
    expect(result.routingTrace?.candidateScores['qa.adf']).toBe(Infinity);
  });

  it('candidateScores contains an entry for every module in the triggerMap', () => {
    const result = classifyElement(
      rule('Use React for all UI components'),
      'General',
      traceMap,
    );
    expect(result.routingTrace).toBeDefined();
    const scores = result.routingTrace!.candidateScores;
    expect('frontend.adf' in scores).toBe(true);
    expect('backend.adf' in scores).toBe(true);
    expect('qa.adf' in scores).toBe(true);
  });

  it('attaches routingTrace even when heading-based routing resolves without fallback (#88)', () => {
    // Heading "UI Components" resolves to frontend.adf directly — content routing still
    // runs for override checks (#88), so routingTrace is always populated when triggerMap
    // is provided.
    const result = classifyElement(rule('Use PascalCase'), 'UI Components', traceMap);
    expect(result.routingTrace).toBeDefined();
    expect(result.routingTrace!.headingModule).toBe('frontend.adf');
  });
});

// ============================================================================
// Heading keyword in the routing trace (#239)
// ============================================================================

describe('routing trace headingKeyword (#239)', () => {
  it('records the heading word that matched, without a triggerMap', () => {
    const result = classifyElement(rule('Deploy from main only'), 'Deployment');
    expect(result.targetModule).toBe('infra.adf');
    expect(result.routingTrace).toBeDefined();
    expect(result.routingTrace!.headingModule).toBe('infra.adf');
    expect(result.routingTrace!.headingKeyword).toBe('deployment');
    expect(result.routingTrace!.candidateScores).toEqual({});
  });

  it('records the keyword alongside triggerMap scores', () => {
    const result = classifyElement(rule('Use PascalCase'), 'React components', triggerMap);
    expect(result.routingTrace!.headingModule).toBe('frontend.adf');
    expect(result.routingTrace!.headingKeyword).toBe('react');
    expect('frontend.adf' in result.routingTrace!.candidateScores).toBe(true);
  });

  it('records the matched text of a multi-word route', () => {
    const result = classifyElement(rule('Use the tokens'), 'Design System');
    expect(result.routingTrace!.headingKeyword).toBe('design system');
  });

  it('leaves headingKeyword undefined for the core.adf fallback', () => {
    const result = classifyElement(rule('Use conventional commits'), 'Conventions');
    expect(result.routingTrace!.headingModule).toBe('core.adf');
    expect(result.routingTrace!.headingKeyword).toBeUndefined();
  });

  it('records the match of a custom heading route', () => {
    const result = classifyElement(rule('Use Terraform'), 'Infra Setup', undefined, {
      headingRoutes: [{ pattern: /\binfra\b/, module: 'infra.adf' }],
    });
    expect(result.routingTrace!.headingModule).toBe('infra.adf');
    expect(result.routingTrace!.headingKeyword).toBe('infra');
  });

  it('carries the keyword through buildMigrationPlan', () => {
    const sections: MarkdownSection[] = [
      { heading: 'CI pipeline', elements: [rule('Run lint in CI')] },
    ];
    const plan = buildMigrationPlan(sections);
    expect(plan.migrateItems[0].classification.routingTrace?.headingKeyword).toBe('ci');
  });
});

// ============================================================================
// The steps of a numbered list stay together, in order
// ============================================================================

describe('buildMigrationPlan — numbered steps stay together', () => {
  const WORKFLOW = [
    '## Translations',
    '',
    'Workflow for changing translations:',
    '',
    '1. Check out `l10n_master` and pull.',
    '2. Edit the locale JSON files; keep placeholders intact.',
    '3. Upload each edited language.',
    '   - `--preserve-hierarchy` is required.',
    '4. Sync back with `crowdin download`.',
    '5. Check `git diff`: the edited files should match your edits exactly.',
    '',
  ].join('\n');

  it('the parser keeps each step\'s number, apart from its text', () => {
    const [section] = parseMarkdownSections(WORKFLOW);
    const steps = section.elements.filter(e => e.ordinal !== undefined);
    expect(steps.map(e => e.ordinal)).toEqual([1, 2, 3, 4, 5]);
    expect(steps[0].content).toBe('Check out `l10n_master` and pull.');
    expect(section.elements.find(e => e.content.includes('--preserve-hierarchy'))?.ordinal).toBeUndefined();
  });

  it('a step that says "should" is not moved to ADVISORY away from its list', () => {
    const [section] = parseMarkdownSections(WORKFLOW);
    // Classified alone, the last step is advisory and the first four are not.
    const alone = section.elements.filter(e => e.ordinal !== undefined).map(e => classifyElement(e, section.heading).targetSection);
    expect(new Set(alone).size).toBeGreaterThan(1);

    const plan = buildMigrationPlan([section]);
    const rules = plan.migrateItems.filter(i => i.element.type === 'rule');
    expect(rules.map(i => i.element.ordinal ?? 'sub')).toEqual([1, 2, 3, 'sub', 4, 5]);
    expect(new Set(rules.map(i => i.classification.targetSection)).size).toBe(1);
    expect(new Set(rules.map(i => i.classification.targetModule)).size).toBe(1);
    expect(rules[rules.length - 1].classification.reason).toContain('kept with its numbered list');
  });

  it('a must-step is never demoted: the list goes where it goes, load-bearing', () => {
    const [section] = parseMarkdownSections('## Release\n\n1. You should update the changelog.\n2. You should tag the commit.\n3. NEVER publish from a dirty tree.\n');
    const plan = buildMigrationPlan([section]);
    expect(plan.migrateItems.map(i => i.classification.targetSection)).toEqual(['CONSTRAINTS', 'CONSTRAINTS', 'CONSTRAINTS']);
    expect(plan.migrateItems.every(i => i.classification.weight === 'load-bearing')).toBe(true);
  });

  it('two lists under one heading are two procedures, and plain bullets are left as classified', () => {
    const [section] = parseMarkdownSections('## Notes\n\n1. You should lint.\n2. You should test.\n\n1. ALWAYS sign tags.\n2. Push the tag.\n\n- Prefer small commits.\n');
    const plan = buildMigrationPlan([section]);
    expect(plan.migrateItems.map(i => i.classification.targetSection)).toEqual(['ADVISORY', 'ADVISORY', 'CONSTRAINTS', 'CONSTRAINTS', 'ADVISORY']);
  });

  it('a NEVER bullet under a step is never demoted, even when every step is advisory', () => {
    const [section] = parseMarkdownSections('## Review\n\n1. Prefer small PRs.\n   - NEVER force-push to main\n2. You should ask for review.\n');
    const plan = buildMigrationPlan([section]);
    const never = plan.migrateItems.find(i => i.element.content.startsWith('NEVER'))!;
    expect(never.classification).toMatchObject({ targetSection: 'CONSTRAINTS', weight: 'load-bearing' });
    // And the list stays together, with it.
    expect(new Set(plan.migrateItems.map(i => i.classification.targetSection))).toEqual(new Set(['CONSTRAINTS']));
  });

  it('a list numbered "1. 1. 1." is one list', () => {
    const [section] = parseMarkdownSections('## Lazy\n\n1. First do A.\n1. Then you should do B.\n1. NEVER do C.\n');
    const plan = buildMigrationPlan([section]);
    expect(plan.migrateItems.map(i => i.classification.targetSection)).toEqual(['CONSTRAINTS', 'CONSTRAINTS', 'CONSTRAINTS']);
    expect(plan.migrateItems.every(i => i.classification.weight === 'load-bearing')).toBe(true);
  });

  it('bullets under the last step stay with the list; a bullet at the list\'s own level does not', () => {
    const [section] = parseMarkdownSections('## Review\n\n1. Prefer small PRs.\n2. You should ask for review.\n   - NEVER force-push to main\n   - You should rebase first.\n- Prefer short titles.\n');
    expect(section.elements.map(e => e.indent ?? 0)).toEqual([0, 0, 3, 3, 0]);
    const plan = buildMigrationPlan([section]);
    const under = plan.migrateItems.slice(0, 4);
    expect(under.map(i => i.classification.targetSection)).toEqual(['CONSTRAINTS', 'CONSTRAINTS', 'CONSTRAINTS', 'CONSTRAINTS']);
    expect(under.every(i => i.classification.weight === 'load-bearing')).toBe(true);
    expect(plan.migrateItems[4].classification).toMatchObject({ targetSection: 'ADVISORY', weight: 'advisory' });
    expect(plan.migrateItems[4].classification.reason).not.toContain('kept with its numbered list');
  });

  describe('with a trigger map', () => {
    // As bootstrap builds it for the backend preset: core.adf is loaded for every task, backend.adf on demand.
    const triggers = { 'backend.adf': ['API', 'Node', 'DB'] };
    const modules = (markdown: string) => {
      const plan = buildMigrationPlan(parseMarkdownSections(markdown), undefined, triggers);
      return plan.migrateItems.map(i => i.classification.targetModule);
    };

    it('a must that would be in core.adf alone keeps the list in core.adf, whatever the first step says', () => {
      const md = '## Before a release\n\n1. Update the Node version in the readme\n2. Ask a teammate for review\n3. NEVER publish from a dirty tree\n4. Tag the commit\n';
      const [section] = parseMarkdownSections(md);
      // Alone, the first step goes to backend.adf and the must to core.adf.
      expect(section.elements.map(e => classifyElement(e, section.heading, triggers).targetModule)).toEqual(['backend.adf', 'core.adf', 'core.adf', 'core.adf']);
      expect(modules(md)).toEqual(['core.adf', 'core.adf', 'core.adf', 'core.adf']);
    });

    it('a must in a bullet under a step does the same', () => {
      expect(modules('## Steps\n\n1. Bump the Node version.\n   - NEVER publish from a dirty tree\n2. Restart the API.\n3. Migrate the DB.\n'))
        .toEqual(['core.adf', 'core.adf', 'core.adf', 'core.adf']);
    });

    it('without such a must the list goes where most steps go, and to core.adf on a tie', () => {
      expect(modules('## Steps\n\n1. Bump the Node version.\n2. Restart the API.\n3. Tell the team.\n')).toEqual(['backend.adf', 'backend.adf', 'backend.adf']);
      expect(modules('## Steps\n\n1. Tell the team.\n2. Bump the Node version.\n3. Restart the API.\n')).toEqual(['backend.adf', 'backend.adf', 'backend.adf']);
      expect(modules('## Steps\n\n1. Bump the Node version.\n2. Tell the team.\n')).toEqual(['core.adf', 'core.adf']);
    });

    it('the bullets after a list do not take its must out of core.adf', () => {
      // The list has no must and goes to backend.adf; the NEVER bullet under the same heading is in core.adf alone.
      expect(modules('## Steps\n\n1. Update the Node version.\n2. Restart the API.\n3. Tell the team.\n\n- NEVER publish from a dirty tree\n- Keep notes short\n'))
        .toEqual(['core.adf', 'core.adf', 'core.adf', 'core.adf', 'core.adf']);
      // The list has the must and is in core.adf; three bullets after it are backend.adf alone.
      expect(modules('## Steps\n\n1. Tell the team.\n2. NEVER publish from a dirty tree\n\n- Restart the API\n- Check the Node version\n- Check the DB\n'))
        .toEqual(['core.adf', 'core.adf', 'core.adf', 'core.adf', 'core.adf']);
    });

    it('a heading without a list: a must in core.adf keeps its siblings there; without one the majority decides, as before', () => {
      expect(modules('## Notes\n\n- NEVER publish from a dirty tree\n- Restart the API\n- Check the Node version\n- Check the DB\n')).toEqual(['core.adf', 'core.adf', 'core.adf', 'core.adf']);
      expect(modules('## Notes\n\n- Keep notes short\n- Restart the API\n- Check the Node version\n- Check the DB\n')).toEqual(['backend.adf', 'backend.adf', 'backend.adf', 'backend.adf']);
      // A must that is on demand alone does not pull the heading to core.adf.
      expect(modules('## Notes\n\n- NEVER restart the API by hand\n- Check the Node version\n- Keep notes short\n')).toEqual(['backend.adf', 'backend.adf', 'backend.adf']);
    });

    it('a must that is on demand alone goes with the list', () => {
      expect(modules('## Steps\n\n1. NEVER restart the API by hand.\n2. Tell the team.\n3. Tag the commit.\n')).toEqual(['core.adf', 'core.adf', 'core.adf']);
    });
  });

  it('two lists that both start at 1, with prose or a bullet between them, stay two lists', () => {
    for (const between of ['Some prose in between.', '- an unrelated bullet']) {
      const [section] = parseMarkdownSections(`## Two\n\n1. Prefer small PRs.\n\n${between}\n\n1. NEVER force-push to main.\n`);
      const plan = buildMigrationPlan([section]);
      const first = plan.migrateItems.find(i => i.element.content.startsWith('Prefer'))!;
      expect(first.classification.weight, between).not.toBe('load-bearing');
      expect(first.classification.reason, between).not.toContain('kept with its numbered list');
    }
  });
});
