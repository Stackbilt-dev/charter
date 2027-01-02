/**
 * Shared task-to-bundle resolution for MCP getProjectContext.
 *
 * Kept separate from serve.ts so the MCP path can be tested directly and so
 * every transport tokenizes a task with the same `tokenizeTask` the CLI uses
 * (`charter adf bundle --task`). Same task in, same modules out.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  parseAdf,
  parseManifest,
  bundleModules,
  formatAdf,
  resolveModules,
} from '@stackbilt/adf';
import type { BundleResult, Manifest } from '@stackbilt/adf';
import { taskPhrases, tokenizeTask } from '../flags';
import type { TaskPhrase } from '../flags';
// Leaf module, not adf-context.ts: avoids an import cycle through ../index.
import { fileRoutingKeywords, resolvePathTokenRoot } from './adf-path-tokens';
import { preflightAnswer } from './adf-preflight';
import type { Preflight } from './adf-preflight';
import { unreadWarnings, warnLines } from './adf-unread-warnings';

export interface ProjectContextResult {
  keywords: string[];
  /** The triggers of several words that the task names (#551). */
  phrases: TaskPhrase[];
  manifest: Manifest;
  bundle: BundleResult;
  /** Present only when files were given (#447). */
  preflight?: Preflight;
  /** Same text `charter adf context --files` prints first (#447). */
  preflightText?: string;
  /** Text in `.ai/` that the bundle leaves out, or gives without its section (#552); empty when there is none. */
  unreadText: string[];
  /** Present only when files were given: false means nothing file-specific binds them. */
  binds?: boolean;
  /** Present only when files were given: true when a non-empty task came with them. */
  withTask?: boolean;
}

export function resolveProjectContext(aiDir: string, task?: string, files?: string[]): ProjectContextResult {
  const manifestPath = path.join(aiDir, 'manifest.adf');
  const manifest = parseManifest(parseAdf(fs.readFileSync(manifestPath, 'utf-8')));
  const fileList = (files ?? []).map(f => f.trim()).filter(Boolean);
  // One repo-root lookup (memoized per .ai/ dir) for routing and the preflight.
  const cwd = process.cwd();
  const root = fileList.length > 0 ? resolvePathTokenRoot(aiDir, cwd) : cwd;
  // Same keywords, in the same order, as `charter adf context --files ... --keywords ...`.
  const keywords = [...new Set([
    ...(fileList.length > 0 ? fileRoutingKeywords(fileList, aiDir, cwd, root) : []),
    ...(task ? tokenizeTask(task) : []),
  ])];
  const phrases = task ? taskPhrases(task, manifest) : [];
  const named = phrases.map(p => p.trigger);
  const modulePaths = resolveModules(manifest, keywords, named);
  const bundle = bundleModules(
    aiDir,
    modulePaths,
    (p) => fs.readFileSync(p, 'utf-8'),
    keywords,
    manifest,
    named,
  );
  const unreadText = unreadWarnings(aiDir, bundle.resolvedModules);
  if (fileList.length === 0) return { keywords, phrases, manifest, bundle, unreadText };
  const answer = preflightAnswer(aiDir, manifest, bundle.resolvedModules, fileList, cwd, root);
  return {
    keywords,
    phrases,
    manifest,
    bundle,
    unreadText,
    preflight: answer.preflight,
    preflightText: [...answer.lines, ...warnLines(unreadText)].join('\n'),
    binds: answer.binds,
    withTask: Boolean(task && task.trim()),
  };
}

export interface TextContent {
  type: 'text';
  text: string;
}

/**
 * MCP `content` array for getProjectContext.
 * - No files: one item, the ADF bundle, and one with warnings when `.ai/` has
 *   text that Charter does not read as meant (#552).
 * - Files, something binds: the bundle, then the preflight text, then
 *   `{ rules, ceilings, unreadable, binds, contract, tests, testsUnknown,
 *   fresh, nextActions, taskModules, pathRules, history, rulesWritten }` JSON (the CLI's --format json fields),
 *   with `pathRulesUnchecked` when the glob work limit was reached.
 * - Files only, nothing binds: the short preflight line first, then that JSON.
 *   The default-only bundle is left out, so an agent can skip Charter quickly.
 * - Task and files, nothing binds: the task's bundle is still returned (the
 *   caller asked for task context), then the nothing-binds line, then the JSON.
 */
export function projectContextContent(result: ProjectContextResult): TextContent[] {
  const { bundle, preflight, preflightText, binds, withTask, unreadText } = result;
  if (!preflight || preflightText === undefined) {
    const text: TextContent[] = [{ type: 'text', text: formatAdf(bundle.mergedDocument) }];
    if (unreadText.length > 0) text.push({ type: 'text', text: warnLines(unreadText).join('\n') });
    return text;
  }
  const fields: TextContent = {
    type: 'text',
    text: JSON.stringify({
      rules: preflight.rules,
      ceilings: preflight.ceilings,
      unreadable: preflight.unreadable,
      binds: binds === true,
      contract: preflight.contract,
      tests: preflight.tests,
      testsUnknown: preflight.testsUnknown,
      fresh: preflight.fresh,
      nextActions: preflight.nextActions,
      taskModules: preflight.taskModules,
      pathRules: preflight.pathRules,
      ...(preflight.pathRulesUnchecked ? { pathRulesUnchecked: preflight.pathRulesUnchecked } : {}),
      history: preflight.history,
      rulesWritten: true,
      ...(unreadText.length > 0 ? { unreadText } : {}),
    }, null, 2),
  };
  const answer: TextContent = { type: 'text', text: preflightText };
  if (!binds && !withTask) return [answer, fields];
  return [{ type: 'text', text: formatAdf(bundle.mergedDocument) }, answer, fields];
}
