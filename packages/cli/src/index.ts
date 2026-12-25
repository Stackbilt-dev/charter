/**
 * Charter CLI
 *
 * Config-driven governance checks that run locally and in CI.
 * Zero cloud dependency - works fully offline.
 */

import { initCommand } from './commands/init';
import { setupCommand } from './commands/setup';
import { doctorCommand } from './commands/doctor';
import { validateCommand } from './commands/validate';
import { auditCommand } from './commands/audit';
import { driftCommand } from './commands/drift';
import { classifyCommand } from './commands/classify';
import { quickstartCommand, whyCommand } from './commands/why';
import { hookCommand } from './commands/hook';
import { adfCommand } from './commands/adf';
import { serveCommand } from './commands/serve';
import { bootstrapCommand } from './commands/bootstrap';
import { telemetryCommand } from './commands/telemetry';
import { scoreCommand } from './commands/score';
import { blastCommand } from './commands/blast';
import { surfaceCommand } from './commands/surface';
import { contextCommand } from './commands/context';
import { contextRefreshCommand } from './commands/context-refresh';
import { stampPoliciesCommand } from './commands/stamp-policies';
import { recordTelemetryEvent, setTelemetryFlagOptOut, telemetryOptOutWarning } from './telemetry';
import { getFlag } from './flags';
import packageJson from '../package.json';

const CLI_VERSION = packageJson.version;

const HELP = `
charter - repo-level governance toolkit

Usage:
  charter                          Show immediate governance value + risk snapshot
  charter bootstrap [--ci github] [--preset <name>] [--yes] [--force] [--reset-adf] [--skip-install] [--skip-doctor] [--mode lean]
                                   One-command repo onboarding (detect + setup + ADF + install + doctor)
                                   --reset-adf: replace .ai/*.adf with the preset template (backed up to .ai/.backup/,
                                   loss report printed); needs --yes or an interactive y/N, else exits 1 having written nothing
                                   --mode lean: run only detect, setup, adf-init, doctor; skip migrate/install/populate
                                   --security-sensitive adds SECURITY.md, hard security drift denies, and a security test check
  charter context [--stdout-only] [--verbose] [--write]
                                   Pre-digested repo brief for AI agents (routes, hotspots, governance)
  charter context-refresh [--sources git,github,repo-intel] [--output CONTEXT.md] [--ai-dir <dir>] [--once] [--ttl-minutes <n>] [--force]
                                   Live session snapshot to .ai/context.adf + .ai/context.snapshot.json
  charter setup [--ci github] [--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>] [--detect-only] [--no-dependency-sync]
                                   Bootstrap .charter/ and optional CI workflow
  charter init [--preset <worker|frontend|backend|fullstack|docs|rust-wasm|minimal>] [--guided] [--force]
                                   Scaffold .charter/ config directory (creates missing files, keeps existing ones)
                                   --force: replace existing templates, each backed up to .charter/.backup/ first
                                   --guided: ask about your stack (typed or piped answers; --preset seeds the default)
  charter validate [--range <revset>]
                                   Validate git commits for governance trailers
  charter audit [--range <revset>]
                                   Generate governance audit report
  charter drift [--path <dir>]     Scan files for pattern drift
  charter stamp-policies [--path <dir>] [--dry-run] [--no-fix-pins] [--policy-repo-ref <sha>]
                                   Stamp supply chain CI policies onto a target repo.
                                   Patches floating action pins to commit SHAs and adds
                                   supply-chain.yml caller (SBOM + dep-review reusables from
                                   Stackbilt-dev/stackbilt_llc). Installs floating-action-pins
                                   drift pattern and updates .charter/config.json.
  charter classify <subject>       Classify a change (SURFACE/LOCAL/CROSS_CUTTING)
  charter hook install --commit-msg [--force]
                                   Install git commit-msg hook for trailer normalization
  charter hook install --pre-commit [--force]
                                   Install git pre-commit hook for ADF evidence gate
  charter hook print --claude      Print Claude Code session hook config (paste into .claude/settings.json)
  charter adf <subcommand>         ADF context format tools; details: charter adf --help
                                   (init, fmt, patch, create, populate, bundle, sync, evidence, migrate, tidy,
                                   metrics, context, compile, suggest, vendor)
  charter serve [--name <name>] [--ai-dir <dir>]
                                   Expose ADF project context as an MCP server (stdio, for Claude Code/Codex/Cursor)
  charter score [--ai-dir <dir>] AI-readiness audit for the current repo
  charter blast <file> [<file> ...] [--root <dir>] [--depth <n>]
                                   Compute blast radius: which files transitively depend on the seeds
  charter surface [--root <dir>] [--schema <path>] [--format markdown] [--exclude <glob>]
                                   Extract API surface: routes (Hono/Express) + D1 schema tables
                                   --format markdown: emit as markdown (--markdown/--md also accepted)
                                   --exclude <glob>: skip paths matching glob (repeatable; supports ** and *)
  charter telemetry report         Local telemetry summary (passive CLI observability)
  charter why                      Explain why teams adopt Charter and expected ROI
  charter doctor [--adf-only] [--ci] [--format text|json]
                                   Check CLI + config health (or ADF-only wiring checks)
                                   --ci: exit 1 on any WARN; --format json: print the checks as JSON
                                   --staged [--tidy-skipped "<files>"]: pre-commit hook only; vendor bloat
                                   blocks only in staged files (minus those tidy skipped), the rest is INFO
  charter --help                   Show this help
  charter --version                Show version

Options:
  --config <path>    Path to .charter/ directory (default: .charter/)
  --format <type>    Output format: text, json, markdown (default: text)
  --ci               CI mode: exit non-zero on WARN or FAIL
  --no-telemetry     Do not record local command telemetry in <config>/telemetry/ (also CHARTER_TELEMETRY=0
                     or DO_NOT_TRACK=1). Telemetry never leaves the machine.
  --yes              Non-interactive bootstrap; accept default actions (never overwrites .charter/ or .mcp.json)
  --force            Bootstrap: rewrite Charter thin pointers and .mcp.json's charter entry (backing .mcp.json up to
                     .charter/.backup/), and merge the preset template into .ai/*.adf (adds missing sections and
                     modules; never replaces; never overwrites .charter/). Use --reset-adf to replace .ai/.
                     init/setup: replace .charter/ templates, each backed up first. adf init: see 'charter adf --help'
  --preset <name>    Stack preset: worker, frontend, backend, fullstack, docs, rust-wasm, minimal
  --detect-only      Setup only: print detected stack/preset and exit
  --no-dependency-sync
                     Setup only: do not rewrite devDependencies["@stackbilt/cli"]
`;

// Commands whose own handler renders --help/-h. For these, the top-level help
// check steps aside so `charter <cmd> [sub] --help` reaches the subcommand docs.
// Anything not listed here falls back to the root HELP, so a command that never
// learned to print help can't be executed for real by a stray --help.
//
// Adding a command here without a --help short-circuit in its handler would run
// it for real; help-routing.test.ts asserts every member against that.
export const COMMANDS_WITH_OWN_HELP = new Set(['adf', 'hook', 'score', 'telemetry']);

export const EXIT_CODE = {
  SUCCESS: 0,
  POLICY_VIOLATION: 1,
  RUNTIME_ERROR: 2,
} as const;

export class CLIError extends Error {
  constructor(
    message: string,
    public readonly exitCode: number = EXIT_CODE.RUNTIME_ERROR
  ) {
    super(message);
    this.name = 'CLIError';
  }
}

export interface CLIOptions {
  configPath: string;
  format: 'text' | 'json' | 'markdown';
  ciMode: boolean;
  yes: boolean;
}

export async function run(rawArgs: string[]): Promise<number> {
  const start = Date.now();
  // A global flag, taken out before any command parses its arguments (#498).
  setTelemetryFlagOptOut(rawArgs.includes('--no-telemetry'));
  const args = rawArgs.filter(arg => arg !== '--no-telemetry');
  const optOutWarning = telemetryOptOutWarning(args);
  if (optOutWarning) console.error(`Warning: ${optOutWarning}`);
  const configPath = getFlag(args, '--config') || '.charter';
  const rawFormat = getFlag(args, '--format') || 'text';
  const ciMode = args.includes('--ci');
  const yes = args.includes('--yes');

  const writeTelemetry = (exitCode: number, errorName?: string): void => {
    recordTelemetryEvent(configPath, {
      args,
      format: rawFormat,
      ciMode,
      durationMs: Date.now() - start,
      exitCode,
      errorName,
    });
  };

  try {
    const wantsHelp = args.includes('--help') || args.includes('-h');
    if (wantsHelp && !COMMANDS_WITH_OWN_HELP.has(args[0])) {
      console.log(HELP);
      writeTelemetry(EXIT_CODE.SUCCESS);
      return EXIT_CODE.SUCCESS;
    }

    if (args.includes('--version') || args.includes('-v')) {
      console.log(`charter v${CLI_VERSION}`);
      writeTelemetry(EXIT_CODE.SUCCESS);
      return EXIT_CODE.SUCCESS;
    }

    if (rawFormat !== 'text' && rawFormat !== 'json' && rawFormat !== 'markdown') {
      throw new CLIError(`Invalid --format value: ${rawFormat}. Use text, json, or markdown.`);
    }

    if (rawFormat === 'markdown') {
      const subcommand = args.length > 0 && !args[0].startsWith('-') ? args[0] : null;
      if (subcommand !== 'surface') {
        throw new CLIError(`--format markdown is only supported by 'charter surface'. Use text or json.`);
      }
    }

    const options: CLIOptions = {
      configPath,
      format: rawFormat,
      ciMode,
      yes,
    };

    let exitCode: number;
    if (args.length === 0 || args[0].startsWith('-')) {
      exitCode = await quickstartCommand(options);
      writeTelemetry(exitCode);
      return exitCode;
    }

    const command = args[0];
    const restArgs = args.slice(1);

    switch (command) {
      case 'bootstrap':
        exitCode = await bootstrapCommand(options, restArgs);
        break;
      case 'context':
        exitCode = await contextCommand(options, restArgs);
        break;
      case 'context-refresh':
        exitCode = await contextRefreshCommand(options, restArgs);
        break;
      case 'setup':
        exitCode = await setupCommand(options, restArgs);
        break;
      case 'init':
        exitCode = await initCommand(options, restArgs);
        break;
      case 'validate':
        exitCode = await validateCommand(options, restArgs);
        break;
      case 'audit':
        exitCode = await auditCommand(options, restArgs);
        break;
      case 'drift':
        exitCode = await driftCommand(options, restArgs);
        break;
      case 'stamp-policies':
        exitCode = await stampPoliciesCommand(options, restArgs);
        break;
      case 'classify':
        exitCode = await classifyCommand(options, restArgs);
        break;
      case 'why':
        exitCode = await whyCommand(options);
        break;
      case 'doctor':
        exitCode = await doctorCommand(options, restArgs);
        break;
      case 'hook':
        exitCode = await hookCommand(options, restArgs);
        break;
      case 'adf':
        exitCode = await adfCommand(options, restArgs);
        break;
      case 'serve':
        exitCode = await serveCommand(options, restArgs);
        break;
      case 'telemetry':
        exitCode = await telemetryCommand(options, restArgs);
        break;
      case 'score':
        exitCode = await scoreCommand(options, restArgs);
        break;
      case 'blast':
        exitCode = await blastCommand(options, restArgs);
        break;
      case 'surface':
        exitCode = await surfaceCommand(options, restArgs);
        break;
      default:
        throw new CLIError(`Unknown command: ${command}\n${HELP}`);
    }

    writeTelemetry(exitCode);
    return exitCode;
  } catch (err: unknown) {
    const exitCode = err instanceof CLIError ? err.exitCode : EXIT_CODE.RUNTIME_ERROR;
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    writeTelemetry(exitCode, errorName);
    throw err;
  }
}
