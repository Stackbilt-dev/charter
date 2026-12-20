#!/usr/bin/env node
// Fails when a scaffolded project's pin for a Stackbilt package released from
// another repo no longer takes that package's latest version on npm (#496).
// On 0.x a caret stops at the next minor, and on 1.x and later at the next
// major, so such a release needs the range in
// packages/scaffold-core/src/first-party-versions.ts raised by hand.
//
//   node scripts/check-scaffold-pins.mjs                    # asks npm for each latest version
//   node scripts/check-scaffold-pins.mjs --latest @stackbilt/contracts@0.15.0 [--latest ...]
//                                                           # uses the given versions; npm for the rest
//
// Exit codes: 0 every pin takes its latest, 1 one does not or is above it, 2 could
// not check. A pin below the latest that names an unpublished version is not
// caught: the range still installs the latest.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = "packages/scaffold-core/src/first-party-versions.ts";
/** Each pin this checks: the constant in SOURCE and the package it pins. */
const PINS = [
  ["STACKBILT_CONTRACTS_RANGE", "@stackbilt/contracts"],
  ["STACKBILT_AUDIT_CHAIN_RANGE", "@stackbilt/audit-chain"],
  ["STACKBILT_LLM_PROVIDERS_RANGE", "@stackbilt/llm-providers"],
];

function fail(message, code) {
  console.error(`check-scaffold-pins: ${message}`);
  process.exit(code);
}

function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? match.slice(1).map(Number) : null;
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Whether a version satisfies a caret range, with npm's 0.x rule. */
function caretSatisfies(range, version) {
  if (compare(version, range) < 0) return false;
  if (range[0] > 0) return version[0] === range[0];
  if (range[1] > 0) return version[0] === 0 && version[1] === range[1];
  return version[0] === 0 && version[1] === 0 && version[2] === range[2];
}

// Arguments: only `--latest <package>@<version>`, repeatable. Anything else is a usage error.
const given = new Map();
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const value = args[i] === "--latest" ? args[++i] : undefined;
  const match = value === undefined ? null : /^(@[^@/\s]+\/[^@\s]+)@(.*)$/.exec(value);
  if (!match) {
    fail(`unexpected argument ${JSON.stringify(args[i] ?? args[i - 1])}. Usage: check-scaffold-pins.mjs [--latest <package>@<version>]...`, 2);
  }
  if (!PINS.some(([, pkg]) => pkg === match[1])) fail(`${match[1]} is not a pin this checks`, 2);
  given.set(match[1], match[2]);
}

function latestFromNpm(pkg) {
  // npm is npm.cmd on Windows, which Node can only start through a shell; the package names are fixed above.
  const windows = process.platform === "win32";
  const result = spawnSync(windows ? `npm.cmd view ${pkg} version` : "npm", windows ? [] : ["view", pkg, "version"], {
    cwd: root,
    encoding: "utf8",
    shell: windows,
  });
  if (result.error || result.status !== 0) {
    fail(`npm view ${pkg} version failed: ${result.error?.message ?? result.stderr.trim()}`, 2);
  }
  return result.stdout;
}

const source = readFileSync(resolve(root, SOURCE), "utf8");
let stale = false;
for (const [constant, pkg] of PINS) {
  const pinned = new RegExp(`${constant}\\s*=\\s*'\\^([^']+)'`).exec(source);
  const range = pinned && parseVersion(pinned[1]);
  if (!range) fail(`no caret ${constant} found in ${SOURCE}`, 2);

  const latestText = given.has(pkg) ? given.get(pkg) : latestFromNpm(pkg);
  const latest = parseVersion(latestText);
  if (!latest) fail(`${pkg}: not a version: ${JSON.stringify(latestText)}`, 2);

  const pin = `^${range.join(".")}`;
  if (caretSatisfies(range, latest)) {
    console.log(`check-scaffold-pins: ${pin} takes ${pkg} ${latest.join(".")}.`);
  } else if (compare(latest, range) < 0) {
    console.error(`check-scaffold-pins: scaffolds pin ${pkg} ${pin}, but npm's latest is ${latest.join(".")}, which is older: check that the pinned version is published.`);
    stale = true;
  } else {
    console.error(
      `check-scaffold-pins: ${pkg} ${latest.join(".")} is the latest, but scaffolds pin ${pin}, which does not take it. ` +
        `Raise ${constant} in ${SOURCE} once scaffolds have been checked against ${latest.join(".")}.`,
    );
    stale = true;
  }
}
process.exit(stale ? 1 : 0);
