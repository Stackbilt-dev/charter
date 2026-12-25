/**
 * What counts as evidence of a repository's stack.
 *
 * Detection decides which modules, triggers and patterns bootstrap writes, so a
 * wrong guess becomes a statement about the repository that nobody made. These
 * helpers keep the guess to what the repository shows:
 *
 * - a package under examples/, tests/, benchmarks/ and the like is not the product;
 * - a server or UI framework that is only a devDependency is test tooling
 *   (ky tests its fetch client against express);
 * - a dependency on a package the repository itself defines is not a framework
 *   it is built on (hono's adapters depend on hono);
 * - wrangler as a devDependency with no wrangler config is one runtime among
 *   several under test (hono), not a Cloudflare Worker; nor is a config in a
 *   folder named for a site (website/, docs/) the product's;
 * - a repository with no package.json is named by its own manifest
 *   (pyproject.toml, go.mod, Cargo.toml), never as a TypeScript app.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

interface DepContext {
  source: string;
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Directories that hold packages which are not the product, wherever they stand in the path. */
const SUPPORTING_CONTAINER = /^(examples|samples|demos|playground|playgrounds|tests|__tests__|fixtures|e2e|benchmarks|runtime-tests)$/i;
/** The same in the singular: a container when a package sits inside it, but also an ordinary package name. */
const SUPPORTING_PARENT = /^(example|sample|demo|test|fixture|bench|benchmark)$/i;

/**
 * True for a package.json that sits in an examples, tests or benchmarks
 * directory. `examples/next-app` and `test/fixtures/app` are; a workspace member
 * that is itself called `demo` or `packages/test` is a package like any other.
 */
export function isSupportingPackage(source: string): boolean {
  const segments = path.dirname(source).split(/[\\/]/).filter((s) => s !== '' && s !== '.');
  return segments.some((segment, i) => SUPPORTING_CONTAINER.test(segment) || (i < segments.length - 1 && SUPPORTING_PARENT.test(segment)));
}

/** The packages that are the product: everything not under an examples or tests directory. */
export function productContexts<T extends DepContext>(contexts: T[]): T[] {
  return contexts.filter((ctx) => !isSupportingPackage(ctx.source));
}

/**
 * True when `dep` is a package another package.json of this repository defines:
 * depending on a sibling is not a stack choice. An app that happens to share
 * its framework's name (an app called "hono" that depends on hono) still counts.
 */
function isOwnPackage(contexts: DepContext[], dependant: DepContext, dep: string): boolean {
  return contexts.some((ctx) => ctx !== dependant && ctx.name === dep);
}

function collect(contexts: DepContext[], fields: Array<'dependencies' | 'devDependencies' | 'peerDependencies'>): Set<string> {
  const names = new Set<string>();
  for (const ctx of productContexts(contexts)) {
    for (const field of fields) {
      for (const dep of Object.keys(ctx[field] || {})) {
        if (!isOwnPackage(contexts, ctx, dep)) names.add(dep);
      }
    }
  }
  return names;
}

/** Names the product needs at run time: dependencies and peerDependencies. */
export function runtimeDependencyNames(contexts: DepContext[]): Set<string> {
  return collect(contexts, ['dependencies', 'peerDependencies']);
}

/** Every name the product declares, tooling included. */
export function declaredDependencyNames(contexts: DepContext[]): Set<string> {
  return collect(contexts, ['dependencies', 'peerDependencies', 'devDependencies']);
}

const WRANGLER_CONFIGS = ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'];

// Build output and vendored code, and the folders a repository names for its
// site: `website/wrangler.toml` beside an express API deploys the docs, not the API.
const NOT_A_WORKER_DIR = /^(node_modules|dist|build|coverage|vendor|website|site|www|docs?|documentation)$/i;

/** The root's own folders, one level down: where a repo keeps `worker/wrangler.toml`. Bounded and never recursive. */
function rootSubdirectories(): string[] {
  try {
    return fs.readdirSync(path.resolve('.'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !NOT_A_WORKER_DIR.test(e.name) && !isSupportingPackage(`${e.name}/package.json`))
      .map((e) => e.name)
      .sort()
      .slice(0, 64);
  } catch {
    return [];
  }
}

/**
 * Repo-relative path of the first wrangler config in the root, in a product
 * package, or one folder down (`worker/wrangler.toml`), whatever framework the
 * repository uses. A folder named for a site (`website/`, `docs/`) is not looked in.
 */
export function findWranglerConfig(contexts: DepContext[]): string | undefined {
  const dirs = new Set(['.', ...productContexts(contexts).map((ctx) => path.dirname(ctx.source)), ...rootSubdirectories()]);
  for (const dir of dirs) {
    for (const name of WRANGLER_CONFIGS) {
      const rel = dir === '.' ? name : `${dir.replace(/\\/g, '/')}/${name}`;
      if (fs.existsSync(path.resolve(rel))) return rel;
    }
  }
  return undefined;
}

/** True when the wrangler config turns Node.js APIs on (nodejs_compat), so "no Node APIs" would be false. */
export function wranglerEnablesNode(configPath: string): boolean {
  try {
    return /nodejs_compat|node_compat/.test(fs.readFileSync(path.resolve(configPath), 'utf-8'));
  } catch {
    return false;
  }
}

const UI_LIBRARIES = ['react', 'vue'];
const APP_TOOLING = ['webpack', 'vite', 'parcel', 'react-scripts', '@vue/cli-service', '@vitejs/plugin-react', '@vitejs/plugin-vue', '@rsbuild/core', 'react-dom'];

/**
 * React or Vue that a package lists only under devDependencies, where that
 * package is an application: it is private (never published, so it has no
 * consumers to supply React) or it has an index.html, and it carries a bundler
 * or a renderer. A published library with react in devDependencies is testing
 * against it; a private single-page app is built with it.
 */
export function appUiLibraries(contexts: DepContext[]): Set<string> {
  const found = new Set<string>();
  for (const ctx of productContexts(contexts)) {
    const dev = Object.keys(ctx.devDependencies || {}).filter((dep) => !isOwnPackage(contexts, ctx, dep));
    const dir = path.dirname(ctx.source);
    const isApp = ctx.private === true || fs.existsSync(path.resolve(dir, 'index.html'));
    if (!isApp || !dev.some((dep) => APP_TOOLING.includes(dep))) continue;
    for (const dep of dev) if (UI_LIBRARIES.includes(dep)) found.add(dep);
  }
  return found;
}

const RUST_WEB_FRAMEWORKS = ['axum', 'actix-web', 'rocket', 'warp', 'poem', 'tide', 'salvo', 'tonic'];

/**
 * The web frameworks a Cargo.toml depends on: a key under `[dependencies]`,
 * `[workspace.dependencies]` or `[target.<cfg>.dependencies]`, or a
 * `[dependencies.<name>]` table. Not dev- or build-dependencies, and not a
 * feature that happens to be called `axum`.
 */
export function rustWebFrameworks(cargoToml: string): string[] {
  const found = new Set<string>();
  let table = '';
  for (const raw of cargoToml.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (header) {
      table = header[1].replace(/\s+/g, '');
      const own = /(?:^|\.)dependencies\.([A-Za-z0-9_-]+)$/.exec(table);
      if (own) found.add(own[1]);
      continue;
    }
    // `axum = "0.7"`, and the dotted form: `axum.workspace = true`.
    const key = /^["']?([A-Za-z0-9_-]+)["']?\s*[=.]/.exec(line);
    if (key && /(?:^|\.)dependencies$/.test(table)) found.add(key[1]);
  }
  return RUST_WEB_FRAMEWORKS.filter((name) => found.has(name));
}

/** Manifest file → the language it names, for repositories with no package.json. */
const NATIVE_MANIFESTS: Array<[file: string, language: string]> = [
  ['Cargo.toml', 'rust'],
  ['go.mod', 'go'],
  ['pyproject.toml', 'python'],
  ['setup.py', 'python'],
  ['setup.cfg', 'python'],
  ['requirements.txt', 'python'],
  ['Gemfile', 'ruby'],
  ['pom.xml', 'java'],
  ['build.gradle', 'java'],
  ['build.gradle.kts', 'kotlin'],
  ['composer.json', 'php'],
  ['mix.exs', 'elixir'],
];

export interface NativeLanguage {
  language: string;
  /** The manifest that names it, repo-relative. */
  source: string;
}

/** The languages a repository's root manifests name, one entry per language, first manifest wins. */
export function detectNativeLanguages(): NativeLanguage[] {
  const found: NativeLanguage[] = [];
  for (const [file, language] of NATIVE_MANIFESTS) {
    if (found.some((f) => f.language === language)) continue;
    if (fs.existsSync(path.resolve(file))) found.push({ language, source: file });
  }
  return found;
}
