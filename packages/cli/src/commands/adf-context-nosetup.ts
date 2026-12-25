/**
 * `charter adf context --files` in a repository with no `.ai/` folder
 * (#437): the parts of the preflight answer that need no setup. The first
 * test, the files that change with the file, contract tests and the live git
 * state all come from the repository itself, so an agent gets an answer on
 * first contact, and one line says that no rules are written yet.
 *
 * Only for `--files` without `--bundle` and without an explicit `--ai-dir`:
 * every other form of `adf context` needs the manifest and fails as before,
 * and so does an `.ai/` folder without a `manifest.adf`.
 */

import type { Manifest } from '@stackbilt/adf';
import { buildPreflight, fileLabels } from './adf-preflight';
import type { Preflight } from './adf-preflight';
import { formatPreflightParts } from './adf-preflight-parts';
import { resolvePathTokenRoot } from './adf-path-tokens';
import { listRepoFiles } from './contract-pins';
import { NOT_A_WORK_TREE, readHistoryLog } from './file-history';
import { shownPath } from './shell-quote';

/** The first line of the text answer. */
export const NO_RULES_LINE = 'No rules are written for this repository yet (no .ai/manifest.adf; `charter adf init` adds them). From its git history and tests:';

const EMPTY_MANIFEST: Manifest = { version: '0.1', defaultLoad: [], onDemand: [], rules: [], sync: [], cadence: [], metrics: [], vendors: [] };

export interface NoSetupAnswer {
  preflight: Preflight;
  lines: string[];
  /**
   * false: no manifest anywhere in the repository. 'unknown': there is no
   * `.ai/manifest.adf`, but a `manifest.adf` in another folder (`rulesElsewhere`).
   */
  rulesWritten: false | 'unknown';
  /** Folders, from the repository root, that hold a `manifest.adf`; empty when there is none. */
  rulesElsewhere: string[];
}

/** At most this many other manifest folders are named. */
const MAX_ELSEWHERE = 3;

/**
 * `keywords`: the `--keywords` given with `--files`. They route to modules,
 * and there are none, so the answer says they were not used.
 */
export function noSetupAnswer(aiDir: string, files: string[], cwd: string = process.cwd(), keywords: string[] = []): NoSetupAnswer {
  const root = resolvePathTokenRoot(aiDir, cwd);
  const preflight = buildPreflight(aiDir, EMPTY_MANIFEST, [], files, cwd, root);
  const labels = fileLabels(aiDir, files, cwd, root);
  // Rules kept in another folder are not "no rules": say where, and how to read them.
  const rulesElsewhere = listRepoFiles(root)
    .filter(f => f.endsWith('/manifest.adf') && !f.includes('node_modules/'))
    .map(f => f.slice(0, -'/manifest.adf'.length))
    .sort()
    .slice(0, MAX_ELSEWHERE);
  let head = NO_RULES_LINE;
  if (rulesElsewhere.length > 0) {
    const dir = rulesElsewhere[0];
    const more = rulesElsewhere.length > 1 ? ` (also in ${rulesElsewhere.slice(1).map(shownPath).join(', ')})` : '';
    head = `No .ai/manifest.adf here, but ${shownPath(dir)}/manifest.adf exists${more}: its rules are not read. Pass --ai-dir ${shownPath(dir)} from the repository root to read them. From the git history and tests:`;
  } else if (!preflight.fresh.available) {
    // Why git gave nothing: not a repository, no git program, or a repository git refuses to read (one more git call, here only).
    const why = readHistoryLog(root, '.').unknown;
    const what = why === null || why === NOT_A_WORK_TREE ? 'this folder is not in a git repository' : `git could not read this folder (${why})`;
    head = `No rules are written here (no .ai/manifest.adf), and ${what}, so there is no history to answer from. From the files here:`;
  }
  const lines = [head];
  if (keywords.length > 0) lines.push('--keywords was not used: keywords load rule modules, and there are none.');
  lines.push(...formatPreflightParts(preflight, labels));
  return { preflight, lines, rulesWritten: rulesElsewhere.length > 0 ? 'unknown' : false, rulesElsewhere };
}
