/**
 * charter adf evidence
 *
 * Validates metric constraints and produces structured evidence reports.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  parseAdf,
  parseManifest,
  resolveModules,
  bundleModules,
  evaluateEvidence,
} from '@stackbilt/adf';
import type { EvidenceReport } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { getFlag, readFlagFile, taskPhrases, tokenizeTask } from '../flags';
import { hashContent, loadLockFile } from './adf-sync';
import { recordAdfConstraintEvents } from '../telemetry';
import { measureGateSources } from './adf-ceilings';
import type { AutoMeasurement } from './adf-ceilings';
import { buildGateRepair } from './adf-gate-repair';
import { LIMITS_NOT_CHECKED, unreadWarnings, warnLines } from './adf-unread-warnings';

export function adfEvidence(options: CLIOptions, args: string[]): number {
  const task = getFlag(args, '--task');
  const aiDir = getFlag(args, '--ai-dir') || '.ai';
  const contextJson = getFlag(args, '--context');
  const contextFile = getFlag(args, '--context-file');
  const autoMeasure = args.includes('--auto-measure');
  const staleThreshold = parseStaleThreshold(getFlag(args, '--stale-threshold') || '1.2');

  const manifestPath = path.join(aiDir, 'manifest.adf');
  if (!fs.existsSync(manifestPath)) {
    throw new CLIError(`manifest.adf not found at ${manifestPath}. Run: charter adf init`);
  }

  const manifestContent = fs.readFileSync(manifestPath, 'utf-8');
  const manifestDoc = parseAdf(manifestContent);
  const manifest = parseManifest(manifestDoc);

  // Resolve modules
  let modulePaths: string[];
  let keywords: string[] = [];
  let phrases: string[] = [];
  if (task) {
    keywords = tokenizeTask(task);
    phrases = taskPhrases(task, manifest).map(p => p.trigger);
    modulePaths = resolveModules(manifest, keywords, phrases);
  } else {
    modulePaths = [...manifest.defaultLoad];
  }

  const readFile = (p: string): string => fs.readFileSync(p, 'utf-8');

  let context: Record<string, number> | undefined;
  const rawContext = contextFile ? readFlagFile(contextFile, '--context-file') : contextJson;
  if (rawContext) {
    try {
      const parsed = JSON.parse(rawContext);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('must be a JSON object');
      }
      context = parsed as Record<string, number>;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new CLIError(`Invalid --context JSON: ${msg}`);
    }
  }

  const supplied = Object.keys(context ?? {});

  // Auto-measure: count lines in files referenced by manifest METRICS
  // Manifest keys are UPPERCASE (parser map disambiguation), metric keys are lowercase.
  const autoMeasured: AutoMeasurement[] = [];
  // parseManifest keeps network sources out of `metrics`: they are never read.
  const unread = autoMeasure ? manifest.networkMetrics ?? [] : [];
  for (const ms of unread) {
    console.error(`Warning: METRICS source ${ms.key} is a network path (${ms.path}), so it is not measured. Use a path in the repository.`);
    autoMeasured.push({ metric: ms.key.toLowerCase(), path: ms.path, lines: null, error: 'network path, not read' });
  }
  if (autoMeasure && manifest.metrics.length > 0) {
    const measured: Record<string, number> = {};
    for (const m of measureGateSources(manifest.metrics)) {
      autoMeasured.push(m);
      if (m.lines !== null) measured[m.metric] = m.lines;
    }
    // Merge: explicit --context wins over auto-measured
    context = { ...measured, ...context };
  }

  try {
    const bundle = bundleModules(aiDir, modulePaths, readFile, keywords, manifest, phrases);
    const report: EvidenceReport = evaluateEvidence(bundle, context, staleThreshold);
    recordAdfConstraintEvents(options.configPath, { results: report.constraints });
    // A CI gate must not pass on a number it could not measure: a checked metric whose source was not read
    // and that --context did not supply (its constraint then uses the number written in its module).
    const blind = report.constraints.filter(c => c.source !== 'context' && unread.some(ms => ms.key.toLowerCase() === c.metric));
    if (blind.length > 0 && options.ciMode) {
      const paths = unread.filter(ms => blind.some(c => c.metric === ms.key.toLowerCase())).map(ms => ms.path);
      throw new CLIError(`Cannot measure ${[...new Set(blind.map(c => c.metric))].join(', ')}: its METRICS source is a network path (${paths.join(', ')}), which Charter does not read. Use a path in the repository.`);
    }

    // Built only for a failing run, and never throws (#448). Text output
    // calls it after the verdict is printed.
    const gateRepair = () => buildGateRepair({
      constraints: report.constraints,
      autoMeasured,
      supplied,
      staleMetrics: report.staleBaselines.map(s => s.metric),
      metrics: manifest.metrics,
      networkMetrics: unread,
      aiDir,
      args,
    });

    // Check sync status
    const lockFile = path.join(aiDir, '.adf.lock');
    const locked = loadLockFile(lockFile);
    const syncEntries: Array<{ source: string; inSync: boolean }> = [];
    for (const entry of manifest.sync) {
      const sourcePath = path.join(aiDir, entry.source);
      if (fs.existsSync(sourcePath)) {
        const sourceContent = fs.readFileSync(sourcePath, 'utf-8');
        const sourceHash = hashContent(sourceContent);
        const lockedHash = locked[entry.source] ?? null;
        syncEntries.push({ source: entry.source, inSync: lockedHash === sourceHash });
      }
    }
    const allInSync = syncEntries.length === 0 || syncEntries.every(e => e.inSync);
    const staleCount = syncEntries.filter(e => !e.inSync).length;

    const unreadText = unreadWarnings(aiDir, bundle.resolvedModules, LIMITS_NOT_CHECKED, LIMITS_NOT_CHECKED);

    if (options.format === 'json') {
      const jsonOut: Record<string, unknown> = {
        aiDir,
        resolvedModules: bundle.resolvedModules,
        tokenEstimate: report.tokenEstimate,
        tokenBudget: report.tokenBudget,
        tokenUtilization: report.tokenUtilization,
        constraints: report.constraints,
        weightSummary: report.weightSummary,
        allPassing: report.allPassing,
        failCount: report.failCount,
        warnCount: report.warnCount,
        staleBaselineCount: report.staleBaselines.length,
        syncStatus: { allInSync, staleCount },
      };
      if (task) {
        jsonOut.task = task;
        jsonOut.keywords = keywords;
      }
      if (report.advisoryOnlyModules.length > 0) {
        jsonOut.advisoryOnlyModules = report.advisoryOnlyModules;
      }
      if (autoMeasured.length > 0) {
        jsonOut.autoMeasured = autoMeasured;
      }
      if (report.staleBaselines.length > 0) {
        jsonOut.staleBaselines = report.staleBaselines;
      }
      if (unreadText.length > 0) {
        jsonOut.unreadText = unreadText;
      }
      // Suggest logical next steps based on results
      const nextActions: string[] = [];
      if (!report.allPassing) {
        nextActions.push('Fix failing constraints before merging');
      }
      if (!allInSync) {
        nextActions.push('charter adf sync --write');
      }
      if (report.warnCount > 0) {
        nextActions.push('Review metrics at ceiling boundary');
      }
      if (report.staleBaselines.length > 0) {
        nextActions.push('charter adf metrics recalibrate --headroom 15 --reason "<rationale>" --dry-run');
      }
      if (nextActions.length > 0) {
        jsonOut.nextActions = nextActions;
      }
      if (!report.allPassing) {
        jsonOut.gateRepair = gateRepair();
      }
      console.log(JSON.stringify(jsonOut, null, 2));
    } else {
      console.log('');
      console.log('  ADF Evidence Report');
      console.log('  ===================');
      console.log(`  Modules loaded: ${bundle.resolvedModules.join(', ')}`);
      console.log(`  Token estimate: ~${report.tokenEstimate}`);
      if (report.tokenBudget !== null) {
        const pct = report.tokenUtilization !== null
          ? ` (${(report.tokenUtilization * 100).toFixed(0)}%)`
          : '';
        console.log(`  Token budget: ${report.tokenBudget}${pct}`);
      }
      console.log('');

      // Auto-measured metrics
      if (autoMeasured.length > 0) {
        console.log('  Auto-measured:');
        for (const m of autoMeasured) {
          if (m.lines !== null) {
            console.log(`    ${m.metric}: ${m.lines} lines (${m.path})`);
          } else {
            console.log(`    ${m.metric}: [${m.error ?? 'file not found'}] (${m.path})`);
          }
        }
        console.log('');
      }

      if (report.staleBaselines.length > 0) {
        console.log('  Stale baseline warnings:');
        for (const s of report.staleBaselines) {
          // A failing metric is repaired, not given a higher ceiling (#448).
          const failing = report.constraints.some(c => c.metric === s.metric && c.status === 'fail');
          const advice = failing ? 'over its ceiling (see Repair below)' : `recommended ceiling ${s.recommendedCeiling} (rationale required)`;
          console.log(`    [warn] ${s.metric}: baseline ${s.baseline}, current ${s.current}, delta ${s.delta}, ${advice}`);
        }
        console.log('');
      }

      // Weight summary
      console.log('  Section weights:');
      console.log(`    Load-bearing: ${report.weightSummary.loadBearing}`);
      console.log(`    Advisory: ${report.weightSummary.advisory}`);
      console.log(`    Unweighted: ${report.weightSummary.unweighted}`);
      console.log('');

      // Advisory-only module warnings
      if (report.advisoryOnlyModules.length > 0) {
        console.log('  Advisory-only modules:');
        for (const m of report.advisoryOnlyModules) {
          console.log(`    [!] ${m}: no load-bearing sections`);
        }
        console.log('');
      }

      // Constraints
      if (report.constraints.length > 0) {
        console.log('  Constraints:');
        for (const c of report.constraints) {
          const icon = c.status === 'pass' ? 'ok' : c.status === 'warn' ? 'WARN' : 'FAIL';
          console.log(`    [${icon}] ${c.message}`);
        }
      } else {
        console.log('  Constraints: (none)');
      }
      console.log('');

      // Sync status
      if (syncEntries.length > 0) {
        if (allInSync) {
          console.log('  Sync: all sources in sync');
        } else {
          console.log(`  Sync: ${staleCount} source${staleCount === 1 ? '' : 's'} out of sync`);
        }
      } else {
        console.log('  Sync: no sync entries configured');
      }
      console.log('');

      // Verdict
      const verdict = report.allPassing ? 'PASS' : 'FAIL';
      console.log(`  Verdict: ${verdict}`);
      for (const line of warnLines(unreadText)) console.log(line);
      if (report.warnCount > 0) {
        console.log(`  (${report.warnCount} warning${report.warnCount === 1 ? '' : 's'} — at ceiling boundary)`);
      }
      console.log('');
      if (!report.allPassing) {
        for (const line of gateRepair().lines) console.log(line);
      }
    }

    // CI mode: exit 1 on constraint failures
    if (options.ciMode && !report.allPassing) {
      return EXIT_CODE.POLICY_VIOLATION;
    }

    return EXIT_CODE.SUCCESS;
  } catch (e: unknown) {
    if (e instanceof Error && e.name === 'AdfBundleError') {
      if (options.format === 'json') {
        console.log(JSON.stringify({ error: e.message }, null, 2));
      } else {
        console.error(`  [error] ${e.message}`);
      }
      return EXIT_CODE.RUNTIME_ERROR;
    }
    throw e;
  }
}


function parseStaleThreshold(raw: string): number {
  const parsed = parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 1.0 || parsed > 10) {
    throw new CLIError(`Invalid --stale-threshold value: ${raw}. Use a number between 1.0 and 10.0.`);
  }
  return parsed;
}

