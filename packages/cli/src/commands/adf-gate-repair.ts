/**
 * The repair block `charter adf evidence` ends with when a ceiling fails (#448).
 *
 * One entry per failing file: where the number came from, the number and
 * ceiling the gate compared, the module that declares the ceiling, the
 * smallest legitimate repair and the first test to run. Then the command that
 * reruns the gate. When that would not measure a failing metric's file, the
 * entry also has a Measure command that does. Raising a ceiling is the
 * owner's decision and is never offered as a repair.
 *
 * Nothing is measured here. Values come from the gate's own ConstraintResults
 * and files from its own measurements (METRICS paths against the cwd, as
 * `measureMetricSources` reads them), never from the preflight's
 * `computeFileCeilings`, which resolves METRICS paths against the `.ai/`
 * parent and can name a different file (#467 item 8). The hook and CI print
 * this block because they run `adf evidence`; neither renders its own.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ConstraintResult, MetricSource } from '@stackbilt/adf';
import { getFlag } from '../flags';
import { displayFrom } from './adf-ceilings';
import type { AutoMeasurement } from './adf-ceilings';
import { gateRerun, isNotAFile, isRegularFile, measureArgs, posix, realPath } from './adf-gate-rerun';
import type { GateRerun } from './adf-gate-rerun';
import { unmeasuredAdvice } from './adf-gate-unmeasured';
import { resolvePathTokenRoot } from './adf-path-tokens';
import { rankFileTests } from './adf-preflight-parts';
import { sourceFamily } from './first-test';
import { displayName, quoteArg, shownPath } from './shell-quote';
import { UNKNOWN_RUNNER_NOTE } from './test-command';
import { NO_COMMAND } from './test-rank';

export interface GateRepairInput {
  /** The gate's constraints; only the failing ones are used. */
  constraints: ConstraintResult[];
  /** What `--auto-measure` measured; empty without it. */
  autoMeasured: AutoMeasurement[];
  /** Metric names whose values came from --context or --context-file. */
  supplied: string[];
  /** Metrics whose baseline the report calls stale. */
  staleMetrics: string[];
  /** The manifest METRICS entries. */
  metrics: MetricSource[];
  /** METRICS entries that were not read because their path is a network path. */
  networkMetrics?: MetricSource[];
  aiDir: string;
  /** The arguments after `adf evidence`. */
  args: string[];
  cwd?: string;
}

/** Where a failing number came from. */
export type RepairSource = 'measured' | 'supplied' | 'declared';

export interface GateRepairMetric {
  metric: string;
  value: number;
  ceiling: number;
  unit: string;
  /** Path of the module that declares the ceiling; null when unknown. */
  module: string | null;
}

export interface GateRepairTest {
  /** Repo-relative test file. */
  file: string;
  /** Null when the repo does not show that this command runs its tests. */
  command: string | null;
  reason: string;
  /** Set only when the file name cannot go in a command every shell reads alike, as on the preflight's test; `command` is then null. */
  commandNote?: string;
  /**
   * Set only when the test's runner is installed in a folder below the repo
   * root (repo-relative): `command` is then null, since the block's commands
   * are run from the root.
   */
  commandDir?: string;
  /** true when thin git history is the test's only evidence, as on the preflight's test. */
  weak?: true;
}

export interface GateRepairItem {
  source: RepairSource;
  /** The file the gate measured, as METRICS names it (relative to the cwd); null when none was. */
  file: string | null;
  /** The metric's METRICS path, when the failing number did not come from it. */
  unmeasuredFile: string | null;
  metrics: GateRepairMetric[];
  /** Lines to remove from `file` to meet every failing ceiling on it; null when that cannot fix it. */
  linesToRemove: number | null;
  repair: string;
  /** The command that measures `unmeasuredFile` when `rerun` would not; null when there is none. */
  measure: GateRerun | null;
  firstTest: GateRepairTest | null;
  firstTestUnknown: string | null;
}

/** JSON `gateRepair` on a failing run. `lines` is exactly what text output prints. */
export type GateRepair =
  | { items: GateRepairItem[]; ceilingNote: string; rerun: GateRerun; lines: string[] }
  | { error: string; lines: string[] };

/** The gate counts an empty file as one line (`''.split('\n').length`). */
const EMPTY_FILE_LINES = 1;

const CEILING_NOTE = "Changing a ceiling is the owner's decision, not a repair. Do not raise it to pass this gate.";

const lineCount = (n: number): string => `${n} line${n === 1 ? '' : 's'}`;
const unique = (values: string[]): string => [...new Set(values)].join(', ');

function fileKey(abs: string): string {
  const real = realPath(abs);
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** Lines to remove to meet every ceiling, or null when no number of lines can. */
function linesToRemove(metrics: GateRepairMetric[]): number | null {
  if (metrics.some(m => !(m.ceiling >= EMPTY_FILE_LINES))) return null;
  const n = Math.max(...metrics.map(m => Math.ceil(m.value - m.ceiling)));
  return Number.isFinite(n) ? n : null;
}

function measuredItem(file: string, metrics: GateRepairMetric[]): GateRepairItem {
  const n = linesToRemove(metrics);
  const repair = n === null
    ? `removing lines cannot meet this ceiling, because the gate counts even an empty file as ${lineCount(EMPTY_FILE_LINES)}. Ask the owner`
    : `remove ${lineCount(n)} or extract ${n === 1 ? 'it' : 'them'} to another module (this file must end up ${lineCount(n)} shorter, counting any import you add)`;
  return { source: 'measured', file, unmeasuredFile: null, metrics, linesToRemove: n, repair, measure: null, firstTest: null, firstTestUnknown: null };
}

/** Where a METRICS metric's number comes from: the last of its files under `dir`, or null for none. */
function measuredFrom(input: GateRepairInput, metric: string, dir: string): string | null {
  const found = input.metrics
    .filter(ms => ms.key.toLowerCase() === metric)
    .map(ms => path.resolve(dir, ms.path))
    .filter(isRegularFile)
    .pop();
  return found === undefined ? null : fileKey(found);
}

/** What can stop a Measure command for `metric`, run from `from`, from passing once `metric` does. */
function measureNotes(input: GateRepairInput, metric: string, cwd: string, from: string): string[] {
  const notes: string[] = [];
  const autoMeasure = input.args.includes('--auto-measure');
  // Measure gives another metric the same number as this run when its source is the same.
  const others = input.constraints.some((c) => {
    if (c.metric === metric) return false;
    if (c.status === 'fail') return true;
    if (input.supplied.includes(c.metric)) return false;
    const now = autoMeasure ? measuredFrom(input, c.metric, cwd) : null;
    return measuredFrom(input, c.metric, from) !== now;
  });
  if (others) {
    notes.push("Measure is for the metric in its own entry, so read that metric's line under Constraints. Other metrics can still make the command fail (exit 1 with --ci).");
  }
  const unreadable = input.metrics.filter(ms => isNotAFile(path.resolve(from, ms.path)));
  if (unreadable.length > 0) {
    notes.push(`Measure reads every METRICS path, and ${unique(unreadable.map(ms => shownPath(ms.path)))} is not a regular file where it runs. Until the owner corrects that, Measure can exit 2 without checking any metric.`);
  }
  return notes;
}

/**
 * Every command in the block repeats inline --context as given, so a failing
 * value from it has to be replaced by hand. --context-file wins over
 * --context and is read again, so it needs no such note.
 */
function contextNote(items: GateRepairItem[], args: string[]): ((where: string) => string) | null {
  const names = unique(items.filter(i => i.source === 'supplied').flatMap(i => i.metrics.map(m => m.metric)));
  if (!names || getFlag(args, '--context-file')) return null;
  return where => `The --context in ${where} still has the old value for ${names}, so the command fails again as printed. After the repair, replace the old value with the real new value of ${names} before running it. Never make up a value to pass.`;
}

/** A failing number that did not come from measuring a file. */
function unmeasuredItem(input: GateRepairInput, m: GateRepairMetric, source: 'supplied' | 'declared', cwd: string): GateRepairItem {
  const target = `${m.ceiling} [${shownPath(m.unit)}] or less`;
  const module = m.module === null ? 'its module' : shownPath(m.module);
  const paths = input.metrics.filter(ms => ms.key.toLowerCase() === m.metric).map(ms => ms.path);
  const network = (input.networkMetrics ?? []).filter(ms => ms.key.toLowerCase() === m.metric).map(ms => ms.path);
  let unmeasuredFile = paths[paths.length - 1] ?? null;
  let measure: GateRerun | null = null;
  let repair: string;
  if (source === 'supplied') {
    const both = getFlag(input.args, '--context') ? ' (--context is ignored when --context-file is given)' : '';
    const where = getFlag(input.args, '--context-file') ? ` in the --context-file input${both}` : '';
    repair = `bring what ${m.metric} measures to ${target}, then supply its new real value${where}`;
  } else if (paths.length === 0 && network.length > 0) {
    unmeasuredFile = network[network.length - 1];
    repair = `nothing was measured, because the METRICS source ${shownPath(unmeasuredFile)} is a network path, which Charter does not read, so the gate used the number written in ${module}. Ask the owner to name a file in the repository`;
  } else if (paths.length > 0) {
    const looked = input.autoMeasured.some(a => a.metric === m.metric);
    const advice = unmeasuredAdvice(paths, looked, module, input.aiDir, cwd);
    repair = advice.repair;
    unmeasuredFile = advice.path;
    if (advice.measureFrom !== null) {
      const args = measureArgs(input.args, realPath(cwd), advice.measureFrom);
      measure = gateRerun(args, advice.measureFrom, realPath(resolvePathTokenRoot('.ai', cwd)));
      measure.notes.push(...measureNotes(input, m.metric, cwd, advice.measureFrom));
    }
  } else {
    repair = `bring what ${m.metric} measures to ${target}, then record its new real value in ${module}. Editing only the number repairs nothing`;
  }
  return {
    source,
    file: null,
    unmeasuredFile,
    metrics: [m],
    linesToRemove: null,
    repair,
    measure,
    firstTest: null,
    firstTestUnknown: 'no file was measured',
  };
}

/** One item per measured file (however many of its ceilings fail), then one per other failing metric. */
export function repairItems(input: GateRepairInput): GateRepairItem[] {
  const cwd = input.cwd ?? process.cwd();
  const supplied = new Set(input.supplied);
  const byFile = new Map<string, { file: string; metrics: GateRepairMetric[] }>();
  const others: GateRepairItem[] = [];
  for (const c of input.constraints) {
    if (c.status !== 'fail') continue;
    const metric: GateRepairMetric = {
      metric: c.metric,
      value: c.value,
      ceiling: c.ceiling,
      unit: c.unit,
      module: c.module ? path.posix.join(posix(input.aiDir), c.module) : null,
    };
    // When METRICS lists a metric twice, the gate keeps the last file it could measure.
    const hit = c.source === 'context' && !supplied.has(c.metric)
      ? input.autoMeasured.filter(a => a.metric === c.metric && a.lines !== null).pop()
      : undefined;
    if (!hit) {
      others.push(unmeasuredItem(input, metric, c.source === 'context' ? 'supplied' : 'declared', cwd));
      continue;
    }
    const key = fileKey(path.resolve(cwd, hit.path));
    const entry = byFile.get(key) ?? { file: hit.path, metrics: [] };
    entry.metrics.push(metric);
    byFile.set(key, entry);
  }
  return [...[...byFile.values()].map(f => measuredItem(f.file, f.metrics)), ...others];
}

/**
 * True when the preflight's `pnpm exec vitest run` command fits the repo: it
 * has a pnpm lockfile and its root package.json depends on vitest. Elsewhere
 * the block names the test file but not a command to run it.
 */
function usesPnpmVitest(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as Record<string, Record<string, string> | undefined>;
    return fs.existsSync(path.join(root, 'pnpm-lock.yaml')) &&
      Boolean(pkg.devDependencies?.vitest ?? pkg.dependencies?.vitest);
  } catch {
    return false;
  }
}

/** Fill in each measured file's first test from the preflight's direct evidence. */
function addFirstTests(items: GateRepairItem[], cwd: string, root: string): void {
  const measured = items.filter((i): i is GateRepairItem & { file: string } => i.file !== null);
  if (measured.length === 0) return;
  try {
    // Absolute, so the ranking cannot fall back to a same-named file under the root.
    const inputs = measured.map(i => realPath(path.resolve(cwd, i.file)));
    const runnable = usesPnpmVitest(root);
    rankFileTests(root, inputs, inputs).forEach((ranked, i) => {
      const top = ranked.tests[0];
      if (ranked.unknown !== null || !top) measured[i].firstTestUnknown = ranked.unknown ?? 'no test evidence';
      else {
        const test: GateRepairTest = { file: top.file, command: runnable && !top.commandDir ? top.command : null, reason: top.reason };
        // A runner the repository does not name is this block's own "use this repo's own test command".
        if (top.commandNote && top.commandNote !== UNKNOWN_RUNNER_NOTE) test.commandNote = top.commandNote;
        else if (!top.commandNote && top.commandDir) test.commandDir = top.commandDir;
        if (top.weak) test.weak = true;
        measured[i].firstTest = test;
      }
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    for (const item of measured) {
      item.firstTest = null;
      item.firstTestUnknown = `the test search failed: ${why}`;
    }
  }
}

function sourceLine(item: GateRepairItem, cwd: string, root: string): string {
  if (item.file !== null) {
    // Run from a subdirectory, the METRICS path alone would not say which file this is.
    const shown = shownPath(posix(item.file));
    return cwd === root ? shown : `${shown} (from the repo root: ${shownPath(displayFrom(root, realPath(path.resolve(cwd, item.file))))})`;
  }
  const { metric, module } = item.metrics[0];
  return item.source === 'supplied'
    ? `no file was measured; ${metric} was supplied by --context or --context-file`
    : `no file was measured; ${metric} is the number written in ${module === null ? 'its module' : shownPath(module)}`;
}

function numbers(item: GateRepairItem): string {
  return item.metrics.map((m) => {
    if (item.source !== 'measured') return `${m.metric} ${m.value}/${m.ceiling} [${shownPath(m.unit)}]`;
    const declared = /^(lines?|loc)$/i.test(m.unit) ? '' : ` (declared as [${shownPath(m.unit)}], but the gate counts lines)`;
    return `${m.metric} ${m.value}/${m.ceiling} [lines]${declared}`;
  }).join(', ');
}

function firstTestLine(item: GateRepairItem, cwd: string, root: string): string {
  let test = item.firstTest;
  if (!test) return `unknown (${item.firstTestUnknown ?? 'no test evidence'})`;
  const from = cwd === root ? '' : '; from the repo root';
  if (test.weak) test = { ...test, reason: `weak evidence: ${test.reason}` };
  if (test.command) return `${test.command} (${test.reason}${from})`;
  // Its runner is installed in a package below the root: say where, since no command from the root runs it.
  if (test.commandDir) return `${quoteArg(test.file).text} (${test.reason}${from}; run it from ${shownPath(test.commandDir)}${sourceFamily(test.file) === 'js' ? ', whose package.json has its test runner' : ''})`;
  // A name no command can hold is shown as an inert ASCII JSON string, and not as something to run.
  if (test.commandNote) return `no command; the first test is ${displayName(test.file)} (${test.reason}${from}; ${NO_COMMAND})`;
  // Quoted as the command would quote it, so the name can be pasted into one.
  return `${quoteArg(test.file).text} (${test.reason}${from}; use this repo's own test command)`;
}

/** The command, or its arguments when how to start this CLI is not known. */
function commandText(run: GateRerun): string {
  return run.command ?? `not printed; its arguments are: ${run.args}`;
}

function formatRepair(items: GateRepairItem[], rerun: GateRerun, cwd: string, root: string): string[] {
  const out = ['  Repair', '  ------'];
  for (const item of items) {
    out.push(`  Source:      ${sourceLine(item, cwd, root)}`);
    out.push(`  ${item.source === 'measured' ? 'Measured:   ' : 'Value:      '} ${numbers(item)}`);
    out.push(`  Declared in: ${unique(item.metrics.map(m => (m.module === null ? 'unknown' : shownPath(m.module))))}`);
    out.push(`  Repair:      ${item.repair}`);
    if (item.measure) {
      const from = path.resolve(root, item.measure.cwd);
      out.push(`  Measure:     ${commandText(item.measure)}`);
      if (from !== cwd) out.push(`  Measure in:  ${shownPath(posix(from))}`);
      // Each command's notes sit with it, so a note about Measure is not read as one about Rerun.
      for (const note of item.measure.notes) out.push(`  Note:        ${note}`);
    }
    out.push(`  Run first:   ${firstTestLine(item, cwd, root)}`);
    out.push('');
  }
  out.push(`  Ceiling:     ${CEILING_NOTE}`);
  for (const note of rerun.notes) out.push(`  Note:        ${note}`);
  if (rerun.cwd !== '.') out.push(`  Run from:    ${shownPath(rerun.cwd)}`);
  out.push(`  Rerun:       ${commandText(rerun)}`);
  out.push('');
  return out;
}

/**
 * Build the block for a failing run. Never throws: if it cannot be built, the
 * lines say so, and the gate's own failure and exit code stand.
 */
export function buildGateRepair(input: GateRepairInput): GateRepair {
  try {
    const given = input.cwd ?? process.cwd();
    const cwd = realPath(given);
    const root = realPath(resolvePathTokenRoot('.ai', given));
    const items = repairItems(input);
    addFirstTests(items, cwd, root);
    const rerun = gateRerun(input.args, cwd, root);
    const oldValue = contextNote(items, input.args);
    if (oldValue) {
      // Each command carries its own notes, so this one names the command it sits with.
      rerun.notes.push(oldValue('Rerun'));
      for (const item of items) item.measure?.notes.push(oldValue('Measure'));
    }
    const toMeasure = items.filter(i => i.measure !== null);
    if (toMeasure.length > 0) {
      // In rerun.notes, so JSON readers get it as well as the text.
      const names = unique(toMeasure.flatMap(i => i.metrics.map(m => m.metric)));
      rerun.notes.push(`Rerun repeats this run, which did not measure ${names}. It can fail again even when the file is within its ceiling. To check ${names}, use Measure.`);
    }
    const failing = new Set(items.flatMap(i => i.metrics.map(m => m.metric)));
    const stale = unique(input.staleMetrics.filter(m => failing.has(m)));
    // recommendedCeiling and the recalibrate entry in nextActions are existing
    // JSON values, so they stay; this note says they are not repairs.
    const ceilingNote = stale
      ? `${CEILING_NOTE} For ${stale}, recommendedCeiling and the 'metrics recalibrate' entry in nextActions are not repairs either.`
      : CEILING_NOTE;
    return { items, ceilingNote, rerun, lines: formatRepair(items, rerun, cwd, root) };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { error, lines: [`  Repair: unavailable (${error}). The failure above still stands.`, ''] };
  }
}
