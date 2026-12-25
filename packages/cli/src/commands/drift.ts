/**
 * charter drift
 *
 * Scans files for governance drift - codebase patterns that violate
 * the blessed stack defined in .charter/patterns/.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CLIOptions } from '../index';
import { EXIT_CODE } from '../index';
import { getFlag } from '../flags';
import { loadConfig, loadPatterns, getPatternCustomizationStatus } from '../config';
import { isMinimalPatternFile } from './init';
import { scanForDrift } from '@stackbilt/drift';
import type { DriftReport, DriftViolation, Pattern } from '@stackbilt/types';

export async function driftCommand(options: CLIOptions, args: string[]): Promise<number> {
  const config = loadConfig(options.configPath);

  if (!config.drift.enabled) {
    if (options.format === 'json') {
      console.log(JSON.stringify({
        status: 'PASS',
        summary: 'Drift scanning is disabled in config.',
        minScore: config.drift.minScore,
        thresholdPercent: Math.round(config.drift.minScore * 100),
        configPath: options.configPath,
      }, null, 2));
    } else {
      console.log('  Drift scanning is disabled in config.');
    }
    return EXIT_CODE.SUCCESS;
  }

  const patterns = loadPatterns(options.configPath);
  const securityPatterns = loadSecurityDenyPatterns(options.configPath);
  // The minimal preset blesses nothing: drift has nothing to measure against, which is neither a pass nor a missing init.
  const minimalFile = patterns.length === 0 && isMinimalPatternFile(options.configPath);
  // That holds only when every pattern file was read: a file that failed to parse also leaves the list empty.
  const minimal = minimalFile && patternFilesAllRead(options.configPath, securityPatterns.length);
  // With nothing but security-deny patterns on the minimal preset, those are still scanned below.
  if (patterns.length === 0 && !(minimal && securityPatterns.length > 0)) {
    const unread = minimalFile && !minimal;
    if (options.format === 'json') {
      console.log(JSON.stringify({
        status: 'WARN',
        summary: unread ? 'No patterns defined: a pattern file could not be read.' : minimal ? 'No patterns defined (minimal preset): nothing was checked.' : 'No patterns defined.',
        minScore: config.drift.minScore,
        thresholdPercent: Math.round(config.drift.minScore * 100),
        configPath: options.configPath,
      }, null, 2));
    } else {
      console.log('  No patterns defined in .charter/patterns/');
      console.log(unread
        ? '  A pattern file in .charter/patterns/ could not be read: drift checked nothing. Fix the file and run drift again.'
        : minimal
        ? '  This repository is on the minimal preset, which blesses no stack: drift checked nothing. Add the patterns your team has chosen to .charter/patterns/ to give it something to check.'
        : '  Run: charter init to create example patterns.');
    }
    // --ci fails when the patterns are missing or unreadable, not when the minimal preset wrote none on purpose.
    return options.ciMode && !minimal ? EXIT_CODE.POLICY_VIOLATION : EXIT_CODE.SUCCESS;
  }

  const scanPath = getFlag(args, '--path') || '.';
  const files = collectFiles(scanPath, config.drift.include, config.drift.exclude);

  if (Object.keys(files).length === 0) {
    if (options.format === 'json') {
      console.log(JSON.stringify({
        status: 'WARN',
        summary: 'No files matched the scan criteria.',
        minScore: config.drift.minScore,
        thresholdPercent: Math.round(config.drift.minScore * 100),
        configPath: options.configPath,
      }, null, 2));
    } else {
      console.log('  No files matched the scan criteria.');
    }
    // On the minimal preset only security-deny patterns are left, and with no file to scan none of them matched.
    return options.ciMode && !minimal ? EXIT_CODE.POLICY_VIOLATION : EXIT_CODE.SUCCESS;
  }

  const securityReport = securityPatterns.length > 0 ? scanForDrift(files, securityPatterns) : null;
  const securityViolations = (securityReport?.violations || []).map((violation) => ({
    ...violation,
    severity: 'BLOCKER' as const,
  }));
  const report = mergeReports(scanForDrift(files, patterns), securityViolations, securityPatterns.length);
  const hasSecurityBlocker = securityViolations.length > 0;
  const status: 'PASS' | 'FAIL' = report.score >= config.drift.minScore && !hasSecurityBlocker ? 'PASS' : 'FAIL';
  const patternsCustomized = getPatternCustomizationStatus(options.configPath);
  const output = {
    status,
    securityBlockers: securityViolations.length,
    minScore: config.drift.minScore,
    thresholdPercent: Math.round(config.drift.minScore * 100),
    configPath: options.configPath,
    patternsCustomized,
    ...report,
  };

  if (options.format === 'json') {
    console.log(JSON.stringify(output, null, 2));
  } else {
    if (minimal) console.log('\n  Minimal preset: no stack patterns to check, only the security-deny patterns.');
    printReport(report, config.drift.minScore, patternsCustomized, securityViolations.length);
  }

  if (options.ciMode && (report.score < config.drift.minScore || hasSecurityBlocker)) {
    return EXIT_CODE.POLICY_VIOLATION;
  }

  return EXIT_CODE.SUCCESS;
}

function printReport(report: DriftReport, minScore: number, patternsCustomized: boolean | null, securityBlockers: number): void {
  const icon = report.score >= minScore && securityBlockers === 0 ? '[ok]' : '[fail]';
  const pct = Math.round(report.score * 100);

  console.log(`\n  ${icon} Drift Score: ${pct}% (threshold: ${Math.round(minScore * 100)}%)`);
  console.log(`     Scanned: ${report.scannedFiles} files against ${report.scannedPatterns} patterns`);
  if (patternsCustomized !== null) {
    console.log(`     Patterns customized: ${patternsCustomized ? 'yes' : 'no'}`);
  }
  if (securityBlockers > 0) {
    console.log(`     Security blockers: ${securityBlockers}`);
  }

  if (report.violations.length > 0) {
    console.log(`\n  Violations (${report.violations.length}):`);

    const grouped = new Map<string, typeof report.violations>();
    for (const v of report.violations) {
      const existing = grouped.get(v.patternName) || [];
      existing.push(v);
      grouped.set(v.patternName, existing);
    }

    for (const [pattern, violations] of grouped) {
      console.log(`\n    Pattern: ${pattern}`);
      for (const v of violations.slice(0, 5)) {
        console.log(`      ${v.file}:${v.line} - ${v.snippet}`);
      }
      if (violations.length > 5) {
        console.log(`      ... and ${violations.length - 5} more`);
      }
    }

    if (securityBlockers > 0) {
      console.log('\n  CI policy: FAIL. Security deny violations block regardless of the score threshold.');
    } else if (report.score < minScore) {
      console.log('\n  CI policy: FAIL. The drift score is below the configured threshold.');
    } else {
      console.log('\n  CI policy: PASS. Reported pattern violations are within the configured score threshold and do not fail --ci.');
      console.log('  To block any detected pattern violation, set drift.minScore to 1 in your config.');
    }
  } else {
    console.log('  No violations found.');
  }

  console.log('');
}

/**
 * True when every .json file in the patterns folder parsed and holds no stack
 * pattern, and security-deny.json gave as many patterns as it lists. Then an
 * empty list is what the files say, not what a failed read left behind.
 */
function patternFilesAllRead(configPath: string, securityLoaded: number): boolean {
  const dir = path.join(configPath, 'patterns');
  try {
    let stack = 0;
    let security = 0;
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8'));
      const list: unknown[] | undefined = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.patterns) ? parsed.patterns : undefined;
      if (file === 'security-deny.json') security += list?.length ?? 0;
      else stack += list?.length ?? 1;
    }
    return stack === 0 && security === securityLoaded;
  } catch {
    return false;
  }
}

function loadSecurityDenyPatterns(configPath: string): Pattern[] {
  const denyPath = path.join(configPath, 'patterns', 'security-deny.json');
  if (!fs.existsSync(denyPath)) {
    return [];
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(denyPath, 'utf-8'));
    const rawPatterns = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.patterns)
        ? parsed.patterns
        : [];

    return rawPatterns.map((item: Record<string, unknown>, index: number) => ({
      id: String(item.id || `security-deny-${index}`),
      name: String(item.name || `Security Deny ${index + 1}`),
      category: String(item.category || 'SECURITY'),
      blessedSolution: String(item.blessed_solution || item.blessedSolution || ''),
      rationale: typeof item.rationale === 'string' ? item.rationale : null,
      antiPatterns: typeof item.anti_patterns === 'string'
        ? item.anti_patterns
        : typeof item.antiPatterns === 'string'
          ? item.antiPatterns
          : null,
      documentationUrl: null,
      relatedLedgerId: null,
      status: 'ACTIVE' as const,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '1970-01-01T00:00:00.000Z',
      projectId: null,
    }));
  } catch {
    console.warn(`Warning: Failed to parse security deny pattern file: ${denyPath}`);
    return [];
  }
}

function mergeReports(base: DriftReport, securityViolations: DriftViolation[], extraPatternCount: number): DriftReport {
  return {
    ...base,
    violations: [...base.violations, ...securityViolations],
    scannedPatterns: base.scannedPatterns + extraPatternCount,
  };
}

function collectFiles(
  rootPath: string,
  include: string[],
  exclude: string[]
): Record<string, string> {
  const files: Record<string, string> = {};
  const extensions = extractExtensions(include);
  const excludeDirs = extractDirNames(exclude);

  function walk(dir: string, relativeTo: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(relativeTo, fullPath);

      if (entry.isDirectory()) {
        if (!excludeDirs.includes(entry.name)) {
          walk(fullPath, relativeTo);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (extensions.length === 0 || extensions.includes(ext)) {
          try {
            const content = fs.readFileSync(fullPath, 'utf-8');
            files[relPath] = content;
          } catch {
            // Skip unreadable files.
          }
        }
      }
    }
  }

  walk(path.resolve(rootPath), path.resolve(rootPath));
  return files;
}

function extractExtensions(patterns: string[]): string[] {
  const exts: string[] = [];
  for (const p of patterns) {
    const match = p.match(/\*\.(\w+)$/);
    if (match) exts.push(`.${match[1]}`);
  }
  return exts;
}

function extractDirNames(patterns: string[]): string[] {
  const dirs: string[] = [];
  for (const p of patterns) {
    const match = p.match(/^([^*]+)\//);
    if (match) dirs.push(match[1]);
  }
  return dirs;
}
