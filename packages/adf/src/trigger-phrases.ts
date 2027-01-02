/**
 * Triggers that are more than one plain word (#551): `dependency graph`, `auto-route`, `DATA_AUTHORITY`.
 *
 * A task is split into single words before it is compared with triggers, so such a trigger never equals one
 * of them. This finds the ones a task names, and where. They are handed on apart from the words, because the
 * prefix stem of the ADF spec (§3) is for words: `react native` is not a stem of `react native web`.
 */

import type { Manifest } from './types';
import { isKeywordMatch } from './manifest';

/** Letters and digits of any script. A `+` or `#` at the end belongs to the word, so `c++` and `c#` are not `c`. */
const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:[+#]+(?![\p{L}\p{M}\p{N}+#]))?/gu;
/** A trigger that the words of a task can equal; it needs no help. */
const PLAIN_TRIGGER_RE = /^[a-z0-9]{2,}$/i;

/** A trigger that a task names, lowercased, and each place in the task (start and end offset) that does. */
export interface PhraseMatch {
  trigger: string;
  ranges: Array<[start: number, end: number]>;
}

interface Word {
  text: string;
  start: number;
  end: number;
  /** A comma, the end of a sentence or the like stands before it. */
  startsClause: boolean;
}

/** The words of a trigger, lowercased. Empty when it has no letter or digit: no task can match it. */
export function triggerWords(trigger: string): string[] {
  return readWords(trigger).map(word => word.text);
}

/**
 * The on-demand triggers that `task` names although they are not one plain word. The words of the trigger must
 * follow each other in the task, each equal or a prefix stem (`dependency graphs`). Spaces, `-`, `_`, `/` and `.`
 * between them are alike; the end of a clause, a list item or a paragraph is crossed only where the trigger has
 * one too (`St. Louis`).
 */
export function matchTriggerPhrases(manifest: Manifest, task: string): PhraseMatch[] {
  const phrases = new Map<string, Word[]>();
  for (const trigger of manifest.onDemand.flatMap(m => m.triggers)) {
    if (!PLAIN_TRIGGER_RE.test(trigger)) phrases.set(trigger.toLowerCase(), readWords(trigger));
  }
  if (phrases.size === 0) return [];
  const words = readWords(task);
  const matches: PhraseMatch[] = [];
  for (const [trigger, parts] of phrases) {
    if (parts.length === 0) continue;
    const ranges: PhraseMatch['ranges'] = [];
    words.forEach((word, at) => {
      if (isNamedAt(words, at, parts)) ranges.push([word.start, words[at + parts.length - 1].end]);
    });
    if (ranges.length > 0) matches.push({ trigger, ranges });
  }
  return matches;
}

function isNamedAt(words: Word[], at: number, parts: Word[]): boolean {
  return parts.every((part, i) => {
    const word: Word | undefined = words[at + i];
    return word !== undefined && (i === 0 || !word.startsClause || part.startsClause) && isKeywordMatch(part.text, word.text);
  });
}

function readWords(text: string): Word[] {
  const words: Word[] = [];
  let end = 0;
  for (const match of text.matchAll(WORD_RE)) {
    const start = match.index!;
    const startsClause = endsClause(text.slice(end, start));
    end = start + match[0].length;
    words.push({ text: match[0].normalize('NFC').toLowerCase(), start, end, startsClause });
  }
  return words;
}

/** Whether the text between two words separates them. Other than `,` and `;`, a mark does only next to a space: not in `node.js`. */
function endsClause(gap: string): boolean {
  return /[,;]/.test(gap)
    || (/\s/.test(gap) && /[.:!?()[\]{}]/.test(gap))
    || /\n[ \t\r]*(?:\n|[-*+>]\s)/.test(gap);
}
