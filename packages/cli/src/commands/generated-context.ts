import { LEGACY_SESSION_START } from './pointer-templates';
import { parseAdf } from '@stackbilt/adf';

/**
 * Identify the runtime artifact, not a hand-authored module named context.adf.
 * Read from its sections, so the file still counts after `adf fmt --write`
 * adds decorations and reorders them, or with CRLF line endings (#448).
 */
export function isGeneratedContextModule(file: string, content: string, caseInsensitive = false): boolean {
  if ((caseInsensitive ? file.toLowerCase() : file) !== 'context.adf') return false;
  let sections;
  try {
    sections = parseAdf(content).sections;
  } catch {
    return false;
  }
  const generatedSections = new Set(['ROLE', 'STATE', 'OPEN_WORK', 'RECENT_ACTIVITY', 'PENDING_DECISIONS', 'WARNINGS']);
  if (sections.some(section => !generatedSections.has(section.key))) return false;
  const find = (key: string) => sections.find(section => section.key === key)?.content;
  const role = find('ROLE');
  const state = find('STATE');
  return role?.type === 'text' && role.value === 'Live session snapshot for warm-start context'
    && ['OPEN_WORK', 'RECENT_ACTIVITY', 'PENDING_DECISIONS'].every(key => find(key) !== undefined)
    && state?.type === 'map'
    && ['GENERATED_AT', 'EXPIRES_AT', 'SOURCES_REQUESTED', 'SOURCES_USED', 'REPO_ROOT']
      .every(key => state.entries.some(entry => entry.key === key));
}

/**
 * Remove one exact generated session preamble (written through 2.x, before the
 * preflight block replaced it in #448); leave additions and edits visible.
 */
export function stripGeneratedPointerSession(file: string, content: string): string {
  if (file !== 'CLAUDE.md') return content;
  return content.replace(/\r\n/g, '\n').replace(LEGACY_SESSION_START, '');
}
