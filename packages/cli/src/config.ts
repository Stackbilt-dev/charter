/**
 * .charter/ Config Loader
 *
 * Loads governance configuration from the .charter/ directory.
 * Config format is kept simple for v0.1 — YAML support comes later.
 * For now, we use JSON config files.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Pattern } from '@stackbilt/types';
import type { LocBudgetRule } from '@stackbilt/adf';

// ============================================================================
// Config Types
// ============================================================================

export interface CharterConfig {
  /** Project name */
  project: string;
  /** Version of config schema */
  version: string;

  /** Git validation settings */
  git: {
    /** Require Governed-By trailers on high-risk commits */
    requireTrailers: boolean;
    /** Risk level threshold for requiring trailers: LOW, MEDIUM, HIGH */
    trailerThreshold: 'LOW' | 'MEDIUM' | 'HIGH';
  };

  /** Drift scanning settings */
  drift: {
    /** Enable drift scanning */
    enabled: boolean;
    /** Minimum drift score to pass (0.0-1.0) */
    minScore: number;
    /** File glob patterns to include */
    include: string[];
    /** File glob patterns to exclude */
    exclude: string[];
  };

  /** Validation settings */
  validation: {
    /** Citation strictness: FAIL/STRICT, WARN, PERMISSIVE */
    citationStrictness: 'FAIL' | 'STRICT' | 'WARN' | 'PERMISSIVE';
  };

  /** CI behavior */
  ci: {
    /** Fail CI on WARN (default: only fail on FAIL) */
    failOnWarn: boolean;
    /** Post PR comments (requires GitHub token) */
    postComments: boolean;
  };

  /** Audit scoring behavior */
  audit: {
    policyCoverage: {
      enabled: boolean;
      requiredSections: Array<{
        id: string;
        title: string;
        match: string[];
      }>;
    };
  };

  /**
   * Local telemetry (`.charter/telemetry/events.ndjson`). `keepUnmatchedKeywords: true` records every
   * task word as typed, which `charter adf suggest` needs to find missing triggers. Off by default, when only
   * the matched triggers are recorded: the words can be a password or a name (#507). Read by `keepsUnmatchedKeywords` in telemetry.ts.
   */
  telemetry?: {
    keepUnmatchedKeywords?: boolean;
  };

  /**
   * Ontology / typed-data-access policy settings.
   * Used by `charter validate --policy typed-data-access` to load a data
   * registry file that declares canonical business concepts, sensitivity
   * tiers, and aliases. See Stackbilt-dev/charter#69.
   */
  ontology?: {
    /**
     * Path to a data-registry YAML file. Absolute, or relative to the
     * .charter/ config directory. When unset, defaults to
     * `.charter/data-registry.yaml`.
     */
    registry?: string;
    /**
     * Alias tokens to suppress from violation reporting in this repo.
     * Useful when a generic alias (e.g., `token`, `key`, `usage`) collides
     * with common programming vocabulary in this codebase. Each entry is
     * matched against normalized tokens (lowercased, underscores removed).
     *
     * Does not affect canonical name matching — only silences the specific
     * alias-form collision. Prefer fixing the registry upstream when the
     * alias is globally noisy; use this list for repo-local overrides.
     */
    ignoreAliases?: string[];
  };

  /**
   * Per-path source LOC budgets. Catches god-object drift across runtime
   * source files beyond the single ADF `entry_loc` metric (see #186).
   *
   * Entirely opt-in: when this block is absent, Charter enforces no source
   * LOC budgets and `charter doctor` only emits a soft, non-blocking
   * informational nudge that no runtime LOC coverage is configured.
   */
  locBudgets?: {
    /** Master switch. Defaults to true when the block is present. */
    enabled?: boolean;
    /** Default warn ceiling applied to rules that omit their own `warn`. */
    defaultWarn?: number;
    /** Default fail ceiling applied to rules that omit their own `fail`. */
    defaultFail?: number;
    /** Ordered budget rules; the first pattern that matches a file applies. */
    paths?: LocBudgetRule[];
  };

  /**
   * Ecosystem packages that participate in Charter's orchestration (#90).
   *
   * Keys are npm package names. Each entry opts the package in and carries
   * its project-specific config (validated at runtime by the package's own
   * CharterPackageDescriptor.configSchema — Charter does not know the shape).
   *
   * Example:
   * ```json
   * {
   *   "packages": {
   *     "@stackbilt/llm-providers": {
   *       "enabled": true,
   *       "config": { "primary": "cloudflare", "fallback": ["groq"] }
   *     }
   *   }
   * }
   * ```
   */
  packages?: Record<string, { enabled: boolean; config?: unknown }>;

  /** `charter score` settings (#497). */
  score?: {
    /** The score `charter score --ci` requires, 0-100. `--min` overrides it; default 60. */
    minimum?: number;
  };
}

const DEFAULT_CONFIG: CharterConfig = {
  project: 'my-project',
  version: '0.1',
  git: {
    requireTrailers: true,
    trailerThreshold: 'HIGH',
  },
  drift: {
    enabled: true,
    minScore: 0.7,
    include: ['**/*.ts', '**/*.js', '**/*.tsx', '**/*.jsx'],
    exclude: ['node_modules/**', 'dist/**', '.git/**', 'coverage/**'],
  },
  validation: {
    citationStrictness: 'FAIL',
  },
  ci: {
    failOnWarn: false,
    postComments: false,
  },
  audit: {
    policyCoverage: {
      enabled: true,
      requiredSections: [
        {
          id: 'commit_trailers',
          title: 'Commit Trailers',
          match: ['commit trailers', 'governed-by', 'resolves-request'],
        },
        {
          id: 'change_classification',
          title: 'Change Classification',
          match: ['change classification', 'surface', 'local', 'cross_cutting'],
        },
        {
          id: 'exception_path',
          title: 'Exception Path',
          match: ['exception', 'waiver', 'override'],
        },
        {
          id: 'escalation_approval',
          title: 'Escalation & Approval',
          match: ['escalation', 'approval', 'architectural review'],
        },
      ],
    },
  },
};

// ============================================================================
// Config Loading
// ============================================================================

/**
 * Load config from .charter/config.json
 * Falls back to defaults if not found.
 */
export function loadConfig(configPath: string): CharterConfig {
  const configFile = path.join(configPath, 'config.json');

  if (!fs.existsSync(configFile)) {
    return DEFAULT_CONFIG;
  }

  try {
    const raw = fs.readFileSync(configFile, 'utf-8');
    const parsed = JSON.parse(raw);
    // Merge with defaults (shallow merge per section)
    return {
      project: parsed.project || DEFAULT_CONFIG.project,
      version: parsed.version || DEFAULT_CONFIG.version,
      git: { ...DEFAULT_CONFIG.git, ...parsed.git },
      drift: { ...DEFAULT_CONFIG.drift, ...parsed.drift },
      validation: { ...DEFAULT_CONFIG.validation, ...parsed.validation },
      ci: { ...DEFAULT_CONFIG.ci, ...parsed.ci },
      audit: {
        policyCoverage: {
          ...DEFAULT_CONFIG.audit.policyCoverage,
          ...(parsed.audit?.policyCoverage || {}),
          requiredSections: parsed.audit?.policyCoverage?.requiredSections || DEFAULT_CONFIG.audit.policyCoverage.requiredSections,
        },
      },
      telemetry: parsed.telemetry,
      ontology: parsed.ontology,
      locBudgets: parsed.locBudgets,
      packages: parsed.packages,
      score: parsed.score,
    };
  } catch (err) {
    console.warn(`Warning: Failed to parse ${configFile}, using defaults`);
    return DEFAULT_CONFIG;
  }
}

/**
 * Load blessed patterns from .charter/patterns/*.json
 */
export function loadPatterns(configPath: string): Pattern[] {
  const patternsDir = path.join(configPath, 'patterns');

  if (!fs.existsSync(patternsDir)) {
    return [];
  }

  const patterns: Pattern[] = [];
  const files = fs.readdirSync(patternsDir).filter(f => f.endsWith('.json') && f !== 'security-deny.json');

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(patternsDir, file), 'utf-8');
      const parsed = JSON.parse(raw);
      const normalized = !Array.isArray(parsed)
        && parsed
        && typeof parsed === 'object'
        && Array.isArray((parsed as { patterns?: unknown[] }).patterns)
        ? (parsed as { patterns: unknown[] }).patterns
        : parsed;

      // Support both single pattern and array of patterns
      const items = Array.isArray(normalized) ? normalized : [normalized];
      for (const item of items) {
        patterns.push({
          id: item.id || `local-${file}-${patterns.length}`,
          name: item.name,
          category: item.category || 'COMPUTE',
          blessedSolution: item.blessed_solution || item.blessedSolution || '',
          rationale: item.rationale || null,
          antiPatterns: item.anti_patterns || item.antiPatterns || null,
          documentationUrl: item.documentation_url || item.documentationUrl || null,
          relatedLedgerId: null,
          status: item.status || 'ACTIVE',
          createdAt: item.created_at || new Date().toISOString(),
          projectId: null,
        });
      }
    } catch {
      console.warn(`Warning: Failed to parse pattern file: ${file}`);
    }
  }

  return patterns;
}

export function getPatternCustomizationStatus(configPath: string): boolean | null {
  const patternsDir = path.join(configPath, 'patterns');
  if (!fs.existsSync(patternsDir)) return null;

  const files = fs.readdirSync(patternsDir).filter(f => f.endsWith('.json'));
  const flaggedValues: boolean[] = [];

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(patternsDir, file), 'utf-8');
      const parsed = JSON.parse(raw) as { customized?: unknown };
      if (typeof parsed?.customized === 'boolean') {
        flaggedValues.push(parsed.customized);
      }
    } catch {
      // ignore malformed pattern file metadata
    }
  }

  if (flaggedValues.length === 0) return null;
  return flaggedValues.every(Boolean);
}

/**
 * Get the default config as JSON string (for init command).
 */
export function getDefaultConfigJSON(projectName?: string): string {
  const config = {
    ...DEFAULT_CONFIG,
    project: projectName || DEFAULT_CONFIG.project,
  };
  return JSON.stringify(config, null, 2);
}

export { DEFAULT_CONFIG };
