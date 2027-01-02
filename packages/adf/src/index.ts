export { parseAdf } from './parser';
export { findUnreadLines } from './unread';
export type { UnreadLine } from './unread';
export { parseSpecAst } from './spec-ast';
export type { SpecDocument, SpecSection } from './spec-ast';
export { formatAdf } from './formatter';
export { applyPatches } from './patcher';
export { parseManifest, resolveModules, isKeywordMatch, buildTriggerReport, formatTriggerEntry, bundleModules } from './bundler';
export { matchTriggerPhrases, triggerWords } from './trigger-phrases';
export type { PhraseMatch } from './trigger-phrases';
export { validateConstraints, computeWeightSummary } from './validator';
export { evaluateLocBudgets, resolveBudgetStatus, matchPath } from './loc-budget';
export { evaluateEvidence } from './evidence';
export type { EvidenceReport, StaleBaselineWarning } from './evidence';
export { parseMarkdownSections } from './markdown-parser';
export type { MarkdownSection, MarkdownElement, RuleStrength, StrengthConfig } from './markdown-parser';
export { classifyElement, isDuplicateItem, isExactDuplicate, exactDuplicateKey, sectionItemKeys, proseItems, DuplicateIndex, buildMigrationPlan } from './content-classifier';
export type {
  ClassificationResult,
  RoutingTrace,
  MigrationItem,
  MigrationPlan,
  RouteDecision,
  AdfTargetSection,
  WeightTag,
  TriggerMap,
  ClassifierConfig,
} from './content-classifier';
export { stripCharterSentinels, isCharterSentinel } from './sentinels';
export { findCodeFences, codeFenceMask } from './code-fence';
export type { CodeFence } from './code-fence';
export {
  compileAdf,
  buildBanner,
  COMPILE_TARGETS,
  TARGET_FILENAMES,
  COMPILE_BANNER_MARKER,
  MODULE_INDEX_FENCE,
} from './compiler';
export type {
  CompileTarget,
  CompileOptions,
  CompileResult,
} from './compiler';
export * from './types';
export * from './errors';
