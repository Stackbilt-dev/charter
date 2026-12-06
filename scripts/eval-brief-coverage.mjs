#!/usr/bin/env node
/**
 * eval-brief-coverage.mjs
 *
 * Structural coverage eval for charter context.
 * Runs `charter context --stdout-only` against the local repo and verifies the brief
 * contains all required sections and answers 5 standard agent orientation questions.
 *
 * Does NOT call a live model — tests structural coverage of live output.
 * CI-safe and reproducible.
 *
 * Acceptance: a brief-primed agent should reach first useful action in ≤5 tool calls.
 * This script verifies the brief contains enough information to answer 5 standard
 * orientation questions without any additional tool calls.
 *
 * A heading alone never answers a question (#449): the route check needs every
 * listed route to show its source and to be an implemented route per
 * `charter surface --format json` (scaffold, fixture, example and template
 * routes must be reported as excluded, not listed), and the hotspot check needs
 * at least one hot file with an importer count. "analysis unavailable" fails it.
 */

import { execSync } from 'node:child_process';

/** Body of a `## <name>` section, up to the next `## ` heading. */
function section(brief, name) {
  const start = brief.indexOf(`## ${name}\n`);
  if (start === -1) return null;
  const rest = brief.slice(start + name.length + 4);
  const end = rest.search(/^## /m);
  return end === -1 ? rest : rest.slice(0, end);
}

/** Table body rows (not the header or separator) of a markdown section. */
function tableRows(body) {
  return body
    .split('\n')
    .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l))
    .slice(1)
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}

let surface = null;
try {
  surface = JSON.parse(
    execSync('node packages/cli/dist/bin.js surface --format json', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }),
  );
} catch {
  // A repo with no routes or tables exits 2; the route check then needs the brief to say so.
}

function checkRoutes(brief) {
  const body = section(brief, 'Surface');
  if (body === null) return 'no ## Surface section';
  const count = body.match(/^(\d+) implemented routes across/m);
  if (!count) return 'Surface does not state an implemented-route count';
  const rows = tableRows(body);
  if (Number(count[1]) > 0 && rows.length === 0) return 'implemented routes counted but none listed';
  if (Number(count[1]) === 0 && !/_No implemented routes/.test(body)) return 'zero implemented routes but no explicit statement';
  const implemented = new Set(
    (surface?.routes ?? [])
      .filter((r) => (r.scope ?? 'implemented') === 'implemented')
      .map((r) => `${r.file.replace(/\\/g, '/')}:${r.line}`),
  );
  for (const [method, routePath, , source] of rows) {
    if (!source || !/:\d+$/.test(source)) return `route ${method} ${routePath} has no source path`;
    if (!implemented.has(source)) return `route ${method} ${routePath} (${source}) is not an implemented route`;
  }
  const excluded = (surface?.routes ?? []).filter((r) => (r.scope ?? 'implemented') !== 'implemented').length;
  if (excluded > 0 && !/Not served by this project \(excluded\): .*routes in /.test(body)) {
    return `${excluded} generated/fixture/example/template routes are not reported as excluded`;
  }
  return null;
}

function checkHotspots(brief) {
  const body = section(brief, 'Hotspots');
  if (body === null) return 'no ## Hotspots section';
  if (/analysis unavailable/i.test(body)) return `hotspot analysis unavailable: ${body.trim().split('\n')[0]}`;
  const rows = tableRows(body).filter(([file, importers]) => file && /^\d+$/.test(importers ?? ''));
  if (rows.length === 0) return 'no hot file with an importer count';
  return null;
}

const REQUIRED_SECTIONS = ['## Identity', '## Surface', '## Hotspots', '## Sensitivity', '## Governance', '## See also'];

// 5 standard agent orientation questions — answers must be findable in the brief alone
const ORIENTATION_CHECKS = [
  {
    question: 'What stack/preset is this repo?',
    check: (brief) => /\*\*Stack\*\*:/.test(brief),
    description: 'Brief must contain Stack identity',
  },
  {
    question: 'What HTTP routes does this project expose?',
    check: checkRoutes,
    description: 'Surface must count implemented routes, list each with its source path, and report generated/fixture/example/template routes as excluded',
  },
  {
    question: 'Which files are most load-bearing (hot)?',
    check: checkHotspots,
    description: 'Hotspots must list at least one hot file with its importer count ("analysis unavailable" fails)',
  },
  {
    question: 'What governance modules are loaded by default?',
    check: (brief) => /## Governance/.test(brief) && (/DEFAULT_LOAD/.test(brief) || /No ADF manifest/.test(brief)),
    description: 'Brief must contain Governance/DEFAULT_LOAD',
  },
  {
    question: 'Where are the human-authored rules?',
    check: (brief) => /## See also/.test(brief) && /CLAUDE\.md/.test(brief),
    description: 'Brief must reference CLAUDE.md in See also',
  },
];

let brief;
try {
  brief = execSync('node packages/cli/dist/bin.js context --stdout-only', {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
} catch (err) {
  console.error('eval-brief-coverage: could not run charter context (is CLI built?)');
  console.error(err.message);
  process.exit(1);
}

let passed = 0;
let failed = 0;

console.log('=== charter context eval: orientation coverage ===\n');

// Check all required sections present
for (const heading of REQUIRED_SECTIONS) {
  if (brief.includes(heading)) {
    console.log(`  ✓ Section present: ${heading}`);
    passed++;
  } else {
    console.error(`  ✗ Missing section: ${heading}`);
    failed++;
  }
}

// Check 5 orientation questions answerable from brief alone.
// A check returns true/null to pass, or false/a failure reason to fail.
console.log('\n--- Orientation coverage (≤5 tool calls target) ---');
for (const { question, check, description } of ORIENTATION_CHECKS) {
  const result = check(brief);
  if (result === true || result === null) {
    console.log(`  ✓ Q: "${question}"`);
    passed++;
  } else {
    console.error(`  ✗ Q: "${question}"`);
    console.error(`    Expected: ${description}`);
    if (typeof result === 'string') console.error(`    Found: ${result}`);
    failed++;
  }
}

const total = passed + failed;
console.log(`\nResult: ${passed}/${total} checks passed`);

if (failed > 0) {
  console.error(`\nFAIL: ${failed} coverage check(s) failed.`);
  console.error('Agent orientation coverage insufficient — brief does not answer all 5 standard questions.');
  process.exit(1);
}

console.log('\nPASS: Brief covers all 5 orientation questions. Agent cold-boot cost target is achievable.');
