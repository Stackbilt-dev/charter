/**
 * ADF Merger — pure document merge logic and token estimation.
 *
 * Merges multiple ADF documents into one by combining sections with
 * matching keys. Provides rough token estimation for budget tracking.
 */

import type { AdfDocument, AdfSection } from './types';

// ============================================================================
// Document Merging
// ============================================================================

/**
 * Merge multiple ADF documents into one.
 * Sections with the same key, the same form and the same text on the header line
 * become one: lists concatenated, texts joined, maps concatenated, metrics
 * concatenated. Others stay sections of their own, next to each other, so that
 * nothing a module says is left out (#546).
 */
export function mergeDocuments(docs: AdfDocument[]): AdfDocument {
  const sectionMap = new Map<string, AdfSection[]>();

  for (const doc of docs) {
    for (const section of doc.sections) {
      const sameKey = sectionMap.get(section.key) ?? [];
      sectionMap.set(section.key, sameKey);
      const existing = sameKey.find(s => isEmpty(s) || isEmpty(section)
        || (s.content.type === section.content.type && s.inline === section.inline));
      if (!existing) {
        // Deep clone to avoid mutation
        sameKey.push(JSON.parse(JSON.stringify(section)));
      } else {
        mergeSectionContent(existing, section);
      }
    }
  }

  return {
    version: '0.1',
    sections: [...sectionMap.values()].flat(),
  };
}

/** A header with nothing after it or under it, which the parser reads as empty text. */
function isEmpty({ content }: AdfSection): boolean {
  return content.type === 'text' && content.value === '';
}

function mergeSectionContent(target: AdfSection, source: AdfSection): void {
  if (isEmpty(target)) {
    target.content = JSON.parse(JSON.stringify(source.content));
    if (source.inline !== undefined) target.inline = source.inline;
  } else if (target.content.type === 'list' && source.content.type === 'list') {
    target.content.items.push(...source.content.items);
  } else if (target.content.type === 'map' && source.content.type === 'map') {
    target.content.entries.push(...source.content.entries);
  } else if (target.content.type === 'text' && source.content.type === 'text' && !isEmpty(source)) {
    target.content.value = target.content.value + '\n' + source.content.value;
  } else if (target.content.type === 'metric' && source.content.type === 'metric') {
    target.content.entries.push(...source.content.entries);
  }

  // Promote weight: if either is load-bearing, result is load-bearing
  if (source.weight === 'load-bearing' || target.weight === 'load-bearing') {
    target.weight = 'load-bearing';
  } else if (source.weight === 'advisory' && !target.weight) {
    target.weight = 'advisory';
  }
}

// ============================================================================
// Token Estimation
// ============================================================================

/**
 * Rough token estimate: ~4 chars per token for English text.
 */
export function estimateTokens(doc: AdfDocument): number {
  let charCount = 0;
  for (const section of doc.sections) {
    charCount += section.key.length + 2; // key + colon + space
    charCount += section.inline?.length ?? 0; // text on the header line (#546)
    switch (section.content.type) {
      case 'text':
        charCount += section.content.value.length;
        break;
      case 'list':
        for (const item of section.content.items) {
          charCount += item.length + 4; // dash + space + newline
        }
        break;
      case 'map':
        for (const entry of section.content.entries) {
          charCount += entry.key.length + entry.value.length + 4;
        }
        break;
      case 'metric':
        for (const entry of section.content.entries) {
          // key: value / ceiling [unit]
          charCount += entry.key.length + String(entry.value).length +
            String(entry.ceiling).length + entry.unit.length + 8;
        }
        break;
    }
  }
  return Math.ceil(charCount / 4);
}
