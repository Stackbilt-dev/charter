/**
 * What `charter bootstrap` writes into core.adf on first contact.
 *
 * Cited or absent: bootstrap runs in repositories it has never seen, so it must
 * not write a rule nobody there made. `charter adf init` hands out the template
 * with its three starter rules, for a team to edit. Bootstrap leaves CONSTRAINTS
 * out; populate then adds only the rules it finds evidence for in the repository,
 * each with its source (a commitlint config, CONTRIBUTING, the log, a tsconfig).
 */

import { CORE_SCAFFOLD } from './adf';

const CONSTRAINTS_BLOCK = /^\u26A0\uFE0F CONSTRAINTS \[load-bearing\]:\n(?: {2}- .*\n)+\n/m;

/**
 * CORE_SCAFFOLD without its starter CONSTRAINTS; every other section is the same
 * text. A function, because ./adf and ./bootstrap import each other through the
 * CLI entry: the template is not there yet when this module loads.
 */
export function bootstrapCoreScaffold(): string {
  return CORE_SCAFFOLD.replace(CONSTRAINTS_BLOCK, '');
}
