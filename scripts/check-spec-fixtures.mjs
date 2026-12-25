#!/usr/bin/env node
// Compares Charter's copy of the ADF spec's conformance fixtures with the
// spec's main branch (#550), so that a new or changed fixture is noticed.
//
//   node scripts/check-spec-fixtures.mjs              # asks GitHub
//   node scripts/check-spec-fixtures.mjs --from <dir> # compares with HEAD of a local checkout of adf-spec/adf
//   node scripts/check-spec-fixtures.mjs --write      # takes the fixtures over; also with --from
//
// Every file below conformance/ is a fixture file, whatever its level or name,
// except a README.md or .gitignore above the fixture folders. Files are
// compared and copied byte for byte, as the spec's repository stores them.
//
// With --from, the files come from the commit, not from the working tree, so
// --write refuses when conformance/ there has uncommitted changes. When the
// checkout cannot show that the commit is on the spec's main branch, --write
// says so in SOURCE.json ("unconfirmed").
//
// Exit codes: 0 the copy is up to date, 1 it is not, 2 could not check. With
// --write: 0 the copy was updated or needed nothing, 2 nothing was written.
//
// For tests: --to <dir> names the copy, and SPEC_FIXTURES_API_URL and
// SPEC_FIXTURES_RAW_URL stand in for api.github.com and
// raw.githubusercontent.com (GITHUB_TOKEN is not sent to those).
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY = "adf-spec/adf";
const API = process.env.SPEC_FIXTURES_API_URL;
const RAW = process.env.SPEC_FIXTURES_RAW_URL;
/** Prose and git's own files above the fixture folders: in conformance/ or in a level's folder. */
const NOT_A_FIXTURE = /^conformance\/(?:[^/]+\/)?(?:README\.md|\.gitignore)$/;
const GIT_OUTPUT = { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] };

/** Ends the run with exit code 2 and this message. */
class CouldNotCheck extends Error {}
function fail(message) {
  throw new CouldNotCheck(message);
}

/** Git's hash of a file's bytes. */
function blobSha(bytes) {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Every file below `dir`, as paths relative to it with `/`. */
function filesBelow(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(dir.length + 1).replaceAll("\\", "/"));
}

/** Removes the folders below `dir` that hold no file. */
function removeEmptyFolders(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = join(dir, entry.name);
    removeEmptyFolders(folder);
    if (readdirSync(folder).length === 0) rmdirSync(folder);
  }
}

/** A path from the spec may only name a file below conformance/, in a way that means the same on every system. */
function refuseUnsafe(path) {
  const unsafe = path.includes("\\") || /^(?:\/|[A-Za-z]:)/.test(path) || /[\0-\x1f]/.test(path)
    || path.split("/").some((part) => part === "" || part === "." || part === "..");
  if (unsafe) fail(`the spec has a file at ${JSON.stringify(path)}, which is not a path this copies (no "..", absolute path or backslash). Nothing was written.`);
}

/** The fixture files among a commit's entries below conformance/, and the files left out. */
function select(entries) {
  const files = [];
  const skipped = [];
  for (const entry of entries) {
    refuseUnsafe(entry.path);
    if (NOT_A_FIXTURE.test(entry.path)) skipped.push(entry.path);
    else if (!/^100(?:644|755)$/.test(entry.mode)) fail(`${entry.path} in the spec is not a regular file (mode ${entry.mode}). Nothing was written.`);
    else files.push(entry);
  }
  return { files, skipped };
}

async function get(url, type) {
  const token = /^https:\/\/(?:api\.github|raw\.githubusercontent)\.com\//.test(url) ? process.env.GITHUB_TOKEN : undefined;
  const response = await fetch(url, {
    headers: { "User-Agent": "charter-ci", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  }).catch((error) => {
    throw new Error(`${url} did not answer: ${error.cause?.message || error.message}`);
  });
  if (!response.ok) {
    const limit = !token && (response.status === 403 || response.status === 429) ? " (without GITHUB_TOKEN, GitHub allows 60 calls an hour)" : "";
    throw new Error(`${url} answered ${response.status}${limit}`);
  }
  return type === "json" ? response.json() : Buffer.from(await response.arrayBuffer());
}

/** The spec's main branch on GitHub: the commit, and each fixture file with its hash and a way to read it. */
async function readFromGitHub() {
  const api = `${API ?? "https://api.github.com"}/repos/${REPOSITORY}`;
  const { sha: commit } = await get(`${api}/commits/main`, "json");
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("GitHub named no commit for main");
  const { tree, truncated } = await get(`${api}/git/trees/${commit}?recursive=1`, "json");
  if (truncated || !Array.isArray(tree)) throw new Error("GitHub sent only a part of the file list");
  const entries = tree.filter((entry) => entry.type !== "tree" && entry.path.startsWith("conformance/"));
  const { files, skipped } = select(entries);
  const raw = `${RAW ?? "https://raw.githubusercontent.com"}/${REPOSITORY}/${commit}`;
  for (const file of files) file.read = () => get(`${raw}/${file.path.split("/").map(encodeURIComponent).join("/")}`);
  return { commit, files, skipped };
}

/** HEAD of a local checkout: the same, with the files as the commit has them. */
function readFromCheckout(from, write) {
  const git = (...args) => execFileSync("git", ["-C", from, ...args], GIT_OUTPUT);
  if (git("rev-parse", "--show-prefix").toString().trim() !== "") throw new Error(`${from} is not the top folder of a checkout`);
  const commit = git("rev-parse", "--verify", "HEAD^{commit}").toString().trim();
  const uncommitted = git("status", "--porcelain", "--untracked-files=all", "--", "conformance").toString().trim();
  if (uncommitted && write) {
    fail(`conformance/ in ${from} has uncommitted changes, so no commit has what would be copied. Commit or discard them first. Nothing was written.\n${uncommitted}`);
  }
  if (uncommitted) console.error(`check-spec-fixtures: note: conformance/ in ${from} has uncommitted changes. This compares with the commit ${commit.slice(0, 7)}, without them.`);
  const entries = git("ls-tree", "-r", "-z", "--full-tree", "HEAD", "--", "conformance/").toString("utf8").split("\0").filter(Boolean).map((line) => {
    const [mode, , sha] = line.slice(0, line.indexOf("\t")).split(" ");
    return { mode, sha, path: line.slice(line.indexOf("\t") + 1) };
  });
  const { files, skipped } = select(entries);
  for (const file of files) file.read = async () => git("cat-file", "blob", file.sha);
  return { commit, files, skipped, unconfirmed: notOnMain(from, commit) };
}

/** Why the checkout does not show that `commit` is on the spec's main branch, or undefined when it does. */
function notOnMain(from, commit) {
  const urls = spawnSync("git", ["-C", from, "config", "--get-regexp", "^remote\\..*\\.url$"], { encoding: "utf8" }).stdout ?? "";
  const remotes = [...urls.matchAll(/^remote\.(.+)\.url (.*)$/gm)]
    .filter(([, , url]) => /github\.com[:/]adf-spec\/adf(?:\.git)?\/?$/i.test(url.trim()))
    .map(([, name]) => name);
  if (remotes.length === 0) return `the checkout has no remote for github.com/${REPOSITORY}`;
  const onMain = remotes.some((name) =>
    spawnSync("git", ["-C", from, "merge-base", "--is-ancestor", commit, `refs/remotes/${name}/main`], { stdio: "ignore" }).status === 0);
  return onMain ? undefined : `the commit is not in main of ${REPOSITORY} as the checkout last fetched it`;
}

function sourceJson(spec) {
  return `${JSON.stringify({
    repository: `https://github.com/${REPOSITORY}`,
    commit: spec.commit,
    ...(spec.unconfirmed ? { unconfirmed: `Not known to be on main of ${REPOSITORY}: ${spec.unconfirmed}.` } : {}),
    license: "Apache-2.0, Copyright 2026 Stackbilt LLC",
    update: "node scripts/check-spec-fixtures.mjs --write",
  }, null, 2)}\n`;
}

/** The exit code. */
async function main() {
  const args = process.argv.slice(2);
  let from;
  let copy = join(root, "packages/adf/src/__tests__/__fixtures__/adf-spec");
  let write = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--write") write = true;
    else if (args[i] === "--from" && args[i + 1]) from = resolve(args[++i]);
    else if (args[i] === "--to" && args[i + 1]) copy = resolve(args[++i]);
    else fail(`unexpected argument ${JSON.stringify(args[i])}. Usage: check-spec-fixtures.mjs [--from <dir>] [--write]`);
  }

  let spec;
  try {
    spec = from ? readFromCheckout(from, write) : await readFromGitHub();
  } catch (error) {
    if (error instanceof CouldNotCheck) throw error;
    fail(`could not read the spec: ${error.stderr?.toString().trim() || error.message}`);
  }
  if (spec.files.length === 0) fail("the spec has no fixtures where this looks for them");
  const at = `${REPOSITORY} at ${spec.commit.slice(0, 7)}`;
  const leftOut = spec.skipped.length ? ` Not copied: ${spec.skipped.join(", ")}.` : "";

  const copied = new Map(filesBelow(join(copy, "conformance")).map((path) => {
    const name = `conformance/${path}`;
    return [name, blobSha(readFileSync(join(copy, name)))];
  }));
  const wanted = new Set(spec.files.map((file) => file.path));
  const changed = spec.files.filter((file) => copied.has(file.path) && copied.get(file.path) !== file.sha);
  const missing = spec.files.filter((file) => !copied.has(file.path));
  const extra = [...copied.keys()].filter((path) => !wanted.has(path));

  const sourceFile = join(copy, "SOURCE.json");
  const source = existsSync(sourceFile) ? readFileSync(sourceFile, "utf8") : "";
  if (changed.length + missing.length + extra.length === 0) {
    console.log(`check-spec-fixtures: ${spec.files.length} files match ${at}.${leftOut}`);
    // The files are those of this commit too: say so when that puts a confirmed commit on record
    if (write && !spec.unconfirmed && source !== sourceJson(spec)) {
      writeFileSync(sourceFile, sourceJson(spec));
      console.log(`check-spec-fixtures: recorded the commit in SOURCE.json.`);
    }
    return 0;
  }
  for (const { path } of changed) console.log(`  changed: ${path}`);
  for (const { path } of missing) console.log(`  new:     ${path}`);
  for (const path of extra) console.log(`  removed: ${path}`);

  if (!write) {
    console.error(`check-spec-fixtures: the copy differs from ${at}. Run: node scripts/check-spec-fixtures.mjs --write, and then the tests.`);
    return 1;
  }

  // Everything is read before anything is written, so a failure leaves the copy as it was
  const contents = [];
  for (const file of [...changed, ...missing]) {
    let content;
    try {
      content = await file.read();
    } catch (error) {
      fail(`could not read ${file.path} of ${at}: ${error.stderr?.toString().trim() || error.message}. Nothing was written.`);
    }
    if (blobSha(content) !== file.sha) fail(`${file.path} of ${at} is not the file the commit names. Nothing was written.`);
    const target = resolve(copy, file.path);
    if (!target.startsWith(join(copy, "conformance") + sep)) fail(`${file.path} would be written outside the copy. Nothing was written.`);
    contents.push([target, content]);
  }
  // Removals first: a file can become a folder, and a folder a file
  for (const path of extra) rmSync(join(copy, path));
  if (existsSync(join(copy, "conformance"))) removeEmptyFolders(join(copy, "conformance"));
  for (const [target, content] of contents) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  writeFileSync(sourceFile, sourceJson(spec));
  console.log(`check-spec-fixtures: wrote the fixtures of ${at}.${leftOut}`);
  if (spec.unconfirmed) console.error(`check-spec-fixtures: warning: ${spec.unconfirmed}. SOURCE.json says so.`);
  return 0;
}

// No process.exit(): right after a fetch it can crash Node on Windows (an assertion on a handle that is closing)
try {
  process.exitCode = await main();
} catch (error) {
  console.error(`check-spec-fixtures: ${error instanceof CouldNotCheck ? error.message : `could not check: ${error.stack ?? error}`}`);
  process.exitCode = 2;
}
