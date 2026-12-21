/**
 * #496: scaffolds pinned @stackbilt/cli ^0.10.0 and @stackbilt/contracts ^0.8.0
 * (on 0.x a caret stops at the next minor, so every scaffold installed 0.8.0),
 * and the contract stub said to run `npx @stackbilt/contracts generate`, which
 * does not exist: the package has no bin.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildScaffold, materializeScaffold } from '../index';
import { STACKBILT_AUDIT_CHAIN_RANGE, STACKBILT_CLI_RANGE, STACKBILT_CONTRACTS_RANGE, STACKBILT_LLM_PROVIDERS_RANGE, ZOD_RANGE } from '../first-party-versions';

const ROOT = path.resolve(__dirname, '../../../..');
const CHECK = path.join(ROOT, 'scripts/check-scaffold-pins.mjs');

function scaffoldPackageJson(intention: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } {
  const result = buildScaffold(intention);
  const pkg = result.files.find(f => f.path === 'package.json');
  expect(pkg, 'package.json scaffolded').toBeDefined();
  return JSON.parse(pkg!.content);
}

describe('first-party version pins (#496)', () => {
  it('pins @stackbilt/cli to the version this monorepo releases', () => {
    const cli = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/cli/package.json'), 'utf-8')) as { version: string };
    expect(STACKBILT_CLI_RANGE).toBe(`^${cli.version}`);
  });

  // 0.17.0 (2026-12-20): the starter type-checks against it, and every export it names is still there.
  it('pins @stackbilt/contracts at 0.17.0 or later', () => {
    const [major, minor, patch] = STACKBILT_CONTRACTS_RANGE.replace(/^\^/, '').split('.').map(Number);
    expect(STACKBILT_CONTRACTS_RANGE.startsWith('^')).toBe(true);
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(17 * 1e3);
  });

  it.each([
    'SaaS billing dashboard with Stripe integration, user management, usage analytics',
    'Build a Stripe webhook handler with HMAC verification and event routing',
    'Nightly cron job that aggregates usage data daily',
  ])('buildScaffold and materializeScaffold write the shared pins: %s', intention => {
    // buildScaffold's package.json comes from codegen, with @stackbilt/contracts backfilled.
    const built = scaffoldPackageJson(intention);
    expect(built.dependencies?.['@stackbilt/contracts']).toBe(STACKBILT_CONTRACTS_RANGE);
    expect(built.dependencies?.zod).toBe(ZOD_RANGE);

    // materializeScaffold (public) writes its own package.json with both packages.
    const { files } = materializeScaffold(buildScaffold(intention).facts);
    const materialized = JSON.parse(files.find(f => f.path === 'package.json')!.content) as typeof built;
    expect(materialized.devDependencies?.['@stackbilt/cli']).toBe(STACKBILT_CLI_RANGE);
    expect(materialized.devDependencies?.['@stackbilt/contracts']).toBe(STACKBILT_CONTRACTS_RANGE);
    expect(materialized.dependencies?.zod).toBe(ZOD_RANGE);
  });

  it('an audit-trail scaffold pins @stackbilt/audit-chain from the same place', () => {
    const intention = 'HIPAA compliant patient records API with a tamper-evident audit trail';
    const { files } = materializeScaffold(buildScaffold(intention).facts);
    const pkg = JSON.parse(files.find(f => f.path === 'package.json')!.content) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies?.['@stackbilt/audit-chain']).toBe(STACKBILT_AUDIT_CHAIN_RANGE);
  });

  it('an LLM scaffold pins @stackbilt/llm-providers from the same place', () => {
    const intention = 'Support chatbot that answers customer questions with an LLM';
    const { files } = materializeScaffold(buildScaffold(intention).facts);
    const pkg = JSON.parse(files.find(f => f.path === 'package.json')!.content) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies?.['@stackbilt/llm-providers']).toBe(STACKBILT_LLM_PROVIDERS_RANGE);
  });

  it('the contract stub names real exports, not a command that does not exist or a deprecated generator', () => {
    const result = buildScaffold('SaaS billing dashboard with Stripe integration, user management, usage analytics');
    const contract = result.files.find(f => f.path.startsWith('src/contracts/'));
    expect(contract, 'contract stub scaffolded').toBeDefined();
    expect(contract!.content).not.toContain('npx @stackbilt/contracts');
    // generateRoutes is @deprecated in contracts 0.14.1 in favour of toHonoRouter.
    expect(contract!.content).not.toContain('generateRoutes');
    expect(contract!.content).toContain("toHonoRouter from '@stackbilt/contracts/hono'");
    // hono is only an optional peer of @stackbilt/contracts, and scaffolds without an API lack it.
    expect(contract!.content).toContain('it needs the hono package');
    expect(contract!.content).toContain('generateSQL');
  });
});

describe('scripts/check-scaffold-pins.mjs (#496)', () => {
  const bare = (range: string): number[] => range.replace(/^\^/, '').split('.').map(Number);
  const CONTRACTS = bare(STACKBILT_CONTRACTS_RANGE);
  const AUDIT_CHAIN = bare(STACKBILT_AUDIT_CHAIN_RANGE);
  const LLM_PROVIDERS = bare(STACKBILT_LLM_PROVIDERS_RANGE);
  /** Runs the check offline: every pinned package's latest version is given. */
  const check = (contracts: number[] | string, auditChain: number[] | string = AUDIT_CHAIN, llmProviders: number[] | string = LLM_PROVIDERS) => {
    const v = (x: number[] | string) => (typeof x === 'string' ? x : x.join('.'));
    return spawnSync(process.execPath, [
      CHECK,
      '--latest', `@stackbilt/contracts@${v(contracts)}`,
      '--latest', `@stackbilt/audit-chain@${v(auditChain)}`,
      '--latest', `@stackbilt/llm-providers@${v(llmProviders)}`,
    ], { encoding: 'utf-8' });
  };

  it('passes when every pin takes its latest version', () => {
    expect(check(CONTRACTS).status).toBe(0);
    expect(check([CONTRACTS[0], CONTRACTS[1], CONTRACTS[2] + 5]).status).toBe(0);
  });

  it('fails when a package publishes a minor or major its 0.x caret does not take', () => {
    const next = check([CONTRACTS[0], CONTRACTS[1] + 1, 0]);
    expect(next.status).toBe(1);
    expect(next.stderr).toContain('Raise STACKBILT_CONTRACTS_RANGE');
    expect(check([CONTRACTS[0] + 1, 0, 0]).status).toBe(1);
    const audit = check(CONTRACTS, [AUDIT_CHAIN[0], AUDIT_CHAIN[1] + 1, 0]);
    expect(audit.status).toBe(1);
    expect(audit.stderr).toContain('Raise STACKBILT_AUDIT_CHAIN_RANGE');
    // On 1.x and later a caret takes every minor but not the next major.
    expect(check(CONTRACTS, AUDIT_CHAIN, [LLM_PROVIDERS[0], LLM_PROVIDERS[1] + 27, 0]).status).toBe(0);
    const llm = check(CONTRACTS, AUDIT_CHAIN, [LLM_PROVIDERS[0] + 1, 0, 0]);
    expect(llm.status).toBe(1);
    expect(llm.stderr).toContain('Raise STACKBILT_LLM_PROVIDERS_RANGE');
  });

  it('fails when the pinned version is newer than any published one, and exits 2 when it cannot tell', () => {
    expect(check('0.0.1').status).toBe(1);
    expect(check('not-a-version').status).toBe(2);
  });

  it.each([
    [['--latest=0.15.0']],
    [['--latest']],
    [['--bogus']],
    [['--latest', '@stackbilt/not-pinned@1.0.0']],
  ])('rejects arguments it does not know with exit 2, never falling back to npm: %j', argv => {
    expect(spawnSync(process.execPath, [CHECK, ...argv], { encoding: 'utf-8' }).status).toBe(2);
  });
});
