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
 *   several under test (hono), not a Cloudflare Worker;
 * - a repository with no package.json is named by its own manifest
 *   (pyproject.toml, go.mod, Cargo.toml), never as a TypeScript app.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

interface DepContext {
  source: string;
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const SUPPORTING_DIR = /^(examples?|samples?|demos?|playground|tests?|__tests__|fixtures?|e2e|bench|benchmarks?|runtime-tests)$/i;

/** True for a package.json that sits in an examples, tests or benchmarks directory. */
export function isSupportingPackage(source: string): boolean {
  return path.dirname(source).split(/[\\/]/).some((segment) => SUPPORTING_DIR.test(segment));
}

/** The packages that are the product: everything not under an examples or tests directory. */
export function productContexts<T extends DepContext>(contexts: T[]): T[] {
  return contexts.filter((ctx) => !isSupportingPackage(ctx.source));
}

function collect(contexts: DepContext[], fields: Array<'dependencies' | 'devDependencies' | 'peerDependencies'>): Set<string> {
  // Packages this repository defines: depending on one of them is not a stack choice.
  const own = new Set(contexts.map((ctx) => ctx.name).filter((name): name is string => !!name));
  const names = new Set<string>();
  for (const ctx of productContexts(contexts)) {
    for (const field of fields) {
      for (const dep of Object.keys(ctx[field] || {})) {
        if (!own.has(dep)) names.add(dep);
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

/** Repo-relative path of the first wrangler config in the root or a product package, if any. */
export function findWranglerConfig(contexts: DepContext[]): string | undefined {
  const dirs = new Set(['.', ...productContexts(contexts).map((ctx) => path.dirname(ctx.source))]);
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
