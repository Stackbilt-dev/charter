#!/usr/bin/env node
// Compares Charter's copy of the ADF spec's conformance fixtures with the
// spec's main branch (#550), so that a new or changed fixture is noticed.
//
//   node scripts/check-spec-fixtures.mjs              # asks GitHub
//   node scripts/check-spec-fixtures.mjs --from <dir> # compares with a local checkout of adf-spec/adf
//   node scripts/check-spec-fixtures.mjs --write      # takes the fixtures over; also with --from
//
// Exit codes: 0 the copy is up to date, 1 it is not, 2 could not check.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COPY = join(root, "packages/adf/src/__tests__/__fixtures__/adf-spec");
const REPOSITORY = "adf-spec/adf";
/** What the tests use: the three levels and the schema, not the prose. */
const WANTED = /^conformance\/(?:schema\.json|(?:parser|resolver|compiler)\/\d{3}-[\w.-]+\/[\w./-]+)$/;

function fail(message) {
  console.error(`check-spec-fixtures: ${message}`);
  process.exit(2);
}

const args = process.argv.slice(2);
let from;
let write = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--write") write = true;
  else if (args[i] === "--from" && args[i + 1]) from = resolve(args[++i]);
  else fail(`unexpected argument ${JSON.stringify(args[i])}. Usage: check-spec-fixtures.mjs [--from <dir>] [--write]`);
}

/** Git's hash of a file, with the line endings the repository stores. */
function blobSha(content) {
  const bytes = Buffer.from(content.toString("utf8").replace(/\r\n/g, "\n"));
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Every file below `dir`, as paths relative to it with `/`. */
function filesBelow(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(dir.length + 1).replaceAll("\\", "/"));
}

async function get(url, type) {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(url, {
    headers: { "User-Agent": "charter-ci", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return type === "json" ? response.json() : Buffer.from(await response.arrayBuffer());
}

/** The spec's fixtures: the commit, and each path with its hash and a way to read it. */
async function readSpec() {
  if (from) {
    const commit = execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const files = filesBelow(from).filter((path) => WANTED.test(path)).map((path) => {
      const content = readFileSync(join(from, path));
      return { path, sha: blobSha(content), read: async () => content };
    });
    return { commit, files };
  }
  const { sha: commit } = await get(`https://api.github.com/repos/${REPOSITORY}/commits/main`, "json");
  const { tree, truncated } = await get(`https://api.github.com/repos/${REPOSITORY}/git/trees/${commit}?recursive=1`, "json");
  if (truncated) throw new Error("GitHub sent only a part of the file list");
  const files = tree.filter((entry) => entry.type === "blob" && WANTED.test(entry.path)).map(({ path, sha }) => ({
    path,
    sha,
    read: () => get(`https://raw.githubusercontent.com/${REPOSITORY}/${commit}/${path}`),
  }));
  return { commit, files };
}

let spec;
try {
  spec = await readSpec();
} catch (error) {
  fail(`could not read the spec: ${error.message}`);
}
if (spec.files.length === 0) fail("the spec has no fixtures where this looks for them");

const copied = new Map(filesBelow(join(COPY, "conformance")).map((path) => {
  const name = `conformance/${path}`;
  return [name, blobSha(readFileSync(join(COPY, name)))];
}));
const wanted = new Map(spec.files.map((file) => [file.path, file]));
const changed = spec.files.filter((file) => copied.has(file.path) && copied.get(file.path) !== file.sha);
const missing = spec.files.filter((file) => !copied.has(file.path));
const extra = [...copied.keys()].filter((path) => !wanted.has(path));

if (changed.length + missing.length + extra.length === 0) {
  console.log(`check-spec-fixtures: ${spec.files.length} files match ${REPOSITORY} at ${spec.commit.slice(0, 7)}.`);
  process.exit(0);
}
for (const { path } of changed) console.log(`  changed: ${path}`);
for (const { path } of missing) console.log(`  new:     ${path}`);
for (const path of extra) console.log(`  removed: ${path}`);

if (!write) {
  console.error(`check-spec-fixtures: the copy differs from ${REPOSITORY} at ${spec.commit.slice(0, 7)}. Run: node scripts/check-spec-fixtures.mjs --write, and then the tests.`);
  process.exit(1);
}
for (const file of [...changed, ...missing]) {
  const target = join(COPY, file.path);
  const content = await file.read();
  if (blobSha(content) !== file.sha) fail(`${file.path} changed while it was read`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content.toString("utf8").replace(/\r\n/g, "\n"));
}
for (const path of extra) rmSync(join(COPY, path));
writeFileSync(join(COPY, "SOURCE.json"), `${JSON.stringify({
  repository: `https://github.com/${REPOSITORY}`,
  commit: spec.commit,
  license: "Apache-2.0, Copyright 2026 Stackbilt LLC",
  update: "node scripts/check-spec-fixtures.mjs --write",
}, null, 2)}\n`);
console.log(`check-spec-fixtures: wrote the fixtures of ${spec.commit.slice(0, 7)}.`);
