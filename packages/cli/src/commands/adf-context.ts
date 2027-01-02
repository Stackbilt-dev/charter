/**
 * charter adf context
 *
 * Resolves ADF modules based on file paths and/or explicit keywords.
 * Outputs the resolved module list and optionally the bundled context.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  parseAdf,
  parseManifest,
  resolveModules,
  bundleModules,
  buildTriggerReport,
  formatAdf,
} from '@stackbilt/adf';
import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { getFlag, taskPhrases, tokenizeTask } from '../flags';
import { recordAdfResolutionEvent, setTelemetryFlagOptOut } from '../telemetry';
import { noSetupAnswer } from './adf-context-nosetup';
import { fileRoutingKeywords, resolvePathTokenRoot } from './adf-path-tokens';
import { preflightAnswer, splitFiles } from './adf-preflight';
import type { Preflight } from './adf-preflight';
import { unreadWarnings, warnLines } from './adf-unread-warnings';

// Moved to the leaf module adf-path-tokens.ts (breaks the
// index -> serve -> project-context -> adf-context -> index cycle); re-exported
// here so existing imports keep working.
export { filePathToKeywords } from './adf-path-tokens';

export function adfContextCommand(options: CLIOptions, args: string[]): number {
  const filesFlag = getFlag(args, '--files');
  const keywordsFlag = getFlag(args, '--keywords');
  const givenAiDir = getFlag(args, '--ai-dir');
  const aiDir = givenAiDir || '.ai';
  const bundle = args.includes('--bundle');

  if (!filesFlag && !keywordsFlag) {
    throw new CLIError(
      'adf context requires --files <path,...> and/or --keywords <kw,...>.\n' +
      'Usage: charter adf context --files src/components/Button.tsx,src/api/handler.ts'
    );
  }

  const manifestPath = path.join(aiDir, 'manifest.adf');
  if (!fs.existsSync(manifestPath)) {
    // No setup (#437): `--files` alone still answers from history, tests and git. Every other form fails as before.
    // Not from a subfolder of a repository whose root has the manifest: its rules exist, and are not read from here.
    const rulesAtRoot = fs.existsSync(path.join(resolvePathTokenRoot(aiDir, process.cwd()), '.ai', 'manifest.adf'));
    // Nor with an `.ai/` folder that has no manifest: that setup is broken, and the error says how to mend it.
    if (filesFlag && !bundle && !givenAiDir && !rulesAtRoot && !fs.existsSync(aiDir)) {
      return noSetupContext(options, splitFiles(filesFlag), aiDir, keywordsFlag ? tokenizeTask(keywordsFlag) : []);
    }
    throw new CLIError(`manifest.adf not found at ${manifestPath}. Run: charter adf init`);
  }

  // Collect keywords from both sources
  const allKeywords: string[] = [];
  // One repo-root lookup (memoized) for routing, rules, ceilings and labels.
  const cwd = process.cwd();
  const files = filesFlag ? splitFiles(filesFlag) : [];
  const root = filesFlag ? resolvePathTokenRoot(aiDir, cwd) : cwd;
  if (filesFlag) {
    // Extension/directory signals, then the path's own name tokens (e.g. `adf`,
    // `manifest`), both from the repo-relative path so checkout-root dirs never
    // route -- see adf-path-tokens.ts. MCP getProjectContext uses the same helper.
    allKeywords.push(...fileRoutingKeywords(files, aiDir, cwd, root));
  }
  if (keywordsFlag) {
    allKeywords.push(...tokenizeTask(keywordsFlag));
  }

  const dedupKeywords = [...new Set(allKeywords)];

  const manifestContent = fs.readFileSync(manifestPath, 'utf-8');
  const manifestDoc = parseAdf(manifestContent);
  const manifest = parseManifest(manifestDoc);
  const named = keywordsFlag ? taskPhrases(keywordsFlag, manifest) : [];
  const phrases = named.map(p => p.trigger);
  const phrasesField = phrases.length > 0 ? { phrases } : {};

  const resolvedModules = resolveModules(manifest, dedupKeywords, phrases);
  const candidateModules = manifest.onDemand.map(m => m.path);
  // Text the answer leaves out, or gives without its section (#552); absent when there is none
  const unreadText = unreadWarnings(aiDir, resolvedModules);
  const unreadField = unreadText.length > 0 ? { unreadText } : {};

  if (bundle) {
    // Full bundle output. bundleModules already joins aiDir onto each module
    // path before calling readFile, so read the path as given (#439).
    const readFile = (resolvedPath: string): string => fs.readFileSync(resolvedPath, 'utf-8');

    const result = bundleModules(aiDir, resolvedModules, readFile, dedupKeywords, manifest, phrases);

    recordAdfResolutionEvent(options.configPath, {
      source: 'context',
      keywords: dedupKeywords,
      phrases: named,
      candidateModules,
      resolvedModules: result.resolvedModules,
      triggerMatches: result.triggerMatches,
      tokenEstimate: result.tokenEstimate,
    });

    if (options.format === 'json') {
      console.log(JSON.stringify({
        keywords: dedupKeywords,
        ...phrasesField,
        resolvedModules: result.resolvedModules,
        tokenEstimate: result.tokenEstimate,
        triggerMatches: result.triggerMatches,
        content: formatAdf(result.mergedDocument),
        ...filesFields(aiDir, manifest, result.resolvedModules, files, cwd, root),
        ...unreadField,
      }, null, 2));
    } else {
      if (filesFlag) {
        // Preflight block (#447) on stderr, so stdout stays a pure ADF document
        // for `--bundle > context.adf` pipelines.
        for (const line of preflightAnswer(aiDir, manifest, result.resolvedModules, files, cwd, root).lines) console.error(line);
      }
      for (const line of warnLines(unreadText)) console.error(line);
      console.log(formatAdf(result.mergedDocument));
    }
  } else {
    // Module list only
    const triggerMatches = buildTriggerReport(manifest, resolvedModules, dedupKeywords, phrases);
    recordAdfResolutionEvent(options.configPath, {
      source: 'context',
      keywords: dedupKeywords,
      phrases: named,
      candidateModules,
      resolvedModules,
      triggerMatches,
    });

    if (options.format === 'json') {
      console.log(JSON.stringify({
        keywords: dedupKeywords,
        ...phrasesField,
        resolvedModules,
        triggerMatches,
        ...filesFields(aiDir, manifest, resolvedModules, files, cwd, root),
        ...unreadField,
      }, null, 2));
    } else {
      const warnings = warnLines(unreadText);
      if (filesFlag) {
        // Preflight answer (#447): what binds the file, before the module detail.
        const answer = preflightAnswer(aiDir, manifest, resolvedModules, files, cwd, root);
        for (const line of [...answer.lines, ...warnings]) console.log(line);
        // One short answer only when the task loads nothing either (#460).
        if (!answer.binds && answer.preflight.taskModules.length === 0) return EXIT_CODE.SUCCESS;
        console.log('');
      } else {
        for (const line of warnings) console.log(line);
      }
      console.log(`  Keywords: ${dedupKeywords.join(', ')}`);
      if (phrases.length > 0) console.log(`  Phrases: ${phrases.join(', ')}`);
      console.log(`  Resolved modules:`);
      for (const mod of resolvedModules) {
        const isDefault = manifest.defaultLoad.includes(mod);
        console.log(`    ${mod} (${isDefault ? 'DEFAULT' : 'ON_DEMAND'})`);
      }
    }
  }

  return EXIT_CODE.SUCCESS;
}

/** The answer without `.ai/manifest.adf`: the same JSON keys, with nothing resolved and `rulesWritten: false`. */
function noSetupContext(options: CLIOptions, files: string[], aiDir: string, keywords: string[]): number {
  // A repository with no setup gets no file from Charter: no `<configPath>/telemetry/` for this run.
  setTelemetryFlagOptOut(true);
  const { preflight, lines, rulesWritten, rulesElsewhere } = noSetupAnswer(aiDir, files, process.cwd(), keywords);
  if (options.format === 'json') {
    console.log(JSON.stringify({
      keywords, resolvedModules: [], triggerMatches: [], ...preflightFields(preflight, false), rulesWritten,
      ...(rulesElsewhere.length > 0 ? { rulesElsewhere } : {}),
    }, null, 2));
  } else {
    for (const line of lines) console.log(line);
  }
  return EXIT_CODE.SUCCESS;
}

/**
 * Preflight fields for `--files` (#447): live ceiling headroom (#443), the
 * load-bearing rules of resolved on-demand modules with source locations,
 * modules that are missing, unreadable or could not be parsed (`unreadable`), `binds` (false means
 * Charter has nothing file-specific to add), then `contract` (#445), `tests`
 * and `testsUnknown` (#444), `fresh` (#440), `nextActions` and `taskModules`
 * (#460: modules only `--keywords` loaded, which never set `binds`), and
 * `pathRules` (rules, in any module, whose text names one of the files).
 * `history` (#437): per file, the files that changed in the same commits.
 * `rulesWritten` is false only when there is no manifest (adf-context-nosetup.ts).
 * Additive: present only with --files; the existing keys keep their order.
 */
function filesFields(
  aiDir: string,
  manifest: ReturnType<typeof parseManifest>,
  resolvedModules: string[],
  files: string[],
  cwd: string,
  root: string,
): Partial<Preflight> & { binds?: boolean; rulesWritten?: boolean } {
  if (files.length === 0) return {};
  const { preflight, binds } = preflightAnswer(aiDir, manifest, resolvedModules, files, cwd, root);
  return { ...preflightFields(preflight, binds), rulesWritten: true };
}

function preflightFields(preflight: Preflight, binds: boolean): Partial<Preflight> & { binds: boolean } {
  const { rules, ceilings, unreadable, contract, tests, testsUnknown, fresh, nextActions, taskModules, pathRules, history } = preflight;
  return {
    ceilings, rules, unreadable, binds, contract, tests, testsUnknown, fresh, nextActions, taskModules, pathRules,
    ...(preflight.pathRulesUnchecked ? { pathRulesUnchecked: preflight.pathRulesUnchecked } : {}),
    history,
  };
}
