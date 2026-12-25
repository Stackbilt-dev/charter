/**
 * `charter adf context --files` in a repository with no `.ai/manifest.adf`
 * (#437): the parts of the preflight answer that need no setup. The first
 * test, the files that change with the file, contract tests and the live git
 * state all come from the repository itself, so an agent gets an answer on
 * first contact, and one line says that no rules are written yet.
 *
 * Only for `--files` without `--bundle` and without an explicit `--ai-dir`:
 * every other form of `adf context` needs the manifest and fails as before.
 */

import type { Manifest } from '@stackbilt/adf';
import { buildPreflight, fileLabels } from './adf-preflight';
import type { Preflight } from './adf-preflight';
import { formatPreflightParts } from './adf-preflight-parts';
import { resolvePathTokenRoot } from './adf-path-tokens';

/** The first line of the text answer. */
export const NO_RULES_LINE = 'No rules are written for this repository yet (no .ai/manifest.adf; `charter adf init` adds them). From its git history and tests:';

const EMPTY_MANIFEST: Manifest = { version: '0.1', defaultLoad: [], onDemand: [], rules: [], sync: [], cadence: [], metrics: [], vendors: [] };

export interface NoSetupAnswer {
  preflight: Preflight;
  lines: string[];
}

export function noSetupAnswer(aiDir: string, files: string[], cwd: string = process.cwd()): NoSetupAnswer {
  const root = resolvePathTokenRoot(aiDir, cwd);
  const preflight = buildPreflight(aiDir, EMPTY_MANIFEST, [], files, cwd, root);
  const labels = fileLabels(aiDir, files, cwd, root);
  return { preflight, lines: [NO_RULES_LINE, ...formatPreflightParts(preflight, labels)] };
}
