#!/usr/bin/env node
// Fails when a scaffolded project's @stackbilt/contracts range no longer takes
// the latest version on npm (#496). On 0.x a caret stops at the next minor,
// so a new contracts minor needs STACKBILT_CONTRACTS_RANGE raised by hand.
//
//   node scripts/check-scaffold-pins.mjs                 # asks npm for the latest version
//   node scripts/check-scaffold-pins.mjs --latest 0.15.0 # checks a given version instead
//
// Exit codes: 0 in range, 1 out of range, 2 could not check.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = "packages/scaffold-core/src/first-party-versions.ts";
const PACKAGE = "@stackbilt/contracts";

function fail(message, code) {
  console.error(`check-scaffold-pins: ${message}`);
  process.exit(code);
}

function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Whether a version satisfies a caret range, with npm's 0.x rule. */
function caretSatisfies(range, version) {
  const [ma, mi, pa] = range;
  const [vma, vmi, vpa] = version;
  const atLeast = vma !== ma ? vma > ma : vmi !== mi ? vmi > mi : vpa >= pa;
  if (!atLeast) return false;
  if (ma > 0) return vma === ma;
  if (mi > 0) return vma === 0 && vmi === mi;
  return vma === 0 && vmi === 0 && vpa === pa;
}

const source = readFileSync(resolve(root, SOURCE), "utf8");
const pinned = /STACKBILT_CONTRACTS_RANGE\s*=\s*'\^([^']+)'/.exec(source);
const range = pinned && parseVersion(pinned[1]);
if (!range) fail(`no caret STACKBILT_CONTRACTS_RANGE found in ${SOURCE}`, 2);

const args = process.argv.slice(2);
const flag = args.indexOf("--latest");
let latestText;
if (flag !== -1) {
  latestText = args[flag + 1] ?? "";
} else {
  // npm is npm.cmd on Windows, which Node can only start through a shell; the arguments are fixed.
  const result = spawnSync(process.platform === "win32" ? "npm.cmd view @stackbilt/contracts version" : "npm",
    process.platform === "win32" ? [] : ["view", PACKAGE, "version"],
    { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
  if (result.error || result.status !== 0) {
    fail(`npm view ${PACKAGE} version failed: ${result.error?.message ?? result.stderr.trim()}`, 2);
  }
  latestText = result.stdout;
}
const latest = parseVersion(latestText);
if (!latest) fail(`not a version: ${JSON.stringify(latestText)}`, 2);

if (!caretSatisfies(range, latest)) {
  const older = latest[0] < range[0] || (latest[0] === range[0] && (latest[1] < range[1] || (latest[1] === range[1] && latest[2] < range[2])));
  if (older) {
    fail(`scaffolds pin ^${range.join(".")}, but npm's latest ${PACKAGE} is ${latest.join(".")}: the pinned version is not published.`, 1);
  }
  fail(
    `${PACKAGE} ${latest.join(".")} is the latest, but scaffolds pin ^${range.join(".")}, which does not take it. ` +
      `Raise STACKBILT_CONTRACTS_RANGE in ${SOURCE} once scaffolds have been checked against ${latest.join(".")}.`,
    1,
  );
}
console.log(`check-scaffold-pins: ^${range.join(".")} takes ${PACKAGE} ${latest.join(".")}.`);
