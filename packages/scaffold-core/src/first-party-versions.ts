/**
 * Version ranges a scaffolded project pins for Stackbilt's own packages and
 * the ones their starter files need (#496). One place for each, so the
 * materializer and buildScaffold's package.json backfill agree.
 */

/**
 * @stackbilt/cli: the version this monorepo releases. Every package here is
 * released at the same version (release.yml checks it), so this matches
 * packages/cli/package.json; a test fails when a version bump leaves it behind
 * (PUBLISHING.md, Phase 2).
 */
export const STACKBILT_CLI_RANGE = '^3.0.4';

/*
 * The three below are released from their own repos. A caret stops at the next
 * minor on 0.x and at the next major on 1.x and later, so such a release needs
 * the range raised by hand:
 * `pnpm run pins:check` fails until it is (main's CI on push, and the release
 * workflow before anything is published; PUBLISHING.md, Phase 1).
 */

/** @stackbilt/contracts, which the contract starter file imports. 0.17.0: the starter type-checks against it. */
export const STACKBILT_CONTRACTS_RANGE = '^0.17.0';

/** @stackbilt/audit-chain, added when a scaffold needs an audit trail. */
export const STACKBILT_AUDIT_CHAIN_RANGE = '^0.1.0';

/** @stackbilt/llm-providers, added when a scaffold uses an LLM. */
export const STACKBILT_LLM_PROVIDERS_RANGE = '^1.0.0';

/** zod, which the contract starter file imports alongside @stackbilt/contracts. */
export const ZOD_RANGE = '^4.6.6';
