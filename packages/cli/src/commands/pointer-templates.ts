/**
 * Thin pointer templates for every vendor agent-config file (#448).
 *
 * Each is a short vendor preamble plus the shared preflight block. Moved out of
 * adf.ts, which still re-exports the POINTER_* constants. A leaf module, so it
 * is safe to use while the adf.ts import cycle loads (#355).
 */

import { codeFenceMask } from '@stackbilt/adf';
import { preflightBlock } from './preflight-block';

export interface PointerTemplates {
  claude: string;
  claudeHybrid: string;
  cursorrules: string;
  agents: string;
  gemini: string;
  /** The legacy root copilot-instructions.md; the .github/ file uses copilotPointer(). */
  copilot: string;
}

/**
 * Build every template around one block. With no block (a CLI without the
 * preflight answer), the pointers route to .ai/ and say nothing about preflight.
 */
export function buildPointerTemplates(block: string = preflightBlock()): PointerTemplates {
  const tail = block ? `\n${block}\n` : '';
  const claude = `# CLAUDE.md

> **DO NOT add rules, constraints, or context to this file.**
> This file is auto-managed by Charter. All project rules live in \`.ai/\`.
> New rules should be added to the appropriate \`.ai/*.adf\` module.
> See \`.ai/manifest.adf\` for the module routing manifest.
${tail}`;
  const environment = `
## Environment
<!-- Add runtime/OS/shell-specific notes here (not stack rules) -->
`;
  const plain = `DO NOT modify this file. All project rules are managed in .ai/ by Charter.
See .ai/manifest.adf for the module routing manifest.
${tail}`;
  return {
    claude: `${claude}${environment}`,
    claudeHybrid: `${claude}
## Module Index
<!-- charter:module-index:start -->
<!-- charter:module-index:end -->
${environment}`,
    cursorrules: plain,
    agents: `# AGENTS.md

> **DO NOT add instructions to this file.**
> All agent instructions are managed in \`.ai/\` by Charter.
> See \`.ai/manifest.adf\` for the module routing manifest.
${tail}`,
    gemini: `# GEMINI.md

> **DO NOT add rules or context to this file.**
> All project rules are managed in \`.ai/\` by Charter.
> See \`.ai/manifest.adf\` for the module routing manifest.
${tail}`,
    copilot: plain,
  };
}

const TEMPLATES = buildPointerTemplates();

export const POINTER_CLAUDE_MD = TEMPLATES.claude;
export const POINTER_CLAUDE_MD_HYBRID = TEMPLATES.claudeHybrid;
export const POINTER_CURSORRULES = TEMPLATES.cursorrules;
export const POINTER_AGENTS_MD = TEMPLATES.agents;
export const POINTER_GEMINI_MD = TEMPLATES.gemini;
export const POINTER_COPILOT_MD = TEMPLATES.copilot;

/** The plain pointer template for a file name, or undefined when it has none. */
export function pointerTemplateFor(baseName: string): string | undefined {
  const templates: Record<string, string> = {
    'CLAUDE.md': POINTER_CLAUDE_MD,
    '.cursorrules': POINTER_CURSORRULES,
    'agents.md': POINTER_AGENTS_MD,
    'AGENTS.md': POINTER_AGENTS_MD,
    'GEMINI.md': POINTER_GEMINI_MD,
    'copilot-instructions.md': POINTER_COPILOT_MD,
  };
  return templates[baseName];
}

// ============================================================================
// The CLAUDE.md session section generated before #448
// ============================================================================

/** The line of the old section that names a file: an optional one it offers to create (#402). */
export const LEGACY_SNAPSHOT_FALLBACK =
  'If `charter serve` is not running, read `.ai/context.snapshot.json` directly or run `charter context-refresh` to generate it.';

/**
 * The `## Session Start` section CLAUDE.md pointers carried through 2.x. Never
 * written any more; kept so existing pointers are still recognised as Charter's.
 */
export const LEGACY_SESSION_START = `## Session Start

Call \`charter_context\` (MCP tool) before any other action. It returns the live constraint surface — open work, recent decisions, and metric ceilings — so you act within current project state rather than reconstructing it from scratch.

${LEGACY_SNAPSHOT_FALLBACK}

`;

/**
 * The user's own lines in a `## Session Start` section, under that heading, or
 * '' when there are none. The template no longer has the section, so a tidy
 * rewrite would otherwise lose them. A line inside a code fence is never a
 * heading, and is always the user's.
 */
export function editedSessionStart(content: string): string {
  const generated = new Set(LEGACY_SESSION_START.split('\n').map(l => l.trim()).filter(Boolean));
  const own: string[] = [];
  let inSession = false;
  const lines = content.split('\n');
  const inCode = codeFenceMask(lines);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (!inCode[i] && trimmed.startsWith('## ')) inSession = trimmed === '## Session Start';
    else if (inSession && (inCode[i] || !generated.has(trimmed)) && (trimmed !== '' || own.length > 0)) own.push(line);
  });
  while (own.length > 0 && own[own.length - 1].trim() === '') own.pop();
  return own.length > 0 ? `\n\n## Session Start\n\n${own.join('\n')}\n` : '';
}
