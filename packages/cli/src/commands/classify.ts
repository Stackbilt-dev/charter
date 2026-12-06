/**
 * charter classify <subject>
 *
 * Classifies a change description as SURFACE/LOCAL/CROSS_CUTTING.
 * Pure heuristic - no LLM required.
 */

import type { CLIOptions } from '../index';
import { CLIError, EXIT_CODE } from '../index';
import { heuristicClassify, determineRecommendation } from '@stackbilt/classify';

/** Global flags that take a value (see run() in index.ts). */
const GLOBAL_VALUE_FLAGS = new Set(['--format', '--config']);

/**
 * The words of the subject: every argument except flags and the values of
 * `--format` and `--config`. Without dropping those values, `--format json`
 * would add `json` to the subject and change the classification (#446).
 * A quoted argument with whitespace is subject text even if it starts with `--`.
 *
 * run() reads each value with getFlag: the argument after the first occurrence
 * of the flag, even one that is itself a flag. Exactly those arguments are
 * dropped, so `--config --format json` sets the format to json and `json` is
 * not a word, while the argument after a second `--format` is subject text,
 * because run() never reads it.
 */
export function classifySubject(args: string[]): string {
  const values = new Set<number>();
  for (const flag of GLOBAL_VALUE_FLAGS) {
    const i = args.indexOf(flag);
    if (i !== -1 && i + 1 < args.length) values.add(i + 1);
  }
  return args
    .filter((arg, i) => !values.has(i) && !(arg.startsWith('--') && !/\s/.test(arg)))
    .join(' ');
}

export async function classifyCommand(options: CLIOptions, args: string[]): Promise<number> {
  const subject = classifySubject(args);

  if (!subject) {
    throw new CLIError(
      'Usage: charter classify <change description>\nExample: charter classify "Add OAuth2 integration for partner API"'
    );
  }

  const result = heuristicClassify(subject);
  const recommendation = determineRecommendation(result.suggestedClass, 'CLEAR', false);

  if (options.format === 'json') {
    console.log(JSON.stringify({ ...result, recommendation }, null, 2));
    return EXIT_CODE.SUCCESS;
  }

  const icon = result.suggestedClass === 'CROSS_CUTTING' ? '[high]'
    : result.suggestedClass === 'LOCAL' ? '[mid]'
    : '[low]';

  const recIcon = recommendation === 'APPROVE' ? '[ok]'
    : recommendation === 'ESCALATE' ? '[escalate]'
    : '[warn]';

  console.log('');
  console.log(`  ${icon} Classification: ${result.suggestedClass}`);
  console.log(`     Confidence: ${result.confidence}`);
  console.log(`     Recommendation: ${recIcon} ${recommendation}`);
  console.log('');
  console.log('  Signals:');
  for (const signal of result.signals) {
    console.log(`    - ${signal}`);
  }
  console.log('');

  if (result.suggestedClass === 'CROSS_CUTTING') {
    console.log('  [warn] Cross-cutting changes require architectural review.');
    console.log('');
  }

  return EXIT_CODE.SUCCESS;
}
