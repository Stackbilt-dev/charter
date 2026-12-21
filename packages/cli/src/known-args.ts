/**
 * The command, subcommand and flag names Charter defines: the only parts of a command line the local
 * telemetry log may store (#507). Anything else is free text. `--task "- rotate key hunter2"` has a value
 * that looks like a flag, and `charter hunter2` a secret where the command goes.
 *
 * A name missing here is left out of the log, or stored as `unknown`. telemetry-contents.test.ts looks for that:
 * it compares the commands with the ones dispatched, and fails on a quoted '--flag' in the source that is
 * neither listed here nor in its list of other programs' flags. It reads text, so a flag built at run time escapes it.
 */

export const KNOWN_COMMANDS: ReadonlySet<string> = new Set([
  'adf', 'audit', 'blast', 'bootstrap', 'classify', 'context', 'context-refresh', 'doctor', 'drift', 'hook',
  'init', 'score', 'serve', 'setup', 'stamp-policies', 'surface', 'telemetry', 'validate', 'why',
]);

/** Commands whose first argument is a subcommand, and the ones they have. */
export const KNOWN_SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['adf', new Set([
    'bundle', 'compile', 'context', 'create', 'evidence', 'fmt', 'init', 'metrics', 'migrate', 'patch',
    'populate', 'suggest', 'sync', 'tidy', 'vendor',
  ])],
  ['hook', new Set(['install', 'print'])],
  ['telemetry', new Set(['report'])],
]);

export const KNOWN_FLAGS: ReadonlySet<string> = new Set([
  '--adf-only', '--ai-dir', '--all', '--audit', '--auto-measure', '--auto-rationale', '--badge', '--bundle',
  '--check', '--ci', '--claude', '--client', '--commit-msg', '--config', '--context', '--context-file',
  '--depth', '--detect-only', '--dry-run', '--emit-ops', '--emit-pointers', '--exclude', '--explain',
  '--files', '--force', '--format', '--guided', '--headroom', '--help', '--keep-summary', '--keywords',
  '--load', '--markdown', '--mcp', '--mcp-config', '--md', '--merge-strategy', '--min', '--min-occurrences', '--mode',
  '--module', '--name', '--no-backup', '--no-dependency-sync', '--no-fix-pins', '--no-telemetry', '--once',
  '--ops', '--ops-file', '--output', '--path', '--period', '--pointers', '--policy', '--policy-repo-ref',
  '--port', '--pre-commit', '--preset', '--print-paths', '--range', '--reason', '--registry', '--replace',
  '--reset-adf', '--root', '--scan-tests', '--schema', '--security-sensitive', '--skip-doctor',
  '--skip-install', '--source', '--sources', '--staged', '--stale-threshold', '--stdout-only', '--target',
  '--task', '--tidy-skipped', '--transport', '--triggers', '--ttl-minutes', '--verbose', '--version',
  '--window-minutes', '--write', '--yes', '-h', '-v',
]);

export const KNOWN_FORMATS: ReadonlySet<string> = new Set(['text', 'json', 'markdown']);
