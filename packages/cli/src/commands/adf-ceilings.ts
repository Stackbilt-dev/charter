/**
 * Shared metric measurement for manifest METRICS sources.
 *
 * `adf evidence --auto-measure` (the CI gate) and `adf context --files`
 * (pre-edit headroom, #443) both measure through this module, so the number
 * an agent sees before editing is the number the gate enforces.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf, validateConstraints } from '@stackbilt/adf';
import type { Manifest, MetricSource, ConstraintStatus } from '@stackbilt/adf';
import { aiParentDir, fromMsysPath, relativizeFileReadings, resolvePathTokenRoot } from './adf-path-tokens';

export interface AutoMeasurement {
  metric: string;
  path: string;
  lines: number | null;
  error?: string;
}

export interface FileCeiling {
  file: string;
  metric: string;
  value: number;
  ceiling: number;
  headroom: number;
  status: ConstraintStatus;
  module: string;
}

/**
 * Line count exactly as the evidence gate counts it: split on '\n', so a
 * trailing newline counts as one extra line. Returns null when the file is missing.
 */
export function measureLines(filePath: string): number | null {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf-8').split('\n').length;
}

/** Measure every manifest METRICS source. Metric keys are lowercased. */
export function measureMetricSources(metrics: MetricSource[]): AutoMeasurement[] {
  return metrics.map((ms) => {
    const metric = ms.key.toLowerCase();
    const lines = measureLines(ms.path);
    return lines === null
      ? { metric, path: ms.path, lines: null, error: 'file not found' }
      : { metric, path: ms.path, lines };
  });
}

/**
 * `measureMetricSources` for the evidence gate: a source that exists but
 * cannot be read throws an error naming the metric and its METRICS path.
 */
export function measureGateSources(metrics: MetricSource[]): AutoMeasurement[] {
  return metrics.flatMap((ms) => {
    try {
      return measureMetricSources([ms]);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`Cannot measure ${ms.key.toLowerCase()}: its METRICS source ${ms.path} could not be read (${why})`);
    }
  });
}

export interface FileCeilingOptions {
  /** Directory the requested files are resolved against. Defaults to `process.cwd()`. */
  cwd?: string;
  /**
   * Repo root that `file` is shown relative to. When omitted, `file` is the
   * manifest METRICS path as written. Requested files are always matched
   * through the repo root (this one, or the memoized git root of `aiDir`).
   */
  root?: string;
}

/** Absolute comparison key; case-insensitive on Windows, `\` accepted everywhere. */
function pathKey(base: string, p: string): string {
  const abs = path.resolve(base, process.platform === 'win32' ? fromMsysPath(p) : p.replace(/\\/g, '/'));
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

/**
 * Comparison keys for one path: its repo-relative forms from
 * `relativizeFileReadings` (the same resolver path tokens and rule locations
 * use, so every part of the answer reads a file the same way from any cwd;
 * both readings of an ambiguous new file), or its absolute form when it
 * lies outside the repo.
 */
function fileKeys(root: string, cwd: string, project: string, p: string): string[] {
  const rels = relativizeFileReadings(p, root, cwd, project);
  if (rels.length === 0) return [`abs:${pathKey(cwd, p)}`];
  return rels.map(rel => `rel:${process.platform === 'win32' ? rel.toLowerCase() : rel}`);
}

/**
 * For each requested file that a manifest METRICS source points at, report
 * its live value against the ceiling declared in the owning ADF module.
 * Files with no metric, missing files, and metrics with no declared ceiling
 * produce no entry.
 *
 * METRICS paths are read relative to the directory holding the `.ai/` dir
 * (with the default `--ai-dir .ai` that is cwd, as for `adf evidence`), so
 * the answer does not change when run from a subdirectory with `--ai-dir ../.ai`.
 * Requested files go through `relativizeFileReadings` (see `fileKeys`), so a
 * repo-relative path passed from a subdirectory or over MCP (any cwd) still
 * finds its ceiling, and so does a path written from the `.ai/` parent when
 * that is below the git root (a monorepo package with its own `.ai/`, #460).
 * A new file with two readings is matched on both. Both sides are compared
 * in one canonical form: repo-relative, case-folded on Windows.
 */
export function computeFileCeilings(
  aiDir: string,
  manifest: Manifest,
  files: string[],
  options: FileCeilingOptions = {},
): FileCeiling[] {
  const cwd = options.cwd ?? process.cwd();
  const metricBase = aiParentDir(aiDir, cwd);
  const root = options.root ?? resolvePathTokenRoot(aiDir, cwd);
  // Requested files missing under cwd are looked up from metricBase first,
  // so a path written the way METRICS writes it finds its source from any cwd.
  const keys = (p: string): string[] => fileKeys(root, cwd, metricBase, p);
  const wanted = new Set(files.flatMap(keys));
  const sources = manifest.metrics.filter((ms) => keys(path.resolve(metricBase, ms.path)).some(k => wanted.has(k)));
  if (sources.length === 0) return [];

  const modules = [...new Set([...manifest.defaultLoad, ...manifest.onDemand.map((m) => m.path)])];
  const docs: Array<{ module: string; doc: ReturnType<typeof parseAdf> }> = [];
  for (const mod of modules) {
    // join, not resolve: a module path from the manifest must not leave the disk (`//host/x.adf`).
    const modPath = path.join(path.resolve(cwd, aiDir), mod);
    if (!fs.existsSync(modPath)) continue;
    try {
      docs.push({ module: mod, doc: parseAdf(fs.readFileSync(modPath, 'utf-8')) });
    } catch {
      // An unparseable module cannot declare a ceiling; other commands report the parse error.
    }
  }

  const results: FileCeiling[] = [];
  for (const ms of sources) {
    const metric = ms.key.toLowerCase();
    const abs = path.resolve(metricBase, ms.path);
    const value = measureLines(abs);
    if (value === null) continue;
    const file = options.root ? displayFrom(options.root, abs) : ms.path;
    for (const { module, doc } of docs) {
      const hit = validateConstraints(doc, { [metric]: value }, module)
        .constraints.find((c) => c.metric === metric);
      if (!hit) continue;
      results.push({
        file,
        metric,
        value,
        ceiling: hit.ceiling,
        headroom: hit.ceiling - value,
        status: hit.status,
        module,
      });
      break;
    }
  }
  return results;
}

/**
 * POSIX path of `abs` relative to `root`; absolute when outside it. When the
 * two are spelled through different links (an `--ai-dir` reached through a
 * symlink or junction, against git's real top level), their real paths are
 * compared too.
 */
export function displayFrom(root: string, abs: string): string {
  const inside = (rel: string): boolean => rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  let rel = path.relative(root, abs);
  if (!inside(rel)) {
    try {
      rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(abs));
    } catch {
      // Missing path: keep the spelling as given.
    }
  }
  return (inside(rel) ? rel : abs).split(path.sep).join('/');
}
