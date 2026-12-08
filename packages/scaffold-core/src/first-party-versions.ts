/**
 * Version ranges a scaffolded project pins for Stackbilt's own packages (#496).
 * One place for each, so the materializer and the package.json backfill agree.
 */

/**
 * @stackbilt/cli: the version this monorepo releases. Every package here is
 * released at the same version (release.yml checks it), so this matches
 * packages/cli/package.json; a test fails when a version bump leaves it behind.
 */
export const STACKBILT_CLI_RANGE = '^3.0.0';

/**
 * @stackbilt/contracts, released from its own repo. On 0.x a caret stops at the
 * next minor, so a newer minor needs this raised by hand:
 * `pnpm run pins:check` (run before each release) fails until it is.
 */
export const STACKBILT_CONTRACTS_RANGE = '^0.14.1';
