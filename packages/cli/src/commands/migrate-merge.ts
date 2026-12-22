/** What adf migrate writes to a section under each --merge-strategy. */

import { DuplicateIndex, exactDuplicateKey, sectionItemKeys } from '@stackbilt/adf';
import type { AdfSection, MigrationItem } from '@stackbilt/adf';
import { itemsForAdf } from './code-block-text';

export type MergeStrategy = 'append' | 'dedupe' | 'replace';

/** What one run has written so far, across every source. */
export interface MergeRun {
  /** dedupe and replace: one copy a run of the same text (#448). */
  seen: DuplicateIndex;
  /** replace: the sections this run has written; a later source adds to them (#538). */
  replaced: Set<string>;
}

export function newMergeRun(): MergeRun {
  return { seen: new DuplicateIndex(), replaced: new Set() };
}

export interface SectionMerge {
  items: MigrationItem[];
  /** The items as .adf list items. */
  texts: string[];
  /** The section these take the place of; undefined when they are added. */
  replaces?: AdfSection;
}

/** What the strategy writes to one section. The plan and the merge both ask this, so that they agree. */
export function mergeSection(
  modulePath: string,
  existing: AdfSection | undefined,
  sectionKey: string,
  items: MigrationItem[],
  strategy: MergeStrategy,
  run: MergeRun,
): SectionMerge {
  const fresh = strategy === 'append' ? items : run.seen.takeNew(items);
  const texts = fresh.flatMap(itemsForAdf);
  if (strategy !== 'replace' || texts.length === 0) return { items: fresh, texts };
  const place = `${modulePath}#${sectionKey}`;
  const first = !run.replaced.has(place);
  run.replaced.add(place);
  return { items: fresh, texts, replaces: first ? existing : undefined };
}

/** For the plan: how many items a replaced section had, and how many of them go. */
export function replacedNote({ replaces, texts }: SectionMerge): string {
  if (!replaces) return '';
  const { content } = replaces;
  const keys = sectionItemKeys(replaces);
  // A text section's first key is that of its whole text; a map or metric section has none
  const old = content.type === 'text' ? (keys.length > 1 ? keys.slice(1) : keys) : keys;
  const count = 'entries' in content ? content.entries.length : old.length;
  const kept = new Set(texts.map(exactDuplicateKey));
  const gone = 'entries' in content ? count : old.filter(key => !kept.has(key)).length;
  return ` (in place of ${count}${gone > 0 ? `, ${gone} of them not in the new text` : ''})`;
}
