/**
 * What `charter bootstrap` writes into core.adf on first contact.
 *
 * Cited or absent: bootstrap runs in repositories it has never seen, so it must
 * not write a rule nobody there made. `charter adf init` hands out the template
 * with its three starter rules and a starter size limit, for a team to edit.
 * Bootstrap leaves CONSTRAINTS and METRICS out; populate then adds only the rules
 * it finds evidence for in the repository, each with its source (a commitlint
 * config, the log, a package.json, a wrangler config). A limit is added by whoever wants one.
 */

import { CORE_SCAFFOLD } from './adf';

const CONSTRAINTS_BLOCK = /^\u26A0\uFE0F CONSTRAINTS \[load-bearing\]:\n(?: {2}- .*\n)+\n/m;
// `entry_loc: 0 / 500 [lines]` is a limit nobody in the repository asked for, on a file Charter has not found.
const METRICS_BLOCK = /\n\uD83D\uDCCA METRICS:\n(?: {2}\S.*\n)+$/;

/**
 * CORE_SCAFFOLD without its starter CONSTRAINTS and METRICS; every other section
 * is the same text. A function, because ./adf and ./bootstrap import each other through the
 * CLI entry: the template is not there yet when this module loads.
 */
export function bootstrapCoreScaffold(): string {
  return CORE_SCAFFOLD.replace(CONSTRAINTS_BLOCK, '').replace(METRICS_BLOCK, '');
}
