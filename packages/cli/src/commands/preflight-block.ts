/**
 * The preflight block every vendor pointer and all `adf compile` output carry (#448).
 *
 * One constant, so no vendor file can say something the others don't. It sits
 * between `charter:*` sentinels, which 2.1.0 already skips in tidy, doctor and
 * migrate.
 *
 * The block is not a sign that Charter owns the file: pasted into a
 * hand-written file, it must not make that file safe to overwrite. So it is not
 * in POINTER_MARKERS, and holds none of those phrases.
 *
 * A leaf module (imports nothing from commands/), so it is safe to use while
 * the adf.ts import cycle loads (#355).
 */

import { codeFenceMask, findCodeFences } from '@stackbilt/adf';
import type { CodeFence } from '@stackbilt/adf';
import packageJson from '../../package.json';

/** First CLI version whose `adf context --files` prints the preflight answer (#447). */
export const PREFLIGHT_SINCE = '3.0.0';

export const PREFLIGHT_BLOCK_START = '<!-- charter:preflight:start -->';
export const PREFLIGHT_BLOCK_END = '<!-- charter:preflight:end -->';

/** The file the example answer below is about. */
export const PREFLIGHT_EXAMPLE_FILE = 'packages/adf/src/parser.ts';

/**
 * Real output of `charter adf context --files packages/adf/src/parser.ts` in
 * Charter's own repo at ee121bd, trimmed: each line is complete, and the other
 * four Binds lines, the Run first reason, the Fresh line and the module list
 * are left out. A test renders these lines through the real formatter.
 */
export const PREFLIGHT_EXAMPLE_LINES: readonly string[] = [
  'Binds:     adf-dev.adf → "ADF package has zero runtime dependencies"  (.ai/adf-dev.adf:18)',
  'Headroom:  parser_loc 214/247 → 33 lines left [pass] (core.adf)',
  'Contract:  not pinned by a contract test (JSON output and exit codes it affects are still semver-governed)',
  'Run first: pnpm exec vitest run packages/adf/src/__tests__/parser.test.ts',
];

/**
 * The example is indented, not code-fenced, so removing the block line by line
 * never unbalances a user's fences. There is no heading: it would change which
 * section the text around the block belongs to.
 *
 * When this text changes, add the old version to SUPERSEDED_BLOCKS.
 */
const BLOCK = [
  PREFLIGHT_BLOCK_START,
  'Before editing a file, run `charter adf context --files <path>`: it tells you the rules that bind it, its headroom, whether a contract test pins it, and the test to run first. `unknown` means Charter found no evidence. "Nothing binds" means it has nothing specific to that file, so move on (default modules still apply).',
  '',
  `Example only, to show the format: saved, trimmed output for \`${PREFLIGHT_EXAMPLE_FILE}\` in Charter's own source repo. Take rules, numbers and test commands from your own run, not from here.`,
  '',
  ...PREFLIGHT_EXAMPLE_LINES.map(line => `    ${line}`),
  '',
  `Needs Charter CLI ${PREFLIGHT_SINCE} or newer (\`charter --version\`); without it, skip this step. Not on PATH? Try \`pnpm exec charter\` or \`npm exec --no --package=@stackbilt/cli -- charter\`. Modules not in \`.ai/\`? Add \`--ai-dir <dir>\`. Optional: \`charter_context\` (MCP, from \`charter serve\`) returns session state.`,
  PREFLIGHT_BLOCK_END,
].join('\n');

/** Earlier versions of the block, so old copies are still recognised. Empty: this is the first. */
const SUPERSEDED_BLOCKS: readonly string[] = [];

const linesOf = (text: string): string[] => text.split('\n').map(l => l.trim()).filter(Boolean);
const KNOWN_BLOCKS = new Set([BLOCK, ...SUPERSEDED_BLOCKS].map(b => linesOf(b).join('\n')));

/** Every line Charter has generated for the block (trimmed, non-blank). */
export const PREFLIGHT_BLOCK_LINES: readonly string[] = [BLOCK, ...SUPERSEDED_BLOCKS].flatMap(linesOf);
const GENERATED = new Set(PREFLIGHT_BLOCK_LINES);

function parseVersion(version: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  return m ? m.slice(1, 4).map(Number) : null;
}

/**
 * Does a CLI of this version print the preflight answer? Prerelease and build
 * suffixes are ignored; a version that cannot be read counts as no.
 */
export function hasPreflight(version: string): boolean {
  const have = parseVersion(version);
  const need = parseVersion(PREFLIGHT_SINCE);
  if (!have || !need) return false;
  const i = have.findIndex((n, at) => n !== need[at]);
  return i === -1 || have[i] > need[i];
}

/**
 * The block for the CLI that is generating the file, or '' when that CLI has no
 * preflight answer to advertise (#397).
 */
export function preflightBlock(version: string = packageJson.version): string {
  return hasPreflight(version) ? BLOCK : '';
}

/**
 * `content` without the lines Charter generated for the block, markers
 * included. Anything the user added or changed stays visible. Run this before
 * stripCharterSentinels, which would hide the user's edits too, and everything
 * to the end of the file when the end marker is missing.
 *
 * `aiDir` also matches lines whose `.ai/` was renamed to a custom directory.
 */
export function withoutPreflightLines(content: string, aiDir = '.ai'): string {
  const known = aiDir === '.ai' ? GENERATED
    : new Set(PREFLIGHT_BLOCK_LINES.flatMap(l => [l, l.replaceAll('.ai/', `${aiDir}/`)]));
  return content.split('\n').filter(l => !known.has(l.trim())).join('\n');
}

export interface SplitPreflight {
  /** The file without any block: generated ones, edited ones and stray generated lines. */
  rest: string;
  /** Blocks the user edited (added, changed or removed a line), verbatim with their markers. */
  edited: string[];
}

/**
 * Call `take` with each block and drop it from `content` when that returns
 * true. A start marker with no end marker is not a block, and a block inside a
 * closed code fence is the user's quotation, so both stay.
 */
function removeBlocks(content: string, take: (block: string, edited: boolean) => boolean): string[] {
  const lines = content.split('\n');
  const rest: string[] = [];
  let fences = findCodeFences(lines);
  let inCode = closedFenceMask(lines.length, fences);
  let f = 0; // the first fence that may still reach past the current line
  for (let i = 0; i < lines.length; i++) {
    if (!inCode[i] && lines[i].trim() === PREFLIGHT_BLOCK_START) {
      let next = i + 1;
      while (next < lines.length && lines[next].trim() !== PREFLIGHT_BLOCK_START && lines[next].trim() !== PREFLIGHT_BLOCK_END) next++;
      if (next < lines.length && lines[next].trim() === PREFLIGHT_BLOCK_END) {
        const block = lines.slice(i, next + 1);
        const text = block.join('\n');
        if (!take(text, !KNOWN_BLOCKS.has(linesOf(text).join('\n')))) rest.push(...block);
        // A fence left open inside the block ends with it, so read the fences
        // again from the next line. Only a fence that crosses the end marker
        // can change: without one, the reading already starts afresh there.
        while (f < fences.length && fences[f].end <= next + 1) f++;
        if (f < fences.length && fences[f].start <= next) {
          fences = findCodeFences(lines, next + 1);
          inCode = closedFenceMask(lines.length, fences);
          f = 0;
        }
        i = next;
        continue;
      }
    }
    rest.push(lines[i]);
  }
  return rest;
}

/** mask[i]: line i is inside a closed fence (fence lines included), as codeFenceMask(lines, true) marks it. */
function closedFenceMask(length: number, fences: readonly CodeFence[]): boolean[] {
  const mask = new Array<boolean>(length).fill(false);
  for (const fence of fences) if (!fence.open) mask.fill(true, fence.start, fence.end);
  return mask;
}

/** Separate the block from the rest of a file. A start marker with no end marker is just a stray line. */
export function splitPreflightBlock(content: string): SplitPreflight {
  const edited: string[] = [];
  const rest = removeBlocks(content, (block, isEdited) => {
    if (isEdited) edited.push(block.trimEnd());
    return true;
  });
  const inCode = codeFenceMask(rest, true);
  return { rest: rest.filter((l, i) => inCode[i] || !GENERATED.has(l.trim())).join('\n'), edited };
}

/**
 * `content` without its unedited blocks, for text that is carried into a file
 * that gets its own block. Edited blocks, and everything around a removed one,
 * stay as they are.
 */
export function withoutPristineBlocks(content: string): string {
  return removeBlocks(content, (_block, isEdited) => !isEdited).join('\n');
}

/**
 * Put the user's edited block back in a regenerated pointer, in place of the
 * generated one (or before the first section when there is none).
 */
export function withEditedBlocks(pointer: string, edited: readonly string[]): string {
  if (edited.length === 0) return pointer;
  const text = edited.join('\n\n');
  const at = pointer.indexOf(BLOCK);
  if (at !== -1) return pointer.slice(0, at) + text + pointer.slice(at + BLOCK.length);
  const section = pointer.search(/^## /m);
  if (section === -1) return `${pointer.trimEnd()}\n\n${text}\n`;
  return `${pointer.slice(0, section).trimEnd()}\n\n${text}\n\n${pointer.slice(section)}`;
}
