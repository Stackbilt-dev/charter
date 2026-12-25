/**
 * charter init
 *
 * Scaffolds the .charter/ directory with default config and example patterns.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { CLIOptions } from '../index';
import { EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { getDefaultConfigJSON } from '../config';
import { backupFile, dirLabel, tryEnsureBackupGitignore } from './adf-scaffold-merge';

/** 'minimal' is the neutral preset: no stack modules and no blessed patterns, for a repo whose stack Charter did not find. */
export type StackPreset = 'worker' | 'frontend' | 'backend' | 'fullstack' | 'docs' | 'rust-wasm' | 'minimal';

const PATTERN_TEMPLATES: Record<StackPreset, unknown[]> = {
  worker: [
    {
      name: 'Edge Compute',
      category: 'COMPUTE',
      blessed_solution: 'Cloudflare Workers for edge compute',
      rationale: 'Low-latency runtime close to users',
      anti_patterns: 'Avoid express/fastify for new edge services',
      status: 'ACTIVE',
    },
    {
      name: 'Edge Data',
      category: 'DATA',
      blessed_solution: 'Cloudflare D1 for transactional edge data',
      rationale: 'Co-located data with worker runtime',
      anti_patterns: 'Avoid direct pg/mysql clients in edge handlers',
      status: 'ACTIVE',
    },
    {
      name: 'Queue Processing',
      category: 'ASYNC',
      blessed_solution: 'Cloudflare Queues for asynchronous workloads',
      rationale: 'Durable retries for non-request work',
      anti_patterns: 'Avoid long-running synchronous request chains',
      status: 'ACTIVE',
    },
    {
      name: 'Edge Security',
      category: 'SECURITY',
      blessed_solution: 'Token-based auth with scoped service bindings',
      rationale: 'Limits blast radius across edge services',
      anti_patterns: 'Avoid shared hardcoded secrets across handlers',
      status: 'ACTIVE',
    },
  ],
  frontend: [
    {
      name: 'Frontend Runtime',
      category: 'COMPUTE',
      blessed_solution: 'React/Vite or Next.js for UI runtime',
      rationale: 'Stable frontend delivery and ecosystem support',
      anti_patterns: 'Avoid ad-hoc SPA bootstraps without build pipeline',
      status: 'ACTIVE',
    },
    {
      name: 'State Management',
      category: 'INTEGRATION',
      blessed_solution: 'Centralized client state (Zustand/Redux)',
      rationale: 'Predictable UI state transitions',
      anti_patterns: 'Avoid deeply nested ad-hoc local state trees',
      status: 'ACTIVE',
    },
    {
      name: 'API Contract Layer',
      category: 'INTEGRATION',
      blessed_solution: 'Typed API client boundary module',
      rationale: 'Prevents request shape drift across pages',
      anti_patterns: 'Avoid raw fetch calls scattered across components',
      status: 'ACTIVE',
    },
    {
      name: 'Frontend Security',
      category: 'SECURITY',
      blessed_solution: 'HTTP-only session + CSRF-aware mutation flows',
      rationale: 'Mitigates token leakage and unsafe writes',
      anti_patterns: 'Avoid storing auth tokens in localStorage',
      status: 'ACTIVE',
    },
  ],
  backend: [
    {
      name: 'Service Runtime',
      category: 'COMPUTE',
      blessed_solution: 'Node service runtime with typed request boundaries',
      rationale: 'Operationally stable API execution model',
      anti_patterns: 'Avoid implicit any/unknown request payload parsing',
      status: 'ACTIVE',
    },
    {
      name: 'Data Access Layer',
      category: 'DATA',
      blessed_solution: 'Repository/service abstraction around DB operations',
      rationale: 'Centralizes schema and migration safety',
      anti_patterns: 'Avoid direct SQL calls spread across handlers',
      status: 'ACTIVE',
    },
    {
      name: 'Async Jobs',
      category: 'ASYNC',
      blessed_solution: 'Queue-backed workers for retries and background work',
      rationale: 'Improves resilience of non-critical tasks',
      anti_patterns: 'Avoid blocking API requests on batch/background tasks',
      status: 'ACTIVE',
    },
    {
      name: 'API Security',
      category: 'SECURITY',
      blessed_solution: 'Scoped auth middleware and service-level authorization',
      rationale: 'Consistent access control across endpoints',
      anti_patterns: 'Avoid route-specific ad-hoc authorization logic',
      status: 'ACTIVE',
    },
  ],
  fullstack: [
    {
      name: 'App Runtime Split',
      category: 'COMPUTE',
      blessed_solution: 'Frontend app plus API service/edge runtime split',
      rationale: 'Clear ownership between UI and backend concerns',
      anti_patterns: 'Avoid coupling frontend state logic directly to DB models',
      status: 'ACTIVE',
    },
    {
      name: 'Primary Data Store',
      category: 'DATA',
      blessed_solution: 'Single primary transactional data layer with migrations',
      rationale: 'Consistent source of truth for read/write paths',
      anti_patterns: 'Avoid duplicating write sources across multiple stores',
      status: 'ACTIVE',
    },
    {
      name: 'API Integration Boundary',
      category: 'INTEGRATION',
      blessed_solution: 'Typed API client/server contracts',
      rationale: 'Reduces interface drift between frontend and backend',
      anti_patterns: 'Avoid undocumented cross-layer payload assumptions',
      status: 'ACTIVE',
    },
    {
      name: 'Background Processing',
      category: 'ASYNC',
      blessed_solution: 'Queue/job model for notifications and batch workflows',
      rationale: 'Protects user-facing latency from long-running tasks',
      anti_patterns: 'Avoid synchronous execution of retry-prone integrations',
      status: 'ACTIVE',
    },
    {
      name: 'Security Baseline',
      category: 'SECURITY',
      blessed_solution: 'Centralized authn/authz and secret management policy',
      rationale: 'Consistent controls across frontend/backend surfaces',
      anti_patterns: 'Avoid mixed auth patterns across services and clients',
      status: 'ACTIVE',
    },
  ],
  docs: [
    {
      name: 'Documentation Standards',
      category: 'GOVERNANCE',
      blessed_solution: 'Markdown-first authoring with ADR/RFC conventions',
      rationale: 'Consistent documentation structure across contributors',
      anti_patterns: 'Avoid undocumented decisions or ad-hoc wiki pages',
      status: 'ACTIVE',
    },
    {
      name: 'Decision Records',
      category: 'GOVERNANCE',
      blessed_solution: 'Lightweight ADR format in docs/ or decisions/',
      rationale: 'Preserves architectural rationale over time',
      anti_patterns: 'Avoid verbal-only decisions without written records',
      status: 'ACTIVE',
    },
    {
      name: 'Review Process',
      category: 'GOVERNANCE',
      blessed_solution: 'PR-based review for documentation changes',
      rationale: 'Tracks authorship and enables async review',
      anti_patterns: 'Avoid direct pushes to main for substantive doc changes',
      status: 'ACTIVE',
    },
  ],
  // Neutral: Charter found no stack, so it blesses nothing. The team adds its own.
  minimal: [],
  'rust-wasm': [
    {
      name: 'Compilation Pipeline',
      category: 'LIBRARY',
      blessed_solution: 'wasm-pack build targeting bundler + node; dual cdylib/rlib crate-type',
      rationale: 'Single source produces both WASM pkg and native test binary',
      anti_patterns: 'Avoid running wasm-pack inside charter score; keep scoring deterministic',
      status: 'ACTIVE',
    },
    {
      name: 'Export Contract',
      category: 'LIBRARY',
      blessed_solution: 'Pure-function #[wasm_bindgen] exports; no I/O, no global state',
      rationale: 'Enables use in both browser and Node contexts without runtime differences',
      anti_patterns: 'Avoid side-effectful exports or host-environment assumptions in library code',
      status: 'ACTIVE',
    },
    {
      name: 'Test Strategy',
      category: 'LIBRARY',
      blessed_solution: 'wasm-bindgen-test (run_in_node_experimental) + cargo test for unit coverage',
      rationale: 'Node runner validates the actual WASM binary; cargo test covers native fast-path',
      anti_patterns: 'Avoid shipping without both cargo test and wasm-pack test --node in CI',
      status: 'ACTIVE',
    },
    {
      name: 'Publish Boundary',
      category: 'LIBRARY',
      blessed_solution: 'pkg/ directory (wasm-pack output) is the publishable npm artifact',
      rationale: 'Root package.json is a private task-runner shell; pkg/package.json is the real manifest',
      anti_patterns: 'Avoid publishing the root package; never commit pkg/ to source control',
      status: 'ACTIVE',
    },
  ],
};

const DEFAULT_POLICY_CONTENT = `# Governance Policy

## Commit Trailers

High-risk commits (migrations, handlers, services) should include:

\`\`\`
Governed-By: <ADR-ID or ledger entry reference>
Resolves-Request: <governance request ID>
\`\`\`

Keep governance trailers in one contiguous block at the end of the commit message.
Do not insert a blank line between governance trailers and other trailers like Co-Authored-By.

## Change Classification

Changes are classified as:
- **SURFACE**: Docs, comments, naming - no code logic
- **LOCAL**: Single service, contained impact
- **CROSS_CUTTING**: Multiple services, data model, API contracts

## Exception Path

Use documented exception requests when policy cannot be applied directly.
Capture waiver reason, approver, and expiration.

## Escalation & Approval

Cross-cutting changes require architectural review before merge.
Escalate ambiguous or high-risk decisions for explicit approval.

## Agent Standards Compatibility

If repository-level agent standards exist (for example \`AGENTS.md\`, \`CLAUDE.md\`, \`GEMINI.md\`), Charter policy is complementary and does not override those files.
Keep governance workflows aligned across all active agent instruction standards.
`;

const GITIGNORE_CONTENT = `# Charter local state
.cache/
context.md
telemetry/
`;

const SECURITY_TEMPLATE = `# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| Current release | Yes |

## Reporting a Vulnerability

Please report suspected vulnerabilities privately to the project maintainers.
Do not open a public issue for security-sensitive findings.

Include:
- affected package or service
- reproduction steps or proof of concept
- expected impact
- any known mitigations

Maintainers should acknowledge reports within 3 business days and provide a remediation plan or status update when triage is complete.
`;

const SECURITY_DENY_PATTERNS = {
  customized: false,
  preset: 'security-sensitive',
  generatedAt: '1970-01-01T00:00:00.000Z',
  hardFail: true,
  patterns: [
    {
      id: 'security-deny-timing-compare',
      name: 'Security Deny: Timing-Sensitive Equality',
      category: 'SECURITY',
      blessed_solution: 'Use constant-time comparison helpers for signatures, digests, and tokens.',
      rationale: 'Plain equality on security digests can leak timing information.',
      anti_patterns: 'Avoid `/===\\s*(signature|expected|digest|token)/i` and `/(signature|expected|digest|token)\\s*===/i`.',
      status: 'ACTIVE',
    },
    {
      id: 'security-deny-optional-security-binding',
      name: 'Security Deny: Optional Security Binding Access',
      category: 'SECURITY',
      blessed_solution: 'Fail closed when security-critical bindings are missing.',
      rationale: 'Optional reads on auth/session/token bindings can silently bypass enforcement.',
      anti_patterns: 'Avoid `/\\b(auth|session|token|secret|key)\\w*\\?\\.(get|put)\\s*\\(/i`.',
      status: 'ACTIVE',
    },
    {
      id: 'security-deny-auth-todo',
      name: 'Security Deny: TODO in Security Path',
      category: 'SECURITY',
      blessed_solution: 'Resolve security TODOs before shipping auth, session, or token paths.',
      rationale: 'TODO markers in security-sensitive code tend to become persistent control gaps.',
      anti_patterns: 'Avoid `/TODO.*\\b(auth|session|token|secret|hmac|signature)\\b/i` and `/\\b(auth|session|token|secret|hmac|signature)\\b.*TODO/i`.',
      status: 'ACTIVE',
    },
    {
      id: 'security-deny-token-json-exposure',
      name: 'Security Deny: Token JSON Exposure',
      category: 'SECURITY',
      blessed_solution: 'Return opaque success responses or scoped public metadata instead of raw access tokens.',
      rationale: 'Raw token exposure in JSON responses increases credential leakage risk.',
      anti_patterns: 'Avoid `/c\\.json\\s*\\(\\s*\\{\\s*access_token/i`.',
      status: 'ACTIVE',
    },
  ],
};

interface InitResult {
  /** config.json was absent before this run. */
  created: boolean;
  configPath: string;
  /** Every template file, relative to configPath; [] when config.json existed and replace was off, as before #369. */
  files: string[];
  /** Files written (created or replaced) by this run. */
  writesPerformed: number;
  /** Files this run created because they were missing (#369). */
  createdFiles: string[];
  /** Existing files that differ from the template and were left as is (#369). */
  kept: string[];
  /** Files replaced under --force, each with its backup (#369). */
  replaced: Array<{ file: string; backup: string }>;
  /** Files --force did not replace because the backup failed (#369). */
  notReplaced: Array<{ file: string; detail: string }>;
  /** Non-fatal problems, e.g. a .backup/.gitignore that could not be written; present only when non-empty. */
  warnings?: string[];
}

interface InitializeOptions {
  projectName?: string;
  preset?: StackPreset;
  features?: {
    cloudflare?: boolean;
    hono?: boolean;
    react?: boolean;
    vite?: boolean;
  };
  securitySensitive?: boolean;
}

export async function initCommand(options: CLIOptions, args: string[] = []): Promise<number> {
  // #369: only --force replaces existing files (each backed up first); --yes alone never does.
  const force = args.includes('--force');
  const guided = args.includes('--guided');
  const presetFlag = getFlag(args, '--preset');
  const preset = isValidPreset(presetFlag) ? presetFlag : undefined;
  const securitySensitive = args.includes('--security-sensitive');

  // --guided: interactive mode that asks questions before scaffolding
  if (guided) {
    return guidedInit(options, force, preset);
  }

  const result = initializeCharter(options.configPath, force, { preset, securitySensitive });
  const exitCode = initExitCode(result);

  if (options.format === 'json') {
    console.log(JSON.stringify(result, null, 2));
    return exitCode;
  }

  if (!result.created) {
    if (result.createdFiles.length > 0 || result.replaced.length > 0 || result.notReplaced.length > 0) {
      printInitChanges(result);
    } else {
      for (const w of result.warnings ?? []) console.log(`  Warning: ${w}`);
      console.log('');
      console.log('  .charter/ directory already exists. Run \'charter doctor\' to check for issues.');
      console.log('');
      console.log('  Use --config <path> for a different location, or --force to replace the templates');
      console.log('  (each replaced file is backed up to .charter/.backup/ first).');
    }
    return exitCode;
  }

  // On exit 1 there is no banner to stand in for the Created lines, so name them.
  printInitChanges(result, exitCode !== EXIT_CODE.SUCCESS);
  // No success banner when --force could replace nothing (exit 1).
  if (exitCode !== EXIT_CODE.SUCCESS) return exitCode;
  console.log('');
  console.log('  \u2713 Created .charter/ directory');
  console.log('');
  console.log('  Your governance config is ready. Here\'s what was created:');
  console.log('');
  console.log('    config.json              \u2014 Project settings and thresholds');
  console.log('    patterns/blessed-stack.json \u2014 Technology stack patterns (' + (preset || 'fullstack') + ' preset)');
  console.log('    policies/governance.md   \u2014 Commit governance and change classification');
  console.log('');
  console.log('  Next steps:');
  console.log('    1. Edit config.json with your project name and thresholds');
  console.log('    2. Customize patterns/blessed-stack.json for your stack');
  console.log('    3. Run \'charter doctor\' to validate your setup');
  console.log('    4. Run \'charter validate\' to check commit governance');
  console.log('');
  console.log('  Tip: Run \'charter adf init\' to also scaffold .ai/ context modules.');
  console.log('');
  console.log('  Docs: https://github.com/Stackbilt-dev/charter');

  return exitCode;
}

/**
 * Whether an existing template file still equals the template. blessed-stack.json
 * embeds a fresh `generatedAt` on every run, so it is compared as JSON with that
 * key removed; a file that does not parse differs (#369).
 */
export function sameAsTemplate(name: string, existing: string, template: string): boolean {
  if (existing === template) return true;
  if (name !== 'patterns/blessed-stack.json') return false;
  const strip = (text: string): string | null => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const { generatedAt: _ignored, ...rest } = parsed as Record<string, unknown>;
      return JSON.stringify(rest);
    } catch {
      return null;
    }
  };
  const a = strip(existing);
  return a !== null && a === strip(template);
}

/** 1 when --force had files to replace and every backup failed, so nothing was replaced (#369). */
export function initExitCode(result: InitResult): number {
  return result.notReplaced.length > 0 && result.replaced.length === 0 ? EXIT_CODE.POLICY_VIOLATION : EXIT_CODE.SUCCESS;
}

/** Text lines for what initializeCharter did to files that already existed (#369). */
export function printInitChanges(result: InitResult, includeCreated = true): void {
  if (includeCreated) for (const f of result.createdFiles) console.log(`  Created ${f}`);
  for (const r of result.replaced) console.log(`  Replaced ${r.file} (backup: ${r.backup})`);
  for (const n of result.notReplaced) console.log(`  Warning: ${n.detail}`);
  for (const w of result.warnings ?? []) console.log(`  Warning: ${w}`);
  if (result.kept.length > 0) {
    console.log(`  Kept existing ${result.kept.join(', ')} (not overwritten; use --force to replace, with a backup)`);
  }
}

/**
 * Write the .charter/ templates (#369).
 *
 * Without `replace`, each missing file is created and every existing file is
 * kept byte-for-byte; `loadConfig` fills defaults for keys a kept config lacks.
 * With `replace` (only `charter init --force` / `charter setup --force`), an
 * existing file that differs from the template is first copied to
 * `<configDir>/.backup/<name>.<timestamp>` (gitignored); a file whose backup
 * fails is not replaced.
 */
export function initializeCharter(configDir: string, replace: boolean, initOptions: InitializeOptions = {}): InitResult {
  const configFile = path.join(configDir, 'config.json');
  const exists = fs.existsSync(configFile);

  const dirs = [configDir, path.join(configDir, 'patterns'), path.join(configDir, 'policies')];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const selectedPreset = initOptions.preset || 'fullstack';
  const patterns = buildPatternTemplate(selectedPreset, initOptions.features);
  const templates: Array<{ name: string; target: string; content: string }> = [
    { name: 'config.json', target: configFile, content: getDefaultConfigJSON(initOptions.projectName) + '\n' },
    { name: 'patterns/blessed-stack.json', target: path.join(configDir, 'patterns', 'blessed-stack.json'), content: JSON.stringify(patterns, null, 2) + '\n' },
    { name: 'policies/governance.md', target: path.join(configDir, 'policies', 'governance.md'), content: DEFAULT_POLICY_CONTENT },
    { name: '.gitignore', target: path.join(configDir, '.gitignore'), content: GITIGNORE_CONTENT },
  ];
  if (initOptions.securitySensitive) {
    templates.push(
      { name: 'patterns/security-deny.json', target: path.join(configDir, 'patterns', 'security-deny.json'), content: JSON.stringify(SECURITY_DENY_PATTERNS, null, 2) + '\n' },
      { name: '../SECURITY.md', target: 'SECURITY.md', content: SECURITY_TEMPLATE },
    );
  }

  const label = (t: { name: string; target: string }) => t.name === '../SECURITY.md' ? 'SECURITY.md' : `${dirLabel(configDir)}${t.name}`;
  const backupDir = path.join(configDir, '.backup');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const result: InitResult = { created: !exists, configPath: configDir, files: exists && !replace ? [] : templates.map(t => t.name), writesPerformed: 0, createdFiles: [], kept: [], replaced: [], notReplaced: [] };

  for (const t of templates) {
    if (!fs.existsSync(t.target)) {
      fs.writeFileSync(t.target, t.content);
      result.writesPerformed++;
      result.createdFiles.push(label(t));
      continue;
    }
    if (sameAsTemplate(t.name, fs.readFileSync(t.target, 'utf-8'), t.content)) continue;
    if (!replace) {
      result.kept.push(label(t));
      continue;
    }
    let backupName: string;
    try {
      backupName = backupFile(t.target, backupDir, t.name.replace(/^\.\.\//, '').replace(/\//g, '-'), stamp);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      result.notReplaced.push({ file: label(t), detail: `Could not back up ${label(t)} to ${dirLabel(configDir)}.backup/ (${msg}); not replaced.` });
      continue;
    }
    fs.writeFileSync(t.target, t.content);
    result.writesPerformed++;
    result.replaced.push({ file: label(t), backup: `${dirLabel(configDir)}.backup/${backupName}` });
  }
  if (replace) tryEnsureBackupGitignore(configDir, w => { result.warnings = [...(result.warnings ?? []), w]; });

  return result;
}

function isValidPreset(value: string | undefined): value is StackPreset {
  return value === 'worker' || value === 'frontend' || value === 'backend' || value === 'fullstack' || value === 'docs' || value === 'rust-wasm' || value === 'minimal';
}

// ============================================================================
// --guided interactive init
// ============================================================================

/**
 * Reads guided answers one line at a time from a readline interface (#375).
 *
 * Every 'line' event is queued from the moment the interface exists, and each
 * question takes the next queued line or waits for one. That fixes two bugs
 * of the old `rl.question` loop:
 *  - with piped stdin, readline emits all buffered lines at once, and a line
 *    that arrived while no question was pending was dropped, so even a full
 *    set of piped answers stalled after the second question;
 *  - a pending `rl.question` callback never fires when stdin closes, so the
 *    promise never settled, the event loop drained, and the CLI exited 0
 *    having written nothing.
 * `next()` resolves null once stdin has closed (EOF, Ctrl-D on an empty line,
 * Ctrl-C) with no line left; `interrupted` tells Ctrl-C apart.
 */
class GuidedLineReader {
  private readonly queue: string[] = [];
  private waiter: ((line: string | null) => void) | null = null;
  private closed = false;
  /** Ctrl-C on a terminal (readline 'SIGINT'). */
  interrupted = false;

  constructor(private readonly rl: readline.Interface) {
    rl.on('line', (line: string) => {
      const w = this.waiter;
      if (w) {
        this.waiter = null;
        w(line);
      } else {
        this.queue.push(line);
      }
    });
    rl.on('close', () => {
      this.closed = true;
      const w = this.waiter;
      this.waiter = null;
      w?.(null);
    });
    // Terminal mode only: with a listener, Ctrl-C emits this instead of closing.
    // On a pipe, Ctrl-C is a real process SIGINT that this CLI does not handle; the shell
    // reports exit code 130 (POSIX shells; Windows reports STATUS_CONTROL_C_EXIT).
    rl.on('SIGINT', () => {
      this.interrupted = true;
      rl.close();
    });
  }

  /** Prints `question` and returns the next answer (trimmed), or null if stdin closed first. */
  next(question: string): Promise<string | null> {
    const queued = this.queue.shift();
    if (this.closed) {
      if (queued === undefined) return Promise.resolve(null);
      console.log(`${question}${queued}`);
      return Promise.resolve(queued.trim());
    }
    this.rl.setPrompt(question);
    if (queued !== undefined) {
      this.rl.prompt();
      // The answer was already waiting (piped input): echo it so the transcript reads like a typed run.
      if (!this.rl.terminal) console.log(queued);
      return Promise.resolve(queued.trim());
    }
    // Wait first, then prompt: a stream may deliver the answer synchronously while the prompt is written.
    const answer = new Promise<string | null>((resolve) => {
      this.waiter = (line) => resolve(line === null ? null : line.trim());
    });
    this.rl.prompt();
    return answer;
  }
}

/**
 * Why `init --guided` cannot run here (#375): its prompts go to stdout, so it
 * cannot produce a JSON document, and under --ci an open stdin that never
 * closes would leave it waiting forever. Null when it can run.
 */
function guidedRefusal(options: CLIOptions): { errorCode: string; message: string } | null {
  const alternative = 'Nothing was written. Run `charter init --preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>` instead ' +
    '(add --force to replace existing templates; each is backed up first).';
  if (options.format !== 'text') {
    return { errorCode: 'GUIDED_REQUIRES_TEXT', message: `charter init --guided asks questions and cannot run with --format ${options.format}. ${alternative}` };
  }
  if (options.ciMode) {
    return { errorCode: 'GUIDED_REFUSED_CI', message: `charter init --guided asks questions and cannot run with --ci. ${alternative}` };
  }
  return null;
}

/** Exit code for a questionnaire cut short: 130 for Ctrl-C, as a shell reports SIGINT, else 1. */
const GUIDED_INTERRUPTED_EXIT = 130;

const LANGUAGE_PRESET_MAP: Record<string, StackPreset> = {
  typescript: 'fullstack',
  python: 'backend',
  go: 'backend',
  rust: 'backend',
  java: 'backend',
  react: 'frontend',
  vue: 'frontend',
  svelte: 'frontend',
};

async function guidedInit(options: CLIOptions, force: boolean, presetFlag?: StackPreset): Promise<number> {
  // #375: refuse before any question is printed or file written.
  const refusal = guidedRefusal(options);
  if (refusal) {
    if (options.format === 'json') {
      console.log(JSON.stringify({ error: refusal.message, errorCode: refusal.errorCode, guided: true, writesPerformed: 0 }, null, 2));
    } else {
      console.error(refusal.message);
    }
    return EXIT_CODE.POLICY_VIOLATION;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const reader = new GuidedLineReader(rl);
  // --preset seeds the answer used when the language answer names no known stack.
  const fallbackPreset: StackPreset = presetFlag ?? 'fullstack';

  try {
    console.log('');
    console.log('  Charter guided setup');
    console.log('  --------------------');
    console.log('');

    // Nothing is written until every answer has arrived.
    const langAnswer = await reader.next(
      `  What's your primary language/framework? (TypeScript, Python, Go, React, etc.${presetFlag ? `; blank keeps --preset ${presetFlag}` : ''}) `,
    );
    const cfAnswer = langAnswer === null ? null : await reader.next('  Do you use Cloudflare Workers? (y/N) ');
    const authAnswer = cfAnswer === null ? null : await reader.next('  Do you want auth governance patterns? (y/N) ');
    if (langAnswer === null || cfAnswer === null || authAnswer === null) {
      // stdin closed first: EOF (a short pipe, </dev/null), Ctrl-D on an empty line, or Ctrl-C.
      console.error('');
      console.error('Aborted; nothing was written.');
      return reader.interrupted ? GUIDED_INTERRUPTED_EXIT : EXIT_CODE.POLICY_VIOLATION;
    }

    const langKey = langAnswer.toLowerCase().replace(/\s+/g, '');
    const detectedPreset = LANGUAGE_PRESET_MAP[langKey];
    const useCloudflare = cfAnswer.toLowerCase() === 'y' || cfAnswer.toLowerCase() === 'yes';
    const useAuth = authAnswer.toLowerCase() === 'y' || authAnswer.toLowerCase() === 'yes';

    rl.close();

    // Determine preset
    let preset: StackPreset;
    if (useCloudflare) {
      preset = 'worker';
    } else if (detectedPreset) {
      preset = detectedPreset;
    } else {
      preset = fallbackPreset;
    }

    const initOpts: InitializeOptions = {
      preset,
      features: {
        cloudflare: useCloudflare,
      },
    };

    // Text output only: --format json was refused above (#375).
    const result = initializeCharter(options.configPath, force, initOpts);

    if (!result.created) {
      printInitChanges(result);
      console.log('');
      console.log('  .charter/ directory already exists. Run \'charter doctor\' to check for issues.');
      return initExitCode(result);
    }

    // If auth governance was requested, add auth-specific patterns to governance.md:
    // only to the template this run wrote, never to a kept hand-edited file (#369).
    const policyLabel = `${dirLabel(options.configPath)}policies/governance.md`;
    const wrotePolicy = result.createdFiles.includes(policyLabel) || result.replaced.some(r => r.file === policyLabel);
    // On exit 1 there is no banner to stand in for the Created lines, so name them.
    printInitChanges(result, initExitCode(result) !== EXIT_CODE.SUCCESS);
    if (useAuth && wrotePolicy) {
      const policyPath = path.join(options.configPath, 'policies', 'governance.md');
      if (fs.existsSync(policyPath)) {
        const existing = fs.readFileSync(policyPath, 'utf-8');
        const authPolicy = `
## Auth Governance

Authentication and authorization changes are classified as CROSS_CUTTING.
All auth changes require:
- Explicit review from a security-aware reviewer
- Documented threat model consideration
- Session/token lifecycle validation
`;
        fs.writeFileSync(policyPath, existing + authPolicy);
      }
    }
    if (initExitCode(result) !== EXIT_CODE.SUCCESS) return initExitCode(result);

    console.log('');
    console.log('  \u2713 Created .charter/ directory');
    console.log('');
    console.log('  Configuration:');
    console.log(`    Preset: ${preset}${useCloudflare ? ' (with Cloudflare Workers)' : ''}`);
    if (useAuth) {
      console.log('    Auth governance: enabled');
    }
    console.log('');
    console.log('  Next steps:');
    console.log('    1. Review config.json and patterns/blessed-stack.json');
    console.log('    2. Run \'charter doctor\' to validate your setup');
    console.log('    3. Run \'charter validate\' to check commit governance');
    console.log('');
    console.log('  Docs: https://github.com/Stackbilt-dev/charter');

    return initExitCode(result);
  } finally {
    rl.close();
  }
}

/** True when .charter/patterns/blessed-stack.json is the minimal preset's file: no patterns, by design. */
export function isMinimalPatternFile(configPath: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configPath, 'patterns', 'blessed-stack.json'), 'utf-8')) as { preset?: unknown };
    return parsed?.preset === 'minimal';
  } catch {
    return false;
  }
}

function buildPatternTemplate(
  preset: StackPreset,
  features: InitializeOptions['features']
): {
  customized: boolean;
  preset: StackPreset;
  generatedAt: string;
  patterns: unknown[];
} {
  const base = JSON.parse(JSON.stringify(PATTERN_TEMPLATES[preset])) as Array<Record<string, string>>;
  const finalize = (items: Array<Record<string, string>>) => ({
    customized: false,
    preset,
    generatedAt: new Date().toISOString(),
    patterns: items,
  });

  if (!features) {
    return finalize(base);
  }

  if (features.cloudflare) {
    base.unshift({
      name: 'Cloudflare Worker Runtime',
      category: 'COMPUTE',
      blessed_solution: 'Cloudflare Workers + Wrangler deployment workflow',
      rationale: 'Cloudflare-native edge execution for APIs and middleware',
      anti_patterns: 'Avoid mixing non-edge runtime assumptions into worker handlers',
      status: 'ACTIVE',
    });
  }

  if (features.hono) {
    base.unshift({
      name: 'Hono API Layer',
      category: 'INTEGRATION',
      blessed_solution: 'Hono route composition for worker/backend APIs',
      rationale: 'Typed lightweight router aligned to edge/server runtimes',
      anti_patterns: 'Avoid ad-hoc route registration patterns per handler file',
      status: 'ACTIVE',
    });
  }

  if (features.react || features.vite) {
    base.unshift({
      name: 'React/Vite Frontend Baseline',
      category: 'COMPUTE',
      blessed_solution: 'React + Vite build/runtime conventions',
      rationale: 'Fast dev feedback and predictable frontend artifact generation',
      anti_patterns: 'Avoid mixed frontend build toolchains in the same app',
      status: 'ACTIVE',
    });
  }

  const dedup = new Map<string, Record<string, string>>();
  for (const pattern of base) {
    dedup.set(pattern.name, pattern);
  }
  return finalize([...dedup.values()]);
}
