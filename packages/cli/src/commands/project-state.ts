/**
 * Project state for the MCP `getProjectState` tool (#441).
 *
 * Validates every manifest module's METRICS against live measurements of the
 * manifest METRICS sources, measured through the same code as
 * `adf evidence --auto-measure` (`measureMetricSources`), so the MCP answer
 * cannot report green while the CI gate fails. Values with no measurable
 * source are labelled as static rather than silently trusted.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf, validateConstraints } from '@stackbilt/adf';
import type { Manifest, ConstraintResult, ConstraintStatus } from '@stackbilt/adf';
import { measureMetricSources } from './adf-ceilings';

export interface ProjectStateMetric {
  metric: string;
  module: string;
  value: number;
  ceiling: number;
  status: ConstraintStatus;
  /** True when `value` was measured live from a manifest METRICS source. */
  measured: boolean;
  /** METRICS source path as written in the manifest, when one is declared. */
  source?: string;
  /** Why a value is static: no METRICS source, or its source could not be read. */
  note?: string;
}

export interface ProjectStateModuleIssues {
  module: string;
  failing: ConstraintResult[];
}

export interface ProjectState {
  /** True when every metric value was measured live (and at least one metric exists). */
  measured: boolean;
  allPassing: boolean;
  failCount: number;
  warnCount: number;
  metrics: ProjectStateMetric[];
  modules: ProjectStateModuleIssues[];
}

const NO_SOURCE_NOTE = 'static value, not measured (no METRICS source in manifest)';

/**
 * Compute project state for `aiDir`. METRICS source paths are resolved
 * against the directory holding the `.ai/` dir, as `computeFileCeilings`
 * does, so the result does not depend on the server's cwd.
 */
export function computeProjectState(aiDir: string, manifest: Manifest): ProjectState {
  const absAi = path.resolve(aiDir);
  const metricBase = path.dirname(absAi);

  const context: Record<string, number> = {};
  const sources = new Map<string, { path: string; error?: string }>();
  const resolved = manifest.metrics.map((ms) => ({ ...ms, path: path.resolve(metricBase, ms.path) }));
  measureMetricSources(resolved).forEach((m, i) => {
    sources.set(m.metric, { path: manifest.metrics[i].path, error: m.error });
    if (m.lines !== null) context[m.metric] = m.lines;
  });

  for (const ms of manifest.networkMetrics ?? []) {
    const metric = ms.key.toLowerCase();
    if (!sources.has(metric)) sources.set(metric, { path: ms.path, error: 'network path, not read' });
  }

  const modulePaths = [...manifest.defaultLoad, ...manifest.onDemand.map((m) => m.path)];
  const metrics: ProjectStateMetric[] = [];
  const modules: ProjectStateModuleIssues[] = [];
  for (const modPath of modulePaths) {
    const fullPath = path.join(absAi, modPath);
    if (!fs.existsSync(fullPath)) continue;
    const doc = parseAdf(fs.readFileSync(fullPath, 'utf-8'));
    const result = validateConstraints(doc, context, modPath);
    for (const c of result.constraints) {
      const src = sources.get(c.metric);
      const measured = c.source === 'context';
      const entry: ProjectStateMetric = {
        metric: c.metric,
        module: modPath,
        value: c.value,
        ceiling: c.ceiling,
        status: c.status,
        measured,
      };
      if (src) entry.source = src.path;
      if (!measured) {
        entry.note = src
          ? `static value, not measured (${src.path}: ${src.error ?? 'not measured'})`
          : NO_SOURCE_NOTE;
      }
      metrics.push(entry);
    }
    const failing = result.constraints.filter((c) => c.status === 'fail' || c.status === 'warn');
    if (failing.length > 0) modules.push({ module: modPath, failing });
  }

  const failCount = metrics.filter((m) => m.status === 'fail').length;
  const warnCount = metrics.filter((m) => m.status === 'warn').length;
  return {
    measured: metrics.length > 0 && metrics.every((m) => m.measured),
    allPassing: failCount === 0,
    failCount,
    warnCount,
    metrics,
    modules,
  };
}

/**
 * Markdown text for the tool response. The pre-#441 lines are kept verbatim
 * (heading, per-module issue blocks, the all-pass sentence); issue lines
 * gain a "(measured)" / "(static value, not measured)" suffix and a
 * Measurement section is appended.
 */
export function formatProjectState(state: ProjectState): string {
  const lines: string[] = ['## Project State\n'];
  const byKey = new Map(state.metrics.map((m) => [`${m.module}\0${m.metric}`, m]));

  for (const mod of state.modules) {
    lines.push(`### ${mod.module} — ${mod.failing.length} issue(s)`);
    for (const c of mod.failing) {
      const m = byKey.get(`${mod.module}\0${c.metric}`);
      const label = m?.measured ? 'measured' : 'static value, not measured';
      lines.push(`- [${c.status.toUpperCase()}] ${c.message} (${label})`);
    }
    lines.push('');
  }

  if (state.modules.length === 0) {
    lines.push('All constraints pass — no violations detected.');
    lines.push('');
  }

  const live = state.metrics.filter((m) => m.measured);
  const stale = state.metrics.filter((m) => !m.measured);
  lines.push('### Measurement');
  lines.push(`measured: ${state.measured}`);
  if (state.metrics.length === 0) {
    lines.push('- No METRICS constraints declared.');
  }
  for (const m of live) {
    lines.push(`- ${m.metric}: ${m.value} / ${m.ceiling} measured from ${m.source} [${m.status.toUpperCase()}]`);
  }
  for (const m of stale) {
    lines.push(`- ${m.metric}: ${m.value} / ${m.ceiling} ${m.note} [${m.status.toUpperCase()}]`);
  }
  return lines.join('\n');
}
