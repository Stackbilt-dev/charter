/**
 * charter adf suggest
 *
 * Diagnostics over .charter/telemetry/events.ndjson: which ADF modules
 * never fire, which task keywords never match a trigger anywhere, and
 * which modules load yet still get violated.
 *
 * `loadedButViolated` now has two tiers of evidence:
 *  - Exact: `charter adf evidence` records an `adf.constraint` event for
 *    every failing METRICS ceiling, tagged with the specific module it
 *    belongs to (see `validateConstraints`'s `module` param). Joining
 *    resolution events against these by module + session/time gives a
 *    real failure attribution, not a guess.
 *  - Correlated (fallback): for constraint checks that don't emit
 *    module-tagged evidence (commit-trailer validation, blessed-stack
 *    drift scans — neither of which is module-shaped), or for telemetry
 *    predating this event, we fall back to "some downstream command in
 *    this session/window failed" — a much weaker signal, kept only so the
 *    detector still says something in the absence of exact evidence.
 *
 * `--emit-ops` adds one narrower, self-contained mechanism on top: a
 * co-occurrence heuristic. If an unmatched keyword frequently appears
 * alongside keywords that already trigger some module M (in the same
 * task), M is a *candidate* to adopt that keyword as a new trigger. This
 * is weaker evidence than a failure correlation — it's "these words tend
 * to show up together," not "this caused a violation" — so it only ever
 * proposes a REPLACE_BULLET op for --emit-ops to write out; nothing is
 * ever applied automatically. Ambiguous candidates (tied top module) are
 * reported but never turned into an op.
 *
 * Which words are unmatched, and which modules they appear alongside, depends
 * on the triggers in manifest.adf as it is now (#515); the triggers that fired
 * in the log stand in for them only when the manifest cannot be read.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdf, parseManifest, buildTriggerReport, formatTriggerEntry, isKeywordMatch } from '@stackbilt/adf';
import type { AdfDocument, Manifest, PatchOperation } from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { keepsUnmatchedKeywords } from '../telemetry';
import type { AdfConstraintEvent, AdfResolutionEvent, CliTelemetryEvent } from '../telemetry';
// Generic English function words filtered out of the near-miss keyword detector.
// Without this, "the"/"a"/"and" dominate the report purely on frequency, drowning
// out keywords that are actually candidate triggers. Shared with adf migrate's
// trigger inference (#239).
import { STOPWORDS } from './adf-manifest-register';

const DEFAULT_MIN_OCCURRENCES = 3;
const DEFAULT_WINDOW_MINUTES = 60;

export interface DeadModuleFinding {
  module: string;
  occurrences: number;
}

export interface NearMissKeywordFinding {
  keyword: string;
  occurrences: number;
  correlatedFailures: number;
}

export interface LoadedButViolatedFinding {
  module: string;
  occurrences: number;
  /** Downstream command in the session/window failed — no confirmed link to this module's own constraints. */
  correlatedFailures: number;
  /** This module's own METRICS ceiling was confirmed to fail (adf.constraint events), joined by session/window. */
  exactFailures: number;
}

/**
 * A candidate trigger-keyword-to-module pairing based purely on
 * co-occurrence: `keyword` matches no trigger in the manifest, but shows up
 * in the same task alongside a keyword that does trigger `module`.
 * Heuristic, not failure-backed — see file header. `ambiguous` is true
 * when another module tied for the top co-occurrence count, in which case
 * no op is ever generated for this candidate.
 */
export interface CoOccurrenceCandidate {
  keyword: string;
  module: string;
  coOccurrences: number;
  keywordOccurrences: number;
  ambiguous: boolean;
}

export interface SuggestReport {
  resolutionEvents: number;
  commandEvents: number;
  minOccurrences: number;
  windowMinutes: number;
  insufficientData: boolean;
  deadModules: DeadModuleFinding[];
  nearMissKeywords: NearMissKeywordFinding[];
  loadedButViolated: LoadedButViolatedFinding[];
  coOccurrenceCandidates: CoOccurrenceCandidate[];
  /**
   * Words that matched no trigger and were not recorded (#507), counted once per resolution without stopwords,
   * so one word in three tasks counts three times: only `telemetry.keepUnmatchedKeywords` in
   * `.charter/config.json` records them, and without them there are no near misses or co-occurrence candidates.
   */
  unmatchedKeywordsOmitted: number;
  sourceFile: string;
}

export interface EmitOpsResult {
  ops: PatchOperation[];
  diffLines: string[];
  skipped: Array<{ keyword: string; module: string; reason: string }>;
}

export function adfSuggestCommand(options: CLIOptions, args: string[]): number {
  const minOccurrences = parsePositiveInt(getFlag(args, '--min-occurrences')) ?? DEFAULT_MIN_OCCURRENCES;
  const windowMinutes = parsePositiveInt(getFlag(args, '--window-minutes')) ?? DEFAULT_WINDOW_MINUTES;
  const aiDir = getFlag(args, '--ai-dir') || '.ai';
  const emitOpsFile = getFlag(args, '--emit-ops');

  const telemetryFile = path.join(options.configPath, 'telemetry', 'events.ndjson');
  const { resolutionEvents, commandEvents, constraintEvents } = readEvents(telemetryFile);
  const current = readManifest(path.join(aiDir, 'manifest.adf'));
  // Only a log with unmatched words depends on the manifest; by default it has none (#507).
  if (resolutionEvents.some((res) => unmatchedThen(res).length > 0)) {
    if ('problem' in current) {
      console.error(`Warning: ${current.problem}. Task words are compared with the triggers that matched in the log instead, and no op is proposed.`);
    } else if (current.manifest.onDemand.every((m) => m.triggers.length === 0) && resolutionEvents.some((res) => res.triggerMatches.length > 0)) {
      // parseAdf accepts a damaged file, so this is all that shows an ON_DEMAND section it could not read as a list.
      console.error(`Warning: ${path.join(aiDir, 'manifest.adf')} has no on-demand triggers, but the log was recorded with some. Check its ON_DEMAND section: until it has triggers, no word counts as covered and no op is proposed.`);
    }
  }
  const report = buildSuggestReport(resolutionEvents, commandEvents, minOccurrences, windowMinutes, telemetryFile, constraintEvents, 'problem' in current ? undefined : current.manifest);
  const emitResult = buildEmitOps(report.coOccurrenceCandidates, current);

  if (emitOpsFile) {
    fs.writeFileSync(emitOpsFile, `${JSON.stringify(emitResult.ops, null, 2)}\n`);
  }

  if (options.format === 'json') {
    console.log(JSON.stringify({
      ...report,
      opsFile: emitOpsFile ?? null,
      opsEmitted: emitOpsFile ? emitResult.ops.length : 0,
      skippedCandidates: emitResult.skipped,
    }, null, 2));
  } else {
    printReport(report, keepsUnmatchedKeywords(options.configPath), 'problem' in current ? 'trigger that matched in the log' : 'trigger in the manifest');
    printEmitOpsSection(emitResult, emitOpsFile);
  }

  return EXIT_CODE.SUCCESS;
}

type CurrentManifest = { doc: AdfDocument; manifest: Manifest } | { problem: string };

/** The manifest as it is now, or why it cannot be used. Never throws: the rest of the report does not need it. */
function readManifest(manifestPath: string): CurrentManifest {
  let content: string;
  try {
    content = fs.readFileSync(manifestPath, 'utf-8');
  } catch {
    return { problem: `manifest.adf not found at ${manifestPath}` };
  }
  try {
    const doc = parseAdf(content);
    return { doc, manifest: parseManifest(doc) };
  } catch (err) {
    return { problem: `${manifestPath} could not be parsed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Turn non-ambiguous co-occurrence candidates into REPLACE_BULLET ops
 * against manifest.adf's ON_DEMAND section. Always computed (so the diff
 * preview shows even without --emit-ops); writing the ops file is gated
 * on the caller passing --emit-ops.
 */
function buildEmitOps(candidates: CoOccurrenceCandidate[], current: CurrentManifest): EmitOpsResult {
  const ops: PatchOperation[] = [];
  const diffLines: string[] = [];
  const skipped: Array<{ keyword: string; module: string; reason: string }> = [];

  if (candidates.length === 0) {
    return { ops, diffLines, skipped };
  }

  if ('problem' in current) {
    for (const c of candidates) {
      skipped.push({ keyword: c.keyword, module: c.module, reason: current.problem });
    }
    return { ops, diffLines, skipped };
  }

  const { doc, manifest } = current;
  const onDemandSection = doc.sections.find((s) => s.key === 'ON_DEMAND');
  const rawItems = onDemandSection && onDemandSection.content.type === 'list' ? onDemandSection.content.items : [];

  // Group by target module first: two candidates proposing the same module
  // (e.g. "gizmo" and "component" both -> frontend.adf) must become ONE
  // REPLACE_BULLET op with both keywords appended, not two ops at the same
  // index — applying them in sequence would make the second silently
  // clobber the first (adf patch applies against the evolving document).
  for (const candidate of candidates) {
    if (candidate.ambiguous) {
      skipped.push({ keyword: candidate.keyword, module: candidate.module, reason: 'ambiguous: tied with another module for top co-occurrence count' });
    }
  }
  const byModule = groupBy(candidates.filter((c) => !c.ambiguous), (c) => c.module);

  for (const [modulePath, groupCandidates] of byModule) {
    const modIndex = manifest.onDemand.findIndex((m) => m.path === modulePath);
    if (modIndex === -1 || modIndex >= rawItems.length) {
      for (const c of groupCandidates) {
        skipped.push({ keyword: c.keyword, module: c.module, reason: 'module not found in manifest ON_DEMAND section' });
      }
      continue;
    }

    const mod = manifest.onDemand[modIndex];
    // None of these is a trigger already: no current trigger matches a candidate (see buildSuggestReport).
    const newKeywords = groupCandidates.map((c) => c.keyword);
    const before = rawItems[modIndex];
    const after = formatTriggerEntry({ ...mod, triggers: [...mod.triggers, ...newKeywords] });

    ops.push({ op: 'REPLACE_BULLET', section: 'ON_DEMAND', index: modIndex, value: after });
    for (const c of groupCandidates) {
      diffLines.push(`    [+] ${modulePath}: add trigger "${c.keyword}" (co-occurs ${c.coOccurrences}x with an existing trigger)`);
    }
    diffLines.push(`        before: ${before}`);
    diffLines.push(`        after:  ${after}`);
  }

  return { ops, diffLines, skipped };
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function readEvents(telemetryFile: string): {
  resolutionEvents: AdfResolutionEvent[];
  commandEvents: CliTelemetryEvent[];
  constraintEvents: AdfConstraintEvent[];
} {
  const resolutionEvents: AdfResolutionEvent[] = [];
  const commandEvents: CliTelemetryEvent[] = [];
  const constraintEvents: AdfConstraintEvent[] = [];

  let raw: string;
  try {
    raw = fs.readFileSync(telemetryFile, 'utf-8');
  } catch {
    return { resolutionEvents, commandEvents, constraintEvents };
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;

    const record = parsed as { eventType?: string; timestamp?: unknown; commandPath?: unknown; exitCode?: unknown; module?: unknown; status?: unknown };
    if (typeof record.timestamp !== 'string') continue;

    if (record.eventType === 'adf.resolution') {
      resolutionEvents.push(parsed as AdfResolutionEvent);
    } else if (record.eventType === 'adf.constraint') {
      if (typeof record.module !== 'string' || typeof record.status !== 'string') continue;
      constraintEvents.push(parsed as AdfConstraintEvent);
    } else if (record.eventType === 'command' || record.eventType === undefined) {
      // Events written before eventType existed have no discriminator;
      // treat those as command events for backward compatibility. Require
      // the fields a real command event always has, matching the
      // validation in telemetry.ts's own readEvents, so a malformed or
      // truncated line isn't silently counted as a valid command outcome.
      if (typeof record.commandPath !== 'string' || typeof record.exitCode !== 'number') continue;
      commandEvents.push(parsed as CliTelemetryEvent);
    }
  }

  return { resolutionEvents, commandEvents, constraintEvents };
}

interface Joinable {
  sessionId?: string | null;
  timestamp: string;
}

/**
 * Whether two events fall within the join window of each other: same
 * sessionId (high confidence) if both are stamped, else a forward-only
 * time-window fallback (heuristic).
 */
function isJoined(a: Joinable, b: Joinable, windowMinutes: number): boolean {
  if (a.sessionId && b.sessionId) {
    return a.sessionId === b.sessionId;
  }

  const aTime = Date.parse(a.timestamp);
  const bTime = Date.parse(b.timestamp);
  if (!Number.isFinite(aTime) || !Number.isFinite(bTime)) return false;

  const deltaMs = bTime - aTime;
  return deltaMs >= 0 && deltaMs <= windowMinutes * 60_000;
}

function hasCorrelatedFailure(
  resolution: AdfResolutionEvent,
  failedCommandEvents: CliTelemetryEvent[],
  windowMinutes: number,
): boolean {
  return failedCommandEvents.some((c) => isJoined(resolution, c, windowMinutes));
}

/** Group items by a derived key, preserving each group's insertion order. */
function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return groups;
}

/** The stored words of a resolution that no trigger matched when it was recorded: lowercased, each once, without stopwords. */
function unmatchedThen(res: AdfResolutionEvent): string[] {
  // matchedKeywords (buildTriggerReport) are always lowercased; normalize the words too, so a capitalized
  // keyword that DID match isn't falsely reported as a miss. Each word counts once, so one invocation with a
  // repeated word can't alone cross --min-occurrences.
  // The words of a phrase that matched are no misses either: the log says which they were (#551).
  const phraseWords = (res.phrases ?? []).flatMap((p) => p.words ?? []).map((w) => w.toLowerCase());
  const matched = new Set([...res.triggerMatches.flatMap((tm) => tm.matchedKeywords), ...phraseWords]);
  return [...new Set(res.keywords.map((kw) => kw.toLowerCase()))].filter((kw) => !STOPWORDS.has(kw) && !matched.has(kw));
}

interface LoadedModuleStats {
  occurrences: number;
  correlatedFailures: number;
  exactFailures: number;
}

/** `currentManifest` is the manifest as it is now; leave it out when it cannot be read. */
export function buildSuggestReport(
  resolutionEvents: AdfResolutionEvent[],
  commandEvents: CliTelemetryEvent[],
  minOccurrences: number,
  windowMinutes: number,
  sourceFile: string,
  constraintEvents: AdfConstraintEvent[] = [],
  currentManifest?: Manifest,
): SuggestReport {
  const moduleOccurrences = new Map<string, number>();
  const moduleMatched = new Map<string, number>();
  const firedTriggers = new Set<string>();
  const loadedModuleStats = new Map<string, LoadedModuleStats>();
  const keywordOccurrences = new Map<string, number>();
  const keywordCorrelatedFailures = new Map<string, number>();
  // keyword -> module -> co-occurrence count (module genuinely ON_DEMAND-triggered
  // in the same event, not just default-loaded).
  const keywordModuleCoOccurrence = new Map<string, Map<string, number>>();

  function getLoadedStats(module: string): LoadedModuleStats {
    let stats = loadedModuleStats.get(module);
    if (!stats) {
      stats = { occurrences: 0, correlatedFailures: 0, exactFailures: 0 };
      loadedModuleStats.set(module, stats);
    }
    return stats;
  }

  // Only failed commands can ever satisfy hasCorrelatedFailure/isJoined, so
  // scanning just this (typically much smaller) subset per resolution event
  // avoids an O(resolutions x commands) scan over the full command history.
  const failedCommandEvents = commandEvents.filter((c) => c.success === false);

  // Fail-status constraint events, grouped by the module they were checked
  // against — the exact-attribution counterpart to failedCommandEvents.
  const failedConstraintEventsByModule = groupBy(
    constraintEvents.filter((ev) => ev.status === 'fail'),
    (ev) => ev.module,
  );

  for (const res of resolutionEvents) {
    // triggerMatches has one entry per (module, trigger) pair, so a module
    // declared with multiple triggers must be deduped per event here —
    // otherwise it would count as multiple "candidate resolutions" from a
    // single real invocation, reaching --min-occurrences too early relative
    // to modules with fewer declared triggers.
    const modulesSeenThisEvent = new Set<string>();
    const modulesMatchedThisEvent = new Set<string>();
    for (const tm of res.triggerMatches) {
      modulesSeenThisEvent.add(tm.module);
      if (tm.matched) modulesMatchedThisEvent.add(tm.module);
      if (tm.matchedKeywords.length > 0) firedTriggers.add(tm.trigger.toLowerCase());
    }
    for (const mod of modulesSeenThisEvent) {
      moduleOccurrences.set(mod, (moduleOccurrences.get(mod) ?? 0) + 1);
    }
    for (const mod of modulesMatchedThisEvent) {
      moduleMatched.set(mod, (moduleMatched.get(mod) ?? 0) + 1);
    }
    for (const mod of res.resolvedModules) {
      getLoadedStats(mod).occurrences += 1;
    }
  }

  // A use of a word is a miss when no trigger matched it then and none in the manifest would match it now (#515).
  // The log alone cannot tell: a trigger that fired may be gone since, and one added since may not have fired.
  // A use that matched a trigger removed since is not a miss, or removing one would bring it straight back as a
  // candidate for the module it was removed from, on the evidence of its own matches.
  // Without a manifest, the triggers that fired stand in for the current ones.
  const firedTriggerMatches = (kw: string): boolean => [...firedTriggers].some((t) => isKeywordMatch(t, kw));

  // Second pass: needs firedTriggers fully populated first.
  for (const res of resolutionEvents) {
    const failed = hasCorrelatedFailure(res, failedCommandEvents, windowMinutes);

    // What the triggers in the manifest now match in this event.
    const matchesNow = currentManifest && buildTriggerReport(currentManifest, [], res.keywords, (res.phrases ?? []).map((p) => p.trigger));
    const matchedNow = matchesNow && new Set(matchesNow.flatMap((tm) => tm.matchedKeywords));
    const coveredNow = (kw: string): boolean => matchedNow ? matchedNow.has(kw) : firedTriggerMatches(kw);

    // Modules genuinely triggered on-demand by this event's words (excludes
    // default-load modules, which "resolve" regardless of keywords and so
    // can't be evidence of a keyword/module co-occurrence).
    const triggeredModulesThisEvent = new Set(
      (matchesNow ?? res.triggerMatches).filter((tm) => tm.matched && tm.loadReason === 'trigger').map((tm) => tm.module),
    );

    const unmatchedKeywordsThisEvent = unmatchedThen(res).filter((kw) => !coveredNow(kw));
    for (const kw of unmatchedKeywordsThisEvent) {
      keywordOccurrences.set(kw, (keywordOccurrences.get(kw) ?? 0) + 1);
      if (failed) {
        keywordCorrelatedFailures.set(kw, (keywordCorrelatedFailures.get(kw) ?? 0) + 1);
      }
    }

    if (triggeredModulesThisEvent.size > 0) {
      for (const kw of unmatchedKeywordsThisEvent) {
        let moduleCounts = keywordModuleCoOccurrence.get(kw);
        if (!moduleCounts) {
          moduleCounts = new Map<string, number>();
          keywordModuleCoOccurrence.set(kw, moduleCounts);
        }
        for (const mod of triggeredModulesThisEvent) {
          moduleCounts.set(mod, (moduleCounts.get(mod) ?? 0) + 1);
        }
      }
    }

    if (failed) {
      for (const mod of res.resolvedModules) {
        getLoadedStats(mod).correlatedFailures += 1;
      }
    }
  }

  // Exact attribution: each confirmed constraint failure counts once,
  // regardless of how many resolution events happened to load that module
  // (a module resolved 5x with 1 real failure must report exactFailures: 1,
  // not 5 — joining per resolution event, as correlatedFailures does, would
  // multiply a single failure by however many times the module was loaded).
  // Only attributed to modules that appear as "loaded" at all: an
  // adf.constraint event for a module never resolved via adf bundle/context/
  // serve can't be reported as loaded-but-violated by definition.
  for (const [module, events] of failedConstraintEventsByModule) {
    const stats = loadedModuleStats.get(module);
    if (stats) {
      stats.exactFailures = events.length;
    }
  }

  const deadModules: DeadModuleFinding[] = [...moduleOccurrences.entries()]
    .filter(([module, occurrences]) => occurrences >= minOccurrences && (moduleMatched.get(module) ?? 0) === 0)
    .map(([module, occurrences]) => ({ module, occurrences }))
    .sort((a, b) => b.occurrences - a.occurrences);

  const nearMissKeywords: NearMissKeywordFinding[] = [...keywordOccurrences.entries()]
    .filter(([, occurrences]) => occurrences >= minOccurrences)
    .map(([keyword, occurrences]) => ({
      keyword,
      occurrences,
      correlatedFailures: keywordCorrelatedFailures.get(keyword) ?? 0,
    }))
    .sort((a, b) => b.correlatedFailures - a.correlatedFailures || b.occurrences - a.occurrences);

  const loadedButViolated: LoadedButViolatedFinding[] = [...loadedModuleStats.entries()]
    .filter(([, stats]) => stats.correlatedFailures > 0 || stats.exactFailures > 0)
    .map(([module, stats]) => ({
      module,
      occurrences: stats.occurrences,
      correlatedFailures: stats.correlatedFailures,
      exactFailures: stats.exactFailures,
    }))
    .sort((a, b) => b.exactFailures - a.exactFailures || b.correlatedFailures - a.correlatedFailures);

  const nearMissKeywordSet = new Set(nearMissKeywords.map((f) => f.keyword));
  const coOccurrenceCandidates: CoOccurrenceCandidate[] = [];
  for (const [keyword, moduleCounts] of keywordModuleCoOccurrence) {
    if (!nearMissKeywordSet.has(keyword)) continue; // below minOccurrences overall
    let topModules: string[] = [];
    let topCount = 0;
    for (const [module, count] of moduleCounts) {
      if (count > topCount) {
        topCount = count;
        topModules = [module];
      } else if (count === topCount) {
        topModules.push(module);
      }
    }
    if (topCount < minOccurrences) continue;
    for (const module of topModules) {
      coOccurrenceCandidates.push({
        keyword,
        module,
        coOccurrences: topCount,
        keywordOccurrences: keywordOccurrences.get(keyword) ?? 0,
        ambiguous: topModules.length > 1,
      });
    }
  }
  coOccurrenceCandidates.sort((a, b) => b.coOccurrences - a.coOccurrences);

  return {
    resolutionEvents: resolutionEvents.length,
    commandEvents: commandEvents.length,
    minOccurrences,
    windowMinutes,
    insufficientData: resolutionEvents.length < minOccurrences,
    deadModules,
    nearMissKeywords,
    loadedButViolated,
    coOccurrenceCandidates,
    unmatchedKeywordsOmitted: resolutionEvents.reduce((sum, res) => sum + (res.unmatchedKeywordsOmitted ?? 0), 0),
    sourceFile: sourceFile.replace(/\\/g, '/'),
  };
}

function printReport(report: SuggestReport, keepsWords: boolean, comparedWith: string): void {
  console.log('');
  console.log('  charter adf suggest — diagnostics over ADF module resolution telemetry');
  console.log('');
  console.log(`  Resolution events: ${report.resolutionEvents}, command events: ${report.commandEvents}`);
  console.log(`  Thresholds: min-occurrences=${report.minOccurrences}, window-minutes=${report.windowMinutes}`);
  if (report.insufficientData) {
    console.log('  [!] Insufficient data — keep using the CLI/MCP server, then re-run.');
  }
  console.log('');

  console.log('  Dead modules (0 matches across enough candidate resolutions):');
  if (report.deadModules.length === 0) {
    console.log('    (none)');
  } else {
    for (const f of report.deadModules) {
      console.log(`    [!] ${f.module} — 0 matches / ${f.occurrences} candidate resolutions`);
    }
  }
  console.log('');

  console.log(`  Recurring unmatched keywords (no ${comparedWith} matches this keyword):`);
  if (report.nearMissKeywords.length === 0) {
    console.log('    (none)');
  } else {
    for (const f of report.nearMissKeywords) {
      const corr = f.correlatedFailures > 0 ? `, ${f.correlatedFailures} correlated with a downstream failure` : '';
      console.log(`    [?] "${f.keyword}" — seen ${f.occurrences}x${corr}`);
    }
    console.log('    Note: failure correlation alone never attributes a keyword to a module — see co-occurrence candidates below for the (weaker) heuristic that does.');
  }
  if (report.unmatchedKeywordsOmitted > 0) {
    const n = report.unmatchedKeywordsOmitted;
    console.log(`    Not counted here: ${n} use${n === 1 ? '' : 's'} of a word that matched no trigger, because the words were not recorded.`);
    if (keepsWords) {
      console.log('    They were left out while "keepUnmatchedKeywords" was off. It is on now, so new tasks are recorded word for word.');
    } else {
      console.log('    To record them, set "telemetry": { "keepUnmatchedKeywords": true } in .charter/config.json.');
      console.log('    They are whatever was typed in a task, which can include a password or a name.');
    }
  }
  console.log('');

  console.log('  Loaded-but-violated (module resolved, yet a downstream failure still occurred):');
  if (report.loadedButViolated.length === 0) {
    console.log('    (none)');
  } else {
    for (const f of report.loadedButViolated) {
      const parts: string[] = [];
      if (f.exactFailures > 0) parts.push(`${f.exactFailures} confirmed constraint failure${f.exactFailures === 1 ? '' : 's'}`);
      if (f.correlatedFailures > 0) parts.push(`${f.correlatedFailures} correlated with a downstream failure`);
      console.log(`    [!] ${f.module} — resolved ${f.occurrences}x, ${parts.join(', ')}`);
    }
    console.log('    Note: routing worked; rule content may be weak. Needs human/strong-model rewrite, not a trigger change.');
  }
  console.log('');

  console.log('  Co-occurrence trigger candidates (heuristic — not failure-backed, review before applying):');
  if (report.coOccurrenceCandidates.length === 0) {
    console.log('    (none)');
  } else {
    for (const c of report.coOccurrenceCandidates) {
      const status = c.ambiguous ? ' [ambiguous — tied with another module, no op generated]' : '';
      console.log(`    [?] "${c.keyword}" -> ${c.module} — co-occurs ${c.coOccurrences}/${c.keywordOccurrences}x${status}`);
    }
    console.log('    Run with --emit-ops <file> to write non-ambiguous candidates as REPLACE_BULLET ops for `charter adf patch --ops-file`.');
  }
  console.log('');
  console.log(`  Source: ${report.sourceFile}`);
  console.log('');
}

function printEmitOpsSection(emitResult: EmitOpsResult, emitOpsFile: string | undefined): void {
  if (emitResult.diffLines.length > 0) {
    console.log('  Proposed ops (preview):');
    for (const line of emitResult.diffLines) {
      console.log(line);
    }
    console.log('');
  }
  if (emitResult.skipped.length > 0) {
    console.log('  Skipped candidates:');
    for (const s of emitResult.skipped) {
      console.log(`    [-] "${s.keyword}" -> ${s.module}: ${s.reason}`);
    }
    console.log('');
  }
  if (emitOpsFile) {
    console.log(`  [ok] Wrote ${emitResult.ops.length} op(s) to ${emitOpsFile}`);
    console.log(`       Review, then apply with: charter adf patch .ai/manifest.adf --ops-file ${emitOpsFile}`);
    console.log('');
  }
}
