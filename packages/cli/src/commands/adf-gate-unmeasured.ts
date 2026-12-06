/**
 * Advice for a failing metric that has a METRICS file the gate did not
 * measure (#448): it was not asked to, or it found no file at that path.
 *
 * The gate reads METRICS paths from the directory it runs in. This looks for
 * the file there, then from the directory that holds the `.ai/` dir and from
 * that directory's repo root, so a file looked for from the wrong directory
 * is not called missing (#467 item 8). A path that exists but is not a
 * regular file, such as a directory, is not called missing either. Nothing is
 * measured, and the gate's own path resolution and verdict are untouched.
 */

import * as path from 'node:path';
import { isNotAFile, isRegularFile, posix, realPath } from './adf-gate-rerun';
import { resolvePathTokenRoot } from './adf-path-tokens';
import { shownPath } from './shell-quote';

export interface UnmeasuredAdvice {
  /** The METRICS path the advice is about, as written. */
  path: string;
  repair: string;
  /** Directory to run the Measure command from; null when it would not help or is not known. */
  measureFrom: string | null;
}

/** Where else `file` matches `wanted`: one entry per distinct path, nearest the `.ai/` dir first. */
function foundElsewhere(
  file: string,
  cwd: string,
  aiDir: string,
  wanted: (p: string) => boolean = isRegularFile,
): Array<{ dir: string; file: string }> {
  const found: Array<{ dir: string; file: string }> = [];
  for (const base of [path.dirname(path.resolve(cwd, aiDir)), resolvePathTokenRoot(aiDir, cwd)]) {
    const dir = realPath(base);
    const candidate = path.resolve(dir, file);
    if (dir === cwd || !wanted(candidate)) continue;
    if (!found.some(f => realPath(f.file) === realPath(candidate))) found.push({ dir, file: candidate });
  }
  return found;
}

/**
 * `paths` are the metric's METRICS paths in order (never empty; the gate
 * prefers the last). `looked` is true when `--auto-measure` looked for them
 * and found none. `module` is where the number it used instead is written.
 */
export function unmeasuredAdvice(
  paths: string[],
  looked: boolean,
  module: string,
  aiDir: string,
  givenCwd: string,
): UnmeasuredAdvice {
  const cwd = realPath(givenCwd);
  const lastFirst = [...paths].reverse();
  const here = looked ? undefined : lastFirst.find(p => isRegularFile(path.resolve(cwd, p)));
  if (here !== undefined) {
    return {
      path: here,
      repair: `nothing was measured, because --auto-measure was not used. Run with --auto-measure to measure ${shownPath(here)} before changing anything (the Measure command below)`,
      measureFrom: cwd,
    };
  }

  const elsewhere = lastFirst
    .map(p => ({ path: p, found: foundElsewhere(p, cwd, aiDir) }))
    .find(e => e.found.length > 0);
  const notAFile = lastFirst
    .map(p => ({ path: p, here: isNotAFile(path.resolve(cwd, p)), found: foundElsewhere(p, cwd, aiDir, isNotAFile) }))
    .find(e => e.here || e.found.length > 0);
  const named = elsewhere?.path ?? notAFile?.path ?? lastFirst[0];
  const tried = path.resolve(cwd, named);
  const wrongKind = isNotAFile(tried);
  const problem = wrongKind
    ? `the METRICS path ${shownPath(named)} exists at ${shownPath(posix(tried))} but is not a regular file`
    : `the METRICS file ${shownPath(named)} was not found at ${shownPath(posix(tried))}`;
  const why = looked
    ? `${problem}, so the gate used the number written in ${module}`
    : `nothing was measured, because --auto-measure was not used. Also, ${problem}`;

  if (!elsewhere && notAFile) {
    return {
      path: named,
      repair: wrongKind
        ? `${why}, so it cannot be measured. Ask the owner which file METRICS should name`
        : `${why}. It does exist at ${notAFile.found.map(f => shownPath(posix(f.file))).join(' and ')}, but not as a regular file, so it cannot be measured there either. Ask the owner which file METRICS should name and which directory the gate runs from`,
      // Measuring a directory stops the gate with exit 2.
      measureFrom: null,
    };
  }
  if (!elsewhere) {
    return {
      path: named,
      repair: `${why}. Restore the file so it can be measured. If it moved, ask the owner to update its METRICS path`,
      // With --auto-measure already on, Rerun measures the restored file.
      measureFrom: looked ? null : cwd,
    };
  }
  const exists = `${why}. ${wrongKind ? 'A file with that path does' : 'It does'} exist at ${elsewhere.found.map(f => shownPath(posix(f.file))).join(' and ')}`;
  if (elsewhere.found.length > 1) {
    return {
      path: named,
      repair: `${exists}, so this run probably looked from the wrong directory. Do not create a file or change the METRICS path. Ask the owner which directory the gate runs from, then run it there with --auto-measure. Rerun below uses this same directory`,
      measureFrom: null,
    };
  }
  return {
    path: named,
    // The path alone cannot prove it: another package may have a file of the same name.
    repair: `${exists}, so this run probably looked from the wrong directory. If that is the file METRICS means, do not create a file or change the METRICS path: run the Measure command below in the directory shown. If it is a different file, ${wrongKind ? 'ask the owner which file METRICS should name' : 'restore the missing one instead'}`,
    measureFrom: elsewhere.found[0].dir,
  };
}
