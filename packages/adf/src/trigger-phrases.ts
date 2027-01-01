/**
 * Triggers that are more than one plain word (#551): `dependency graph`, `auto-route`, `DATA_AUTHORITY`.
 *
 * A task is split into single words before it is compared with triggers, so such a trigger never equals one
 * of them. This finds the ones a task names and gives each back as one keyword, which then matches by
 * equality: `resolveModules` stays the algorithm of the ADF spec (§3).
 */

import type { Manifest } from './types';
import { isKeywordMatch } from './manifest';

/** Letters and digits of any script. A `+` or `#` at the end belongs to the word, so `c++` and `c#` are not `c`. */
const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:[+#]+(?![\p{L}\p{M}\p{N}+#]))?/gu;
/** What `tokenizeTask` gives as one keyword; such a trigger needs no help. */
const PLAIN_TRIGGER_RE = /^[a-z0-9]{2,}$/i;

/** The words of a trigger, lowercased. Empty when it has no letter or digit: no task can match it. */
export function triggerWords(trigger: string): string[] {
  return trigger.normalize('NFC').toLowerCase().match(WORD_RE) ?? [];
}

/**
 * The on-demand triggers, lowercased, that `task` names although they are not one plain word. The words of the
 * trigger must follow each other in the task, each equal or a prefix stem (`dependency graphs`). Spaces, `-`, `_`,
 * `/` and `.` between them are alike; the end of a clause, a list item or a paragraph is not crossed.
 */
export function matchTriggerPhrases(manifest: Manifest, task: string): string[] {
  const phrases = new Map<string, string[]>();
  for (const trigger of manifest.onDemand.flatMap(m => m.triggers)) {
    if (!PLAIN_TRIGGER_RE.test(trigger)) phrases.set(trigger.toLowerCase(), triggerWords(trigger));
  }
  if (phrases.size === 0) return [];
  const clauses = splitClauses(task);
  return [...phrases].filter(([, words]) => words.length > 0 && clauses.some(c => hasRun(c, words))).map(([phrase]) => phrase);
}

/**
 * Whether `word`, a keyword of a task, comes from the text of one of `phrases`. The tokenizer keeps only a-z and 0-9
 * and joins what no space separates, so the text of a trigger can come back as `c` (`c++`), `donnes` (`données`),
 * `dataauthority` or, with what stood next to it, `dependencygraphts`. A trigger of one plain word is not a phrase.
 */
export function isPhrasePart(word: string, phrases: Iterable<string>): boolean {
  const w = word.toLowerCase();
  for (const phrase of phrases) {
    if (PLAIN_TRIGGER_RE.test(phrase)) continue;
    const words = triggerWords(phrase);
    for (let from = 0; from < words.length; from++) {
      for (let to = words.length; to > from; to--) {
        const run = words.slice(from, to).join('');
        // An accent written as a character of its own (NFD) leaves its letter
        const forms = [run, asKeyword(run), asKeyword(run.normalize('NFD'))].filter(form => form !== '');
        if (forms.some(form => isKeywordMatch(form, w))) return true;
        if (words.length > 1 && to - from === words.length && forms.some(form => form.length >= 4 && w.includes(form))) return true;
      }
    }
  }
  return false;
}

/** What the tokenizer leaves of a word. */
function asKeyword(word: string): string {
  return word.replace(/[^a-z0-9]/g, '');
}

function hasRun(clause: string[], words: string[]): boolean {
  return clause.some((_, i) => words.every((w, j) => i + j < clause.length && isKeywordMatch(w, clause[i + j])));
}

/** The words of `task`, in one list per clause. */
function splitClauses(task: string): string[][] {
  const text = task.normalize('NFC').toLowerCase();
  const clauses: string[][] = [[]];
  let end = 0;
  for (const match of text.matchAll(WORD_RE)) {
    if (endsClause(text.slice(end, match.index))) clauses.push([]);
    clauses[clauses.length - 1].push(match[0]);
    end = match.index! + match[0].length;
  }
  return clauses;
}

/** Whether the text between two words separates them. Other than `,` and `;`, a mark does only next to a space: not in `node.js`. */
function endsClause(gap: string): boolean {
  return /[,;]/.test(gap)
    || (/\s/.test(gap) && /[.:!?()[\]{}]/.test(gap))
    || /\n[ \t\r]*(?:\n|[-*+>]\s)/.test(gap);
}
