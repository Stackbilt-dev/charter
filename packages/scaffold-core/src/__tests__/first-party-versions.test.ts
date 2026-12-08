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
import { STACKBILT_CLI_RANGE, STACKBILT_CONTRACTS_RANGE } from '../first-party-versions';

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

  it('pins @stackbilt/contracts at 0.14.1 or later', () => {
    const [major, minor, patch] = STACKBILT_CONTRACTS_RANGE.replace(/^\^/, '').split('.').map(Number);
    expect(STACKBILT_CONTRACTS_RANGE.startsWith('^')).toBe(true);
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(14 * 1e3 + 1);
  });

  it.each([
    'SaaS billing dashboard with Stripe integration, user management, usage analytics',
    'Build a Stripe webhook handler with HMAC verification and event routing',
    'Nightly cron job that aggregates usage data daily',
  ])('buildScaffold and materializeScaffold write the shared pins: %s', intention => {
    // buildScaffold's package.json comes from codegen, with @stackbilt/contracts backfilled.
    const built = scaffoldPackageJson(intention);
    expect(built.dependencies?.['@stackbilt/contracts']).toBe(STACKBILT_CONTRACTS_RANGE);

    // materializeScaffold (public) writes its own package.json with both packages.
    const { files } = materializeScaffold(buildScaffold(intention).facts);
    const materialized = JSON.parse(files.find(f => f.path === 'package.json')!.content) as typeof built;
    expect(materialized.devDependencies?.['@stackbilt/cli']).toBe(STACKBILT_CLI_RANGE);
    expect(materialized.devDependencies?.['@stackbilt/contracts']).toBe(STACKBILT_CONTRACTS_RANGE);
  });

  it('the contract stub names real generators, not a command that does not exist', () => {
    const result = buildScaffold('SaaS billing dashboard with Stripe integration, user management, usage analytics');
    const contract = result.files.find(f => f.path.startsWith('src/contracts/'));
    expect(contract, 'contract stub scaffolded').toBeDefined();
    expect(contract!.content).not.toContain('npx @stackbilt/contracts');
    expect(contract!.content).toContain('generateSQL');
  });
});

describe('scripts/check-scaffold-pins.mjs (#496)', () => {
  const run = (latest: string) => spawnSync(process.execPath, [CHECK, '--latest', latest], { encoding: 'utf-8' });

  it('passes when the pin takes the latest contracts version', () => {
    const pinned = STACKBILT_CONTRACTS_RANGE.replace(/^\^/, '');
    const [major, minor, patch] = pinned.split('.').map(Number);
    expect(run(pinned).status).toBe(0);
    expect(run(`${major}.${minor}.${patch + 5}`).status).toBe(0);
  });

  it('fails when contracts publishes a minor or major the 0.x caret does not take', () => {
    const [major, minor] = STACKBILT_CONTRACTS_RANGE.replace(/^\^/, '').split('.').map(Number);
    const next = run(`${major}.${minor + 1}.0`);
    expect(next.status).toBe(1);
    expect(next.stderr).toContain('Raise STACKBILT_CONTRACTS_RANGE');
    expect(run(`${major + 1}.0.0`).status).toBe(1);
  });

  it('fails when the pinned version is newer than any published one, and exits 2 when it cannot tell', () => {
    expect(run('0.0.1').status).toBe(1);
    expect(run('not-a-version').status).toBe(2);
  });
});
