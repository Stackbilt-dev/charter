/**
 * Integration tests: the repair block `adf evidence` ends with on a failing
 * ceiling (#448), run against the built CLI in temp repos. The hook and CI
 * side (same block from each) is in precommit-hook.test.ts.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGateRepair, repairItems } from '../../commands/adf-gate-repair';
import type { GateRepairInput, GateRepairItem } from '../../commands/adf-gate-repair';
import { cliStart, gateRerun, isNotAFile, isRegularFile, measureArgs, quoteArg, realPath } from '../../commands/adf-gate-rerun';
import { unmeasuredAdvice } from '../../commands/adf-gate-unmeasured';
import { displayName, hasControlChar, POSIX_QUOTED, quoteArg as sharedQuoteArg, shownPath } from '../../commands/shell-quote';
import * as parts from '../../commands/adf-preflight-parts';

const CLI_BIN = path.resolve(__dirname, '../../../dist/bin.js');
const posix = (p: string): string => p.split(path.sep).join('/');
const tempDirs: string[] = [];
const TIMEOUT = { timeout: 60000 };

interface Result { status: number | null; stdout: string; stderr: string }
interface RepairJson {
  allPassing: boolean;
  nextActions?: string[];
  staleBaselines?: Array<{ recommendedCeiling: number }>;
  gateRepair?: { items: GateRepairItem[]; ceilingNote: string; rerun: { command: string; cwd: string; notes: string[] }; lines: string[] };
}

/** A git repo (unless `git: false`) with the given files; `metrics` and `ceilings` fill `.ai/`. */
function repo(files: Record<string, string>, opts: { metrics?: string[]; ceilings?: string[]; aiDir?: string; git?: boolean; label?: string } = {}): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `charter-${opts.label ?? 'gate-repair'}-`)));
  tempDirs.push(dir);
  const ai = opts.aiDir ?? '.ai';
  const metrics = opts.metrics ?? ['APP_LOC: src/app.ts'];
  const all: Record<string, string> = {
    [`${ai}/manifest.adf`]: `ADF: 0.1\n\n📦 DEFAULT_LOAD:\n  - core.adf\n${metrics.length > 0 ? `\n📊 METRICS:\n${metrics.map(m => `  ${m}\n`).join('')}` : ''}`,
    [`${ai}/core.adf`]: `ADF: 0.1\n\n📊 METRICS:\n${(opts.ceilings ?? ['app_loc: 4 / 5 [lines]']).map(c => `  ${c}\n`).join('')}`,
    ...files,
  };
  for (const [f, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  if (opts.git !== false) execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

function evidence(cwd: string, ...args: string[]): Result {
  const r = spawnSync('node', [CLI_BIN, 'adf', 'evidence', ...args], { cwd, encoding: 'utf-8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function json(cwd: string, ...args: string[]): RepairJson {
  return JSON.parse(evidence(cwd, ...args, '--format', 'json').stdout) as RepairJson;
}

/** From the Repair heading to the end of the output. */
const block = (out: string): string => out.slice(out.indexOf('  Repair\n  ------\n'));
const rerunOf = (out: string): string => /^ {2}Rerun: {7}(.+)$/m.exec(out)?.[1] ?? '';
const measureOf = (out: string): string => /^ {2}Measure: {5}(.+)$/m.exec(out)?.[1] ?? '';
const measureInOf = (out: string): string => /^ {2}Measure in: {2}(.+)$/m.exec(out)?.[1] ?? '';
const run = (command: string, cwd: string): Result => {
  const r = spawnSync(command, { cwd, encoding: 'utf-8', shell: true });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
/** The same in a POSIX shell, for commands quoted for one. */
const runSh = (command: string, cwd: string): Result => {
  const r = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf-8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const OLD_VALUE = 'still has the old value for';
const OTHER_METRICS = 'Other metrics can still make the command fail (exit 1 with --ci).';
const body = (lines: number): string => '// line\n'.repeat(lines);

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('adf evidence repair block (built CLI)', () => {
  it('baseline 4, ceiling 5, two lines added: names the file, 6/5, the repair and a rerun command that passes after it', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(3), 'src/app.test.ts': "import './app';\n" });
    const before = evidence(dir, '--auto-measure', '--ci');
    expect(before.status).toBe(0);
    expect(before.stdout).not.toContain('Rerun:');

    fs.appendFileSync(path.join(dir, 'src/app.ts'), body(2));
    const failed = evidence(dir, '--auto-measure', '--ci');
    expect(failed.status).toBe(1);
    const rerun = `node ${posix(fs.realpathSync.native(CLI_BIN))} adf evidence --auto-measure --ci`;
    expect(rerunOf(failed.stdout)).toContain('adf evidence --auto-measure --ci');
    expect(block(failed.stdout).trimEnd().split('\n').slice(0, -1)).toEqual([
      '  Repair',
      '  ------',
      '  Source:      src/app.ts',
      '  Measured:    app_loc 6/5 [lines]',
      '  Declared in: .ai/core.adf',
      '  Repair:      remove 1 line or extract it to another module (this file must end up 1 line shorter, counting any import you add)',
      '  Run first:   no command; the first test is "src/app.test.ts" (has the same name as app.ts; no runner is named in the repository)',
      '',
      "  Ceiling:     Changing a ceiling is the owner's decision, not a repair. Do not raise it to pass this gate.",
    ]);
    expect(rerunOf(failed.stdout).replace(/"/g, '')).toBe(rerun);
    // The printed command still fails before the repair and passes after it.
    expect(run(rerunOf(failed.stdout), dir).status).toBe(1);
    fs.writeFileSync(path.join(dir, 'src/app.ts'), body(4));
    const fixed = run(rerunOf(failed.stdout), dir);
    expect(fixed.status).toBe(0);
    expect(fixed.stdout).toContain('app_loc: 5 / 5 [lines] -- WARN');
    expect(fixed.stdout).not.toContain('Rerun:');
  });

  it('JSON keeps its existing values and adds gateRepair with the same lines as text; passing runs have none', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(5) });
    const text = evidence(dir, '--auto-measure', '--ci');
    const out = json(dir, '--auto-measure', '--ci');
    expect(out.nextActions).toEqual([
      'Fix failing constraints before merging',
      'charter adf metrics recalibrate --headroom 15 --reason "<rationale>" --dry-run',
    ]);
    expect(out.staleBaselines?.[0].recommendedCeiling).toBe(7);
    expect(out.gateRepair?.ceilingNote).toContain("For app_loc, recommendedCeiling and the 'metrics recalibrate' entry in nextActions are not repairs either.");
    expect(out.gateRepair?.lines.join('\n')).toBe(block(text.stdout).trimEnd() + '\n');
    expect(out.gateRepair?.items).toMatchObject([{
      source: 'measured', file: 'src/app.ts', linesToRemove: 1, firstTest: null,
      metrics: [{ metric: 'app_loc', value: 6, ceiling: 5, unit: 'lines', module: '.ai/core.adf' }],
    }]);
    // Text output does not offer a higher ceiling for the failing metric.
    expect(text.stdout).toContain('[warn] app_loc: baseline 4, current 6, delta 2, over its ceiling (see Repair below)');
    expect(text.stdout).not.toContain('recommended ceiling');

    for (const lines of [3, 4]) {
      fs.writeFileSync(path.join(dir, 'src/app.ts'), body(lines));
      expect(json(dir, '--auto-measure', '--ci')).not.toHaveProperty('gateRepair');
      expect(evidence(dir, '--auto-measure').stdout).not.toContain('  ------');
    }
  });

  it('a stale metric that still passes keeps its recommended ceiling while another fails', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(5), 'src/b.ts': body(19) }, {
      metrics: ['APP_LOC: src/app.ts', 'B_LOC: src/b.ts'],
      ceilings: ['app_loc: 4 / 5 [lines]', 'b_loc: 10 / 100 [lines]'],
    });
    const { stdout } = evidence(dir, '--auto-measure', '--ci');
    expect(stdout).toContain('[warn] b_loc: baseline 10, current 20, delta 10, recommended ceiling 23 (rationale required)');
    expect(stdout).toContain('[warn] app_loc: baseline 4, current 6, delta 2, over its ceiling (see Repair below)');
  });

  it('several failures: one entry per file, with enough lines for all of its ceilings', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(9), 'src/b.ts': body(6) }, {
      metrics: ['APP_LOC: src/app.ts', 'APP_SIZE: ./src/app.ts', 'B_LOC: src/b.ts'],
      ceilings: ['app_loc: 4 / 8 [lines]', 'app_size: 4 / 5 [KB]', 'b_loc: 4 / 5.5 [loc]', 'bundle_kb: 12 / 10 [KB]'],
    });
    const out = evidence(dir, '--auto-measure', '--ci');
    expect(out.status).toBe(1);
    const items = json(dir, '--auto-measure').gateRepair?.items ?? [];
    expect(items.map(i => [i.source, i.file, i.linesToRemove])).toEqual([
      ['measured', 'src/app.ts', 5], // 10 lines: 2 over one ceiling, 5 over the other
      ['measured', 'src/b.ts', 2], // 7 against 5.5
      ['declared', null, null],
    ]);
    expect(out.stdout).toContain('  Measured:    app_loc 10/8 [lines], app_size 10/5 [lines] (declared as [KB], but the gate counts lines)\n');
    expect(out.stdout).toContain('  Repair:      remove 5 lines or extract them to another module (this file must end up 5 lines shorter');
    expect(out.stdout).toContain('  Value:       bundle_kb 12/10 [KB]\n');
    expect(out.stdout).toContain('then record its new real value in .ai/core.adf. Editing only the number repairs nothing');
    expect(out.stdout.match(/Rerun:/g)).toHaveLength(1);

    fs.writeFileSync(path.join(dir, 'src/app.ts'), body(4));
    fs.writeFileSync(path.join(dir, 'src/b.ts'), body(4));
    expect(json(dir, '--auto-measure').gateRepair?.items.map(i => i.metrics[0].metric)).toEqual(['bundle_kb']);
  });

  it('a static failure is not called measured, with or without a METRICS file', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1) }, { ceilings: ['app_loc: 9 / 5 [lines]'] });
    const mapped = evidence(dir, '--ci');
    expect(mapped.status).toBe(1);
    expect(mapped.stdout).toContain('  Source:      no file was measured; app_loc is the number written in .ai/core.adf\n');
    expect(mapped.stdout).toContain('Run with --auto-measure to measure src/app.ts before changing anything');
    expect(mapped.stdout).toContain('  Run first:   unknown (no file was measured)');
    expect(mapped.stdout).not.toMatch(/remove \d+ line|Source: {6}src/);
    expect(rerunOf(mapped.stdout)).toMatch(/ adf evidence --ci$/);
    // Measured, the same repo passes: the block was right not to ask for an edit.
    expect(evidence(dir, '--auto-measure', '--ci').status).toBe(0);
    // Rerun keeps the original mode and still fails, so the block says so and prints the command that measures.
    expect(run(rerunOf(mapped.stdout), dir).status).toBe(1);
    expect(mapped.stdout).toContain('Rerun repeats this run, which did not measure app_loc.');
    expect(measureOf(mapped.stdout)).toMatch(/ adf evidence --auto-measure --ci$/);
    expect(measureInOf(mapped.stdout)).toBe('');
    expect(run(measureOf(mapped.stdout), dir).status).toBe(0);
    // A static number with no METRICS file has nothing to measure.
    const unmapped = evidence(repo({}, { metrics: [], ceilings: ['bundle_kb: 12 / 10 [KB]'] }), '--ci').stdout;
    expect(unmapped).toContain('  Value:       bundle_kb 12/10 [KB]\n');
    expect(unmapped).not.toContain('Measure');
  });

  it('a missing METRICS file is named as missing, never as the source of the number', TIMEOUT, () => {
    const dir = repo({}, { ceilings: ['app_loc: 9 / 5 [lines]'] });
    const out = evidence(dir, '--auto-measure', '--ci');
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('  Source:      no file was measured; app_loc is the number written in .ai/core.adf\n  Value:       app_loc 9/5 [lines]\n');
    expect(out.stdout).toContain('the METRICS file src/app.ts was not found');
    expect(out.stdout).toContain(`was not found at ${posix(path.join(dir, 'src/app.ts'))}`);
    expect(out.stdout).toContain('Restore the file so it can be measured. If it moved, ask the owner to update its METRICS path');
    expect(json(dir, '--auto-measure').gateRepair?.items).toMatchObject([
      { source: 'declared', file: null, unmeasuredFile: 'src/app.ts', linesToRemove: null },
    ]);
    // With --auto-measure, Rerun measures the restored file. Without it, only Measure does.
    expect(measureOf(out.stdout)).toBe('');
    const unmeasured = evidence(dir, '--ci').stdout;
    expect(unmeasured).toContain(`was not found at ${posix(path.join(dir, 'src/app.ts'))}`);
    expect(unmeasured).toContain('Restore the file so it can be measured');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/app.ts'), body(1));
    expect(run(rerunOf(out.stdout), dir).status).toBe(0);
    expect(run(rerunOf(unmeasured), dir).status).toBe(1);
    expect(run(measureOf(unmeasured), dir).status).toBe(0);
  });

  for (const git of [true, false]) {
    it(`a METRICS file looked for from the wrong directory is not called missing (${git ? 'git repo' : 'no git'})`, TIMEOUT, () => {
      const dir = repo({ 'src/app.ts': body(1), 'sub/keep.txt': '', 'ctx.json': '{"other": 1}' }, { ceilings: ['app_loc: 9 / 5 [lines]'], git });
      const sub = path.join(dir, 'sub');
      expect(evidence(dir, '--auto-measure', '--ci').status).toBe(0);
      for (const mode of [['--auto-measure', '--ci'], ['--ci']]) {
        const out = evidence(sub, ...mode, '--ai-dir', '../.ai', '--context-file', '../ctx.json');
        expect(out.status).toBe(1);
        expect(out.stdout).toContain(`src/app.ts was not found at ${posix(path.join(sub, 'src/app.ts'))}`);
        expect(out.stdout).toContain(`It does exist at ${posix(path.join(dir, 'src/app.ts'))}`);
        expect(out.stdout).toContain('probably looked from the wrong directory');
        expect(out.stdout).not.toMatch(/Restore the file|ask the owner to update its METRICS path/);
        // Rerun repeats the failing directory. Measure runs from the right one, with its own paths adjusted.
        expect(run(rerunOf(out.stdout), sub).status).toBe(1);
        expect(out.stdout).toContain('Rerun repeats this run, which did not measure app_loc.');
        expect(measureInOf(out.stdout)).toBe(posix(dir));
        expect(measureOf(out.stdout)).toMatch(/ --auto-measure --ci --ai-dir \.ai --context-file ctx\.json$/);
        const measured = run(measureOf(out.stdout), measureInOf(out.stdout));
        expect(measured.stdout).toContain('app_loc: 2 / 5 [lines] -- PASS');
        expect(measured.status).toBe(0);
      }
    });
  }

  it('finds a METRICS file under the repo root, but does not claim it must be the same file', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1) }, { aiDir: 'sub/.ai', ceilings: ['app_loc: 9 / 5 [lines]'] });
    const out = evidence(path.join(dir, 'sub'), '--auto-measure', '--ci').stdout;
    expect(out).toContain('If it is a different file, restore the missing one instead');
    expect(measureInOf(out)).toBe(posix(dir));
    expect(measureOf(out)).toMatch(/ --auto-measure --ci --ai-dir sub\/\.ai$/);
    expect(run(measureOf(out), dir).status).toBe(0);
  });

  it('does not guess a directory when the METRICS path exists under two', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1), 'sub/src/app.ts': body(2), 'other/keep.txt': '' }, {
      aiDir: 'sub/.ai', ceilings: ['app_loc: 9 / 5 [lines]'],
    });
    const out = evidence(path.join(dir, 'other'), '--auto-measure', '--ci', '--ai-dir', '../sub/.ai').stdout;
    expect(out).toContain(`It does exist at ${posix(path.join(dir, 'sub/src/app.ts'))} and ${posix(path.join(dir, 'src/app.ts'))}`);
    expect(out).toContain('Ask the owner which directory the gate runs from');
    expect(out).not.toMatch(/Restore the file|update its METRICS path/);
    expect(measureOf(out)).toBe('');
  });

  it('an unreadable METRICS file still exits 2, and the error now names it', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts/keep.txt': 'a directory where a file should be' });
    const out = evidence(dir, '--auto-measure', '--ci');
    expect(out.status).toBe(2);
    expect(out.stderr).toMatch(/Cannot measure app_loc: its METRICS source src\/app\.ts could not be read \(EISDIR/);
  });

  it('a value from --context wins over the file, so the block does not blame the file', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1) });
    const out = evidence(dir, '--auto-measure', '--ci', '--context', '{"app_loc": 7}');
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('  Source:      no file was measured; app_loc was supplied by --context or --context-file\n  Value:       app_loc 7/5 [lines]\n');
    expect(out.stdout).toContain('then supply its new real value');
    expect(out.stdout).not.toMatch(/remove \d+ line/);
    expect(rerunOf(out.stdout)).toMatch(/ --context '\{"app_loc":7\}'$/);
    expect(out.stdout).toContain('The command is quoted for a POSIX shell');
  });

  for (const measured of [false, true]) {
    it(`a failing value from inline --context must be replaced in Rerun${measured ? ', also when a file was measured' : ''}`, TIMEOUT, () => {
      const dir = repo({ 'src/app.ts': body(5) }, measured
        ? { ceilings: ['app_loc: 4 / 5 [lines]', 'bundle_kb: 3 / 5 [KB]'] }
        : { metrics: [], ceilings: ['bundle_kb: 3 / 5 [KB]'] });
      const args = [...(measured ? ['--auto-measure'] : []), '--ci', '--context', '{"bundle_kb":7}'];
      const out = evidence(dir, ...args);
      expect(out.status).toBe(1);
      const note = 'The --context in Rerun still has the old value for bundle_kb, so the command fails again as printed. ' +
        'After the repair, replace the old value with the real new value of bundle_kb before running it. Never make up a value to pass.';
      expect(out.stdout).toContain(`  Note:        ${note}\n`);
      const repair = json(dir, ...args).gateRepair;
      expect(repair?.rerun.notes).toContain(note);
      expect(repair?.lines).toContain(`  Note:        ${note}`);
      expect(repair?.lines.join('\n')).toBe(block(out.stdout).trimEnd() + '\n');

      fs.writeFileSync(path.join(dir, 'src/app.ts'), body(1));
      const rerun = rerunOf(out.stdout);
      const old = runSh(rerun, dir);
      expect(old.stdout).toContain('bundle_kb: 7 / 5 [KB] -- FAIL');
      expect(old.status).toBe(1);
      const replaced = rerun.replace('"bundle_kb":7', '"bundle_kb":4');
      expect(replaced).not.toBe(rerun);
      const fixed = runSh(replaced, dir);
      expect(fixed.stdout).toContain('bundle_kb: 4 / 5 [KB] -- PASS');
      expect(fixed.status).toBe(0);
    });
  }

  it('the inline --context note also covers Measure', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1) }, { ceilings: ['app_loc: 9 / 5 [lines]', 'bundle_kb: 3 / 5 [KB]'] });
    const out = evidence(dir, '--ci', '--context', '{"bundle_kb":7}').stdout;
    expect(out.match(new RegExp(OLD_VALUE, 'g'))).toHaveLength(2);
    // Each note sits with its own command: Measure's before Run first, Rerun's after Ceiling.
    const lines = out.split('\n');
    const at = (re: RegExp) => lines.findIndex(l => re.test(l));
    expect(at(/^  Measure: /)).toBeLessThan(at(/The --context in Measure still has the old value for bundle_kb/));
    expect(at(/The --context in Measure still has/)).toBeLessThan(at(/^  Run first: /));
    expect(at(/^  Ceiling: /)).toBeLessThan(at(/The --context in Rerun still has the old value for bundle_kb/));
    expect(at(/The --context in Rerun still has/)).toBeLessThan(at(/^  Rerun: /));
    const items = json(dir, '--ci', '--context', '{"bundle_kb":7}').gateRepair?.items ?? [];
    expect(items.find(i => i.metrics[0].metric === 'app_loc')?.measure?.notes.join('\n')).toContain(OLD_VALUE);
    const rerunNotes = json(dir, '--ci', '--context', '{"bundle_kb":7}').gateRepair?.rerun.notes ?? [];
    expect(rerunNotes).toContain('Rerun repeats this run, which did not measure app_loc. It can fail again even when the file is within its ceiling. To check app_loc, use Measure.');
    expect(rerunNotes.at(-1)).toMatch(/^Rerun repeats this run/);
    expect(runSh(measureOf(out), dir).status).toBe(1);
    expect(runSh(measureOf(out).replace('"bundle_kb":7', '"bundle_kb":4'), dir).status).toBe(0);
  });

  it('gives no inline --context note when the failing number did not come from it', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(5) }, { ceilings: ['app_loc: 4 / 5 [lines]', 'bundle_kb: 3 / 5 [KB]'] });
    const out = evidence(dir, '--auto-measure', '--ci', '--context', '{"bundle_kb":4}');
    expect(out.status).toBe(1);
    expect(out.stdout).not.toContain(OLD_VALUE);
    fs.writeFileSync(path.join(dir, 'src/app.ts'), body(1));
    expect(runSh(rerunOf(out.stdout), dir).status).toBe(0);
  });

  it('--context-file: Rerun reads the updated file, and the file wins over --context', TIMEOUT, () => {
    const dir = repo({ 'ctx.json': '{"bundle_kb":7}' }, { metrics: [], ceilings: ['bundle_kb: 3 / 5 [KB]'] });
    const where = 'then supply its new real value in the --context-file input';
    const ignored = ' (--context is ignored when --context-file is given)';
    const file = evidence(dir, '--ci', '--context-file', 'ctx.json');
    const both = evidence(dir, '--ci', '--context', '{"bundle_kb":4}', '--context-file', 'ctx.json');
    expect([file.status, both.status]).toEqual([1, 1]);
    expect(file.stdout).toContain(`${where}\n`);
    expect(both.stdout).toContain(`${where}${ignored}\n`);
    for (const out of [file.stdout, both.stdout]) {
      expect(out).not.toContain(OLD_VALUE);
      expect(rerunOf(out)).toMatch(/ adf evidence --ci --context-file ctx\.json$/);
      expect(run(rerunOf(out), dir).status).toBe(1);
    }
    fs.writeFileSync(path.join(dir, 'ctx.json'), '{"bundle_kb":4}');
    expect(run(rerunOf(file.stdout), dir).status).toBe(0);
    expect(run(rerunOf(both.stdout), dir).status).toBe(0);
    expect(evidence(dir, '--ci', '--context', '{"bundle_kb":7}', '--context-file', 'ctx.json').status).toBe(0);
  });

  it('a METRICS path that is a directory is not called missing, and gets no Measure command', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts/keep.txt': '' }, { ceilings: ['app_loc: 9 / 5 [lines]'] });
    const out = evidence(dir, '--ci');
    expect(out.status).toBe(1);
    expect(out.stdout).toContain(`the METRICS path src/app.ts exists at ${posix(path.join(dir, 'src/app.ts'))} but is not a regular file, so it cannot be measured. Ask the owner which file METRICS should name\n`);
    expect(out.stdout).not.toMatch(/not found|Restore|restore|Measure/);
    expect(json(dir, '--ci').gateRepair?.items).toMatchObject([{ unmeasuredFile: 'src/app.ts', measure: null }]);
  });

  it('a METRICS path that is a directory only where else the gate could look gets no restore advice or Measure command', TIMEOUT, () => {
    // Under the directory that holds .ai, then under its repo root.
    for (const [aiDir, from] of [['.ai', 'other'], ['sub/.ai', 'sub']]) {
      const dir = repo({ 'src/app.ts/keep.txt': '', [`${from}/keep.txt`]: '' }, { aiDir, ceilings: ['app_loc: 9 / 5 [lines]'] });
      const cwd = path.join(dir, from);
      const ai = posix(path.relative(cwd, path.join(dir, aiDir)));
      for (const mode of [['--auto-measure', '--ci'], ['--ci']]) {
        const out = evidence(cwd, ...mode, '--ai-dir', ai);
        expect(out.status).toBe(1);
        expect(out.stdout).toContain(`src/app.ts was not found at ${posix(path.join(cwd, 'src/app.ts'))}`);
        expect(out.stdout).toContain(`It does exist at ${posix(path.join(dir, 'src/app.ts'))}, but not as a regular file`);
        expect(out.stdout).toContain('Ask the owner which file METRICS should name and which directory the gate runs from\n');
        expect(out.stdout).not.toMatch(/Restore|restore|wrong directory|Measure/);
      }
    }
  });

  it('a directory at the METRICS path does not hide the file elsewhere, which Measure can measure', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1), 'sub/src/app.ts/keep.txt': '' }, { ceilings: ['app_loc: 9 / 5 [lines]'] });
    const sub = path.join(dir, 'sub');
    const out = evidence(sub, '--ci', '--ai-dir', '../.ai').stdout;
    expect(out).toContain(`exists at ${posix(path.join(sub, 'src/app.ts'))} but is not a regular file. A file with that path does exist at ${posix(path.join(dir, 'src/app.ts'))}`);
    expect(out).not.toMatch(/not found|Restore|restore/);
    expect(run(measureOf(out), measureInOf(out)).status).toBe(0);
  });

  it("warns that another metric's directory can stop Measure with exit 2", TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1), 'src/b.ts/keep.txt': '' }, {
      metrics: ['APP_LOC: src/app.ts', 'B_LOC: src/b.ts'],
      ceilings: ['app_loc: 9 / 5 [lines]', 'b_loc: 1 / 5 [lines]'],
    });
    const out = evidence(dir, '--ci').stdout;
    expect(out).toContain('Measure reads every METRICS path, and src/b.ts is not a regular file where it runs. Until the owner corrects that, Measure can exit 2 without checking any metric.');
    expect(run(measureOf(out), dir).status).toBe(2);
    fs.rmSync(path.join(dir, 'src/b.ts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/b.ts'), body(1));
    const fixed = evidence(dir, '--ci').stdout;
    expect(fixed).not.toContain('Measure reads every METRICS path');
    expect(run(measureOf(fixed), dir).status).toBe(0);
  });

  it('says Measure can still fail on another metric, which it cannot find from its directory', TIMEOUT, () => {
    const dir = repo({ 'src/a.ts': body(1), 'sub/src/b.ts': body(1) }, {
      aiDir: 'sub/.ai', metrics: ['A: src/a.ts', 'B: src/b.ts'], ceilings: ['a: 9 / 5 [lines]', 'b: 9 / 5 [lines]'],
    });
    const args = ['--auto-measure', '--ci', '--ai-dir', 'sub/.ai'];
    const out = evidence(dir, ...args);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('[ok] a: 2 / 5 [lines] -- PASS');
    expect(out.stdout).toContain(`  Note:        Measure is for the metric in its own entry, so read that metric's line under Constraints. ${OTHER_METRICS}\n`);
    const measured = run(measureOf(out.stdout), measureInOf(out.stdout));
    expect(measured.stdout).toContain('[ok] b: 2 / 5 [lines] -- PASS');
    expect(measured.stdout).toContain('[FAIL] a: 9 / 5 [lines] -- FAIL');
    expect(measured.status).toBe(1);
    expect(json(dir, ...args).gateRepair?.items[0].measure?.notes.join('\n')).toContain(OTHER_METRICS);
  });

  it('gives that note only when another metric can make Measure fail', TIMEOUT, () => {
    const noteFor = (other: string, files: Record<string, string>, ...args: string[]): boolean => {
      const dir = repo({ 'src/app.ts': body(1), ...files }, {
        metrics: ['APP_LOC: src/app.ts', 'B_LOC: src/b.ts'], ceilings: ['app_loc: 9 / 5 [lines]', other],
      });
      const out = evidence(dir, '--ci', ...args).stdout;
      // Measure passes unless the note says it might not.
      expect(runSh(measureOf(out), dir).status).toBe(out.includes(OTHER_METRICS) ? 1 : 0);
      return out.includes(OTHER_METRICS);
    };
    expect(noteFor('bundle_kb: 3 / 5 [KB]', {})).toBe(false); // passes on a number that will not change
    expect(noteFor('b_loc: 3 / 5 [lines]', {})).toBe(false); // the same: it has no file to measure
    expect(noteFor('b_loc: 3 / 5 [lines]', { 'src/b.ts': body(9) }, '--context', '{"b_loc":4}')).toBe(false); // supplied
    expect(noteFor('bundle_kb: 7 / 5 [KB]', {})).toBe(true); // fails now and will again
    expect(noteFor('b_loc: 3 / 5 [lines]', { 'src/b.ts': body(9) })).toBe(true); // passes until it is measured
  });

  it('adjusts a relative --config path in Measure', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1), 'sub/keep.txt': '', 'cfg/keep.txt': '' }, { ceilings: ['app_loc: 9 / 5 [lines]'] });
    const out = evidence(path.join(dir, 'sub'), '--auto-measure', '--ci', '--ai-dir', '../.ai', '--config', '../cfg').stdout;
    expect(rerunOf(out)).toMatch(/ --auto-measure --ci --ai-dir \.\.\/\.ai --config \.\.\/cfg$/);
    expect(measureInOf(out)).toBe(posix(dir));
    expect(measureOf(out)).toMatch(/ --auto-measure --ci --ai-dir \.ai --config cfg$/);
    const measured = run(measureOf(out), measureInOf(out));
    expect(measured.stdout).toContain('app_loc: 2 / 5 [lines] -- PASS');
    expect(measured.status).toBe(0);
  });

  it('--ai-dir sub/.ai: shows the file the gate measured (from the cwd), not the one beside the .ai dir', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(7), 'sub/src/app.ts': body(20) }, { aiDir: 'sub/.ai' });
    const args = ['--auto-measure', '--ci', '--ai-dir', process.platform === 'win32' ? 'sub\\.ai' : 'sub/.ai'];
    const out = evidence(dir, ...args);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('  Source:      src/app.ts\n  Measured:    app_loc 8/5 [lines]\n  Declared in: sub/.ai/core.adf\n');
    expect(rerunOf(out.stdout)).toMatch(/ --auto-measure --ci --ai-dir sub\/\.ai$/);
    fs.writeFileSync(path.join(dir, 'src/app.ts'), body(4));
    expect(run(rerunOf(out.stdout), dir).status).toBe(0);
  });

  it('run from a subdirectory: says which file, and where to run the command', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(20), 'sub/src/app.ts': body(5) }, { aiDir: 'sub/.ai' });
    const out = evidence(path.join(dir, 'sub'), '--auto-measure', '--ci');
    expect(out.stdout).toContain('  Source:      src/app.ts (from the repo root: sub/src/app.ts)\n  Measured:    app_loc 6/5 [lines]\n');
    expect(out.stdout).toContain('  Run from:    sub\n');
    fs.writeFileSync(path.join(dir, 'sub/src/app.ts'), body(4));
    expect(run(rerunOf(out.stdout), path.join(dir, 'sub')).status).toBe(0);
  });

  it('without --ci it prints the block, exits 0 as before, and says the rerun does too', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(5) }, { git: false });
    const out = evidence(dir, '--auto-measure');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('Without --ci the command exits 0 even when a ceiling fails');
    expect(rerunOf(out.stdout)).toMatch(/ adf evidence --auto-measure$/);
  });

  it('gives a test command only where the repo shows it runs vitest with pnpm', TIMEOUT, () => {
    const files = { 'src/app.ts': 'export const a = 1;\n' + body(5), 'src/app.test.ts': "import { a } from './app';\na;\n" };
    const other = json(repo(files), '--auto-measure').gateRepair?.items[0];
    // No runner is named: the note says so, as on the preflight's test (one reason everywhere).
    expect(other?.firstTest).toEqual({ file: 'src/app.test.ts', command: null, reason: 'has the same name as app.ts; references a (2)', commandNote: 'Not shown as a command: nothing in the repository names the test runner for this file.' });
    const pnpm = json(repo({ ...files, 'pnpm-lock.yaml': '', 'package.json': '{"devDependencies":{"vitest":"^4"}}' }), '--auto-measure').gateRepair?.items[0];
    expect(pnpm?.firstTest?.command).toBe('pnpm exec vitest run src/app.test.ts');
    // A test whose runner is installed in a package below the root: no command from the root, and where to run it.
    const nested = repo({
      'pnpm-lock.yaml': '', 'package.json': '{"devDependencies":{"vitest":"^4"}}', 'pkg/package.json': '{"devDependencies":{"jest":"^29"}}',
      'pkg/src/app.ts': files['src/app.ts'], 'pkg/src/app.test.ts': files['src/app.test.ts'],
    }, { metrics: ['APP_LOC: pkg/src/app.ts'] });
    expect(json(nested, '--auto-measure').gateRepair?.items[0]?.firstTest).toEqual({ file: 'pkg/src/app.test.ts', command: null, reason: 'has the same name as app.ts; references a (2)', commandDir: 'pkg' });
    expect(evidence(nested, '--auto-measure').stdout).toMatch(/Run first: {3}pkg\/src\/app\.test\.ts \(has the same name as app\.ts; references a \(2\); run it from pkg, whose package\.json has its test runner\)/);
    const none = json(repo({ 'src/app.ts': body(5) }), '--auto-measure').gateRepair?.items[0];
    expect(none?.firstTest).toBeNull();
    expect(none?.firstTestUnknown).toContain('evidence ran out');
  });

  it('gives no Run first command for a test name with shell syntax, and shows the name as a JSON string', TIMEOUT, () => {
    const evil = 'src/a b;echo PWNED $(whoami).test.ts';
    const files = { 'src/app.ts': 'export const a = 1;\n' + body(5), [evil]: "import { a } from './app';\na;\n" };
    const dir = repo({ ...files, 'pnpm-lock.yaml': '', 'package.json': '{"devDependencies":{"vitest":"^4"}}' });
    const why = 'its file name has characters some shells or the test runner read specially';
    // `;`, `$`, `(` and `)` escaped: pasted anywhere, the shown name runs nothing.
    const shown = '"src/a b\\u003becho PWNED \\u0024\\u0028whoami\\u0029.test.ts"';
    expect(JSON.parse(shown)).toBe(evil);
    const line = `\n  Run first:   no command; the first test is ${shown} (references a (2); ${why})\n`;
    expect(evidence(dir, '--auto-measure', '--ci').stdout).toContain(line);
    expect(json(dir, '--auto-measure', '--ci').gateRepair?.items[0].firstTest).toEqual({
      file: evil, command: null, reason: 'references a (2)', commandNote: 'Not shown as a command: the file name has characters some shells or the test runner read specially.',
    });
    // Nor where the repo gives no command anyway: the name is not offered for pasting into one.
    expect(evidence(repo(files), '--auto-measure', '--ci').stdout).toContain(line);
  });

  it('says that the runner is unknown, not that the file name is odd, for a test known only by its folder', TIMEOUT, () => {
    const why = 'no package.json between this test and the repo root depends on vitest, jest, ava or mocha, so the runner is unknown';
    const dir = repo({
      'src/app.ts': 'export const a = 1;\n' + body(5), 'test/units.ts': "import test from 'node:test';\nimport { a } from '../src/app.js';\ntest('a', () => { a; });\n",
      'pnpm-lock.yaml': '', 'package.json': '{}',
    });
    const out = evidence(dir, '--auto-measure', '--ci').stdout;
    expect(out).toContain(`\n  Run first:   no command; the first test is "test/units.ts" (references a (3); ${why})\n`);
    expect(out).not.toContain('read specially');
    expect(json(dir, '--auto-measure', '--ci').gateRepair?.items[0].firstTest?.commandNote).toBe(`Not shown as a command: ${why}.`);
  });

  it('keeps a test name with a space one argument, in quotes bash, PowerShell and cmd read alike', TIMEOUT, () => {
    const name = 'src/my app.test.ts';
    const dir = repo({
      'src/app.ts': 'export const a = 1;\n' + body(5), [name]: "import { a } from './app';\na;\n",
      'pnpm-lock.yaml': '', 'package.json': '{"devDependencies":{"vitest":"^4"}}',
    });
    const command = `pnpm exec vitest run "${name}"`;
    const out = evidence(dir, '--auto-measure', '--ci').stdout;
    expect(out).toContain(`\n  Run first:   ${command} (references a (2))\n`);
    expect(out).not.toContain('POSIX');
    expect(json(dir, '--auto-measure', '--ci').gateRepair?.items[0].firstTest).toEqual({ file: name, command, reason: 'references a (2)' });
    expect(runSh(`pnpm() { printf '<%s>\\n' "$@"; }; ${command}`, dir).stdout).toBe(`<exec>\n<vitest>\n<run>\n<${name}>\n`);
  });

  it('repeats an inline --context number JSON cannot hold as given, so Rerun still fails', TIMEOUT, () => {
    const dir = repo({ 'src/app.ts': body(1) });
    const out = evidence(dir, '--ci', '--context', '{"app_loc": 1e400}');
    expect(out.status).toBe(1);
    // Re-serialized, 1e400 (Infinity) would become null, and null passes every ceiling.
    expect(rerunOf(out.stdout)).toMatch(/ --context '\{"app_loc": 1e400\}'$/);
    expect(runSh(rerunOf(out.stdout), dir).status).toBe(1);
  });
});

describe('repair items and fallbacks', () => {
  const input = (over: Partial<GateRepairInput> = {}): GateRepairInput => ({
    constraints: [{
      section: 'METRICS', metric: 'app_loc', value: 6, ceiling: 5, unit: 'lines', status: 'fail',
      message: '', source: 'context', module: 'core.adf',
    }],
    autoMeasured: [{ metric: 'app_loc', path: 'src/app.ts', lines: 6 }],
    supplied: [],
    staleMetrics: [],
    metrics: [{ key: 'APP_LOC', path: 'src/app.ts' }],
    aiDir: '.ai',
    args: ['--auto-measure', '--ci'],
    ...over,
  });

  it('a metric listed twice in METRICS names the file whose number the gate kept', () => {
    const items = repairItems(input({
      autoMeasured: [
        { metric: 'app_loc', path: 'src/first.ts', lines: 50 },
        { metric: 'app_loc', path: 'src/kept.ts', lines: 6 },
        { metric: 'app_loc', path: 'src/gone.ts', lines: null },
      ],
    }));
    expect(items).toMatchObject([{ file: 'src/kept.ts', linesToRemove: 1 }]);
  });

  it('does not claim removing lines can meet a ceiling below an empty file', () => {
    const [item] = repairItems(input({ constraints: [{ ...input().constraints[0], ceiling: 0 }] }));
    expect(item.linesToRemove).toBeNull();
    expect(item.repair).toContain('removing lines cannot meet this ceiling');
  });

  it('shows a metric unit with shell syntax as plain ASCII, not raw', () => {
    const unit = `x$(echo PWNED)${String.fromCharCode(0x202e)}`;
    const shown = '"x\\u0024\\u0028echo PWNED\\u0029\\u202e"';
    const measured = buildGateRepair(input({
      cwd: repo({ 'src/app.ts': body(5) }),
      constraints: [{ ...input().constraints[0], unit }],
    })).lines.join('\n');
    expect(measured).toContain(`(declared as [${shown}], but the gate counts lines)`);
    const declared = buildGateRepair(input({
      cwd: repo({}), autoMeasured: [], metrics: [],
      constraints: [{ ...input().constraints[0], unit }],
    })).lines.join('\n');
    expect(declared).toContain(`app_loc 6/5 [${shown}]`);
    expect(declared).toContain(`5 [${shown}] or less`);
    expect(`${measured}\n${declared}`).not.toContain('$(');
  });

  it('a failed test search leaves the rest of the block in place', () => {
    vi.spyOn(parts, 'rankFileTests').mockImplementation(() => { throw new Error('scan broke'); });
    const out = buildGateRepair(input({ cwd: repo({ 'src/app.ts': body(5) }) })).lines.join('\n');
    expect(out).toContain('app_loc 6/5 [lines]');
    expect(out).toContain('Run first:   unknown (the test search failed: scan broke)');
    expect(out).toContain('adf evidence --auto-measure --ci');
  });

  it('never throws: a block that cannot be built says so', () => {
    const broken = input();
    Object.defineProperty(broken, 'constraints', { get: () => { throw new Error('boom'); } });
    expect(buildGateRepair(broken)).toEqual({
      error: 'boom',
      lines: ['  Repair: unavailable (boom). The failure above still stands.', ''],
    });
  });
});

describe('rerun command', () => {
  it('quotes arguments so bash, PowerShell and cmd read them the same, or quotes for a POSIX shell only', () => {
    expect(quoteArg('sub/.ai')).toEqual({ text: 'sub/.ai', posixOnly: false });
    expect(quoteArg('auth module')).toEqual({ text: '"auth module"', posixOnly: false });
    expect(quoteArg('@s/a, b')).toEqual({ text: '"@s/a, b"', posixOnly: false });
    // Anything outside the set bash, PowerShell and cmd read alike is quoted for a POSIX shell only.
    expect(quoteArg("it's")).toEqual({ text: `'it'\\''s'`, posixOnly: true });
    expect(quoteArg(`$x 'y'`)).toEqual({ text: `'$x '\\''y'\\'''`, posixOnly: true });
    expect(quoteArg('a&b')).toEqual({ text: `'a&b'`, posixOnly: true });
    expect(quoteArg('%USERNAME%')).toEqual({ text: `'%USERNAME%'`, posixOnly: true });
    const rdq = String.fromCharCode(0x201d);
    expect(quoteArg(`x${rdq};echo PWNED;#`)).toEqual({ text: `'x${rdq};echo PWNED;#'`, posixOnly: true });
    // One quoter for Rerun, Measure and the first-test command.
    expect(quoteArg).toBe(sharedQuoteArg);
    expect(quoteArg('a;b $(c)')).toEqual({ text: `'a;b $(c)'`, posixOnly: true });
    expect(POSIX_QUOTED).toBe('quoted for a POSIX shell (sh, bash, Git Bash)');
    // A name shown, not run: one line, every control and line-separator character escaped.
    const nl = 'a\nb\u0085c' + String.fromCharCode(0x2028) + 'd';
    expect(hasControlChar(nl)).toBe(true);
    expect(hasControlChar('src/my app.test.ts')).toBe(false);
    expect(displayName(nl)).toBe('"a\\u000ab\\u0085c\\u2028d"');
    const c = String.fromCharCode;
    const evil = `src/x${c(0x201d)};echo "$(id)" \`id\` %PATH% !x! ${c(0x202e)}${c(0x2066)}${c(0x200b)}é.ts`;
    const shown = displayName(evil);
    expect(shown).toMatch(/^"[A-Za-z0-9_./ :=+,@\\-]*"$/);
    expect(JSON.parse(shown)).toBe(evil);
    expect(displayName('src/my app.test.ts')).toBe('"src/my app.test.ts"');
    // Every shell reads a bare word that starts with - alike only when it has no '.'; so none is printed bare.
    expect(quoteArg('-fix.auth')).toEqual({ text: '"-fix.auth"', posixOnly: false });
    expect(quoteArg('-x=1.2')).toEqual({ text: '"-x=1.2"', posixOnly: false });
    expect(quoteArg('src/-x.y')).toEqual({ text: 'src/-x.y', posixOnly: false });
    // Brackets and braces pass in double quotes; ( ) do not (a .cmd shim's IF block reads them).
    expect(quoteArg('src/[id]{a,b}')).toEqual({ text: '"src/[id]{a,b}"', posixOnly: false });
    // No non-ASCII character is printed for every shell: its bytes are read by the code page
    // (a BOM-less .ps1 is cp1252, where a byte of the Cyrillic De is a curly quote).
    expect(quoteArg(`Jos${c(0xe9)}`)).toEqual({ text: `'Jos${c(0xe9)}'`, posixOnly: true });
    expect(quoteArg(`${c(0x414)} -x ${c(0x414)}`).posixOnly).toBe(true);
    expect(quoteArg(`a${c(0x34f)}b`).posixOnly).toBe(true);
    expect(quoteArg('(group)').posixOnly).toBe(true);
    expect(hasControlChar(`a${c(0x202e)}b`)).toBe(true);
    expect(hasControlChar(`a${c(0x200b)}b`)).toBe(true);
    // A long name that fails the check fails fast (no catastrophic backtracking).
    const t = Date.now();
    expect(quoteArg(`${'a'.repeat(50000)}${c(0x2018)}`).posixOnly).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('shows a path that a cd could misread as an inert name, or with ./ before a leading -', () => {
    expect(shownPath('pkg/sub')).toBe('pkg/sub');
    expect(shownPath('my pkg')).toBe('"my pkg"');
    expect(shownPath('-pkg.v2')).toBe('./-pkg.v2');
    const c = String.fromCharCode;
    expect(shownPath(`pkg${c(0x2018)};echo PWNED;${c(0x2018)}`)).toBe('"pkg\\u2018\\u003becho PWNED\\u003b\\u2018"');
    expect(shownPath('a\nRerun: x')).toBe('"a\\u000aRerun: x"');
  });

  it('says a POSIX-quoted Rerun is for a POSIX shell only, and prints no Rerun that a line break would split', () => {
    const dir = repo({});
    const rdq = String.fromCharCode(0x201d);
    const curly = gateRerun(['--ci', '--task', `x${rdq};echo PWNED;#`], dir, dir);
    expect(curly.args).toBe(`adf evidence --ci --task 'x${rdq};echo PWNED;#'`);
    expect(curly.notes).toContain('The command is quoted for a POSIX shell (sh, bash, Git Bash). Run it there: PowerShell and cmd read its quoting differently and can run part of an argument as a command.');
    const split = gateRerun(['--ci', '--ai-dir', 'a\nRerun: evil/.ai'], dir, dir);
    expect(split.command).toBeNull();
    expect(split.args).toBe('"adf" "evidence" "--ci" "--ai-dir" "a\\u000aRerun: evil/.ai"');
    expect(split.notes[0]).toBe('The command is not shown: an argument has a line break, control or invisible formatting character. Its arguments are shown as JSON strings.');
    // A bidi override would make the printed line read differently from what runs.
    expect(gateRerun(['--ci', '--task', `a${String.fromCharCode(0x202e)}b`], dir, dir).command).toBeNull();
    // A non-ASCII --task or --ai-dir is quoted for a POSIX shell only, with the note.
    const cyr = String.fromCharCode(0x414);
    const nonAscii = gateRerun(['--ci', '--task', `${cyr} -x ${cyr}`, '--ai-dir', `p${cyr}/.ai`], dir, dir);
    expect(nonAscii.args).toBe(`adf evidence --ci --ai-dir 'p${cyr}/.ai' --task '${cyr} -x ${cyr}'`);
    expect(nonAscii.notes).toContain(`The command is ${POSIX_QUOTED}. Run it there: PowerShell and cmd read its quoting differently and can run part of an argument as a command.`);
    // A value that starts with - is double-quoted; the fixed flags stay bare.
    expect(gateRerun(['--ci', '--task', '-fix.auth', '--ai-dir', '-pkg.v2/.ai'], dir, dir).args)
      .toBe('adf evidence --ci --ai-dir "-pkg.v2/.ai" --task "-fix.auth"');
  });

  it('repeats the flags that affect pass or fail, plus --config and --stale-threshold, in a fixed order, and leaves out --format', () => {
    const dir = repo({});
    const args = (...a: string[]): string => gateRerun(a, dir, dir).args;
    expect(args('--format', 'text', '--ci', '--auto-measure')).toBe('adf evidence --auto-measure --ci');
    expect(args('--auto-measure', '--ci')).toBe('adf evidence --auto-measure --ci');
    expect(args('--ci', '--stale-threshold', '1.5', '--task', 'auth\n module', '--config', 'conf'))
      .toBe('adf evidence --ci --task "auth module" --stale-threshold 1.5 --config conf');
    // --context-file wins over --context, as in the gate; a pipe cannot be replayed.
    const piped = gateRerun(['--ci', '--context', '{"a":1}', '--context-file', 'gone.json'], dir, dir);
    expect(piped.args).toBe('adf evidence --ci --context-file gone.json');
    expect(piped.notes).toContain('--context-file gone.json is not a regular file, so its input must be supplied again.');
    // --context is put on one line, re-serialized only when that keeps every value.
    expect(args('--ci', '--context', '{\n  "a": 1\n}')).toBe(`adf evidence --ci --context '{"a":1}'`);
    expect(args('--ci', '--context', '{\r\n  "a": 1e400,\n  "b": 2\n}')).toBe(`adf evidence --ci --context '{ "a": 1e400, "b": 2 }'`);
    expect(args('--ci', '--context', '{"a": 1e400,\n\n\t "b": 2,   "c": 3}')).toBe(`adf evidence --ci --context '{"a": 1e400, "b": 2,   "c": 3}'`);
    // Linear: a long run of spaces with no line break once took seconds.
    const t = Date.now();
    expect(args('--ci', '--context', `{"a": 1e400,${' '.repeat(131072)}"b": 2}`)).toContain(' --context ');
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('starts the installed package by its own path, needing no charter on PATH and no package manager', () => {
    const dir = repo({}, { label: 'rerun space dir' });
    const store = path.join(dir, 'node_modules', '.pnpm', '@stackbilt+cli@3.0.0', 'node_modules', '@stackbilt', 'cli');
    fs.mkdirSync(path.join(store, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', '@stackbilt'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(store, 'dist', 'bin.js'), '');
    fs.symlinkSync(store, path.join(dir, 'node_modules', '@stackbilt', 'cli'), 'junction');
    const dist = path.join(store, 'dist');
    expect(cliStart(dir, dir, dist, false)).toEqual(['node', 'node_modules/@stackbilt/cli/dist/bin.js']);
    expect(cliStart(path.join(dir, 'sub'), dir, dist, false)).toEqual(['node', '../node_modules/@stackbilt/cli/dist/bin.js']);
    // From another repo (a global or npx-cache install), the absolute path.
    const other = repo({});
    expect(cliStart(other, other, dist, false)).toEqual(['node', posix(path.join(dist, 'bin.js'))]);
  });

  it("under Yarn Plug'n'Play uses yarn charter only where the dependency is declared", () => {
    const declared = repo({ '.pnp.cjs': '', 'package.json': '{"devDependencies":{"@stackbilt/cli":"3.0.0"}}' });
    expect(cliStart(declared, declared, undefined, true)).toEqual(['yarn', 'charter']);
    const undeclared = repo({ '.pnp.cjs': '', 'package.json': '{}' });
    expect(cliStart(undeclared, undeclared, undefined, true)).toBeNull();
  });

  it('says so plainly when it cannot tell how Charter was started', () => {
    // Imported from src, there is no bin.js next to the running code.
    const dir = repo({});
    const rerun = gateRerun(['--auto-measure', '--ci'], dir, dir);
    expect(rerun.command).toBeNull();
    expect(rerun.notes[0]).toContain('Charter cannot tell how it was started here');
  });
});

describe('path and Measure helpers', () => {
  it('isRegularFile, isNotAFile and realPath tell a file, a directory and a missing path apart', () => {
    const dir = repo({ 'src/app.ts': body(1) });
    const file = path.join(dir, 'src/app.ts');
    const missing = path.join(dir, 'src/gone.ts');
    expect([isRegularFile(file), isRegularFile(path.join(dir, 'src')), isRegularFile(missing)]).toEqual([true, false, false]);
    expect([isNotAFile(file), isNotAFile(path.join(dir, 'src')), isNotAFile(missing)]).toEqual([false, true, false]);
    fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'link'), 'junction');
    expect(realPath(path.join(dir, 'link', 'app.ts'))).toBe(fs.realpathSync.native(file));
    expect(realPath(path.join(dir, 'link', 'gone.ts'))).toBe(path.resolve(dir, 'link', 'gone.ts'));
  });

  it('measureArgs adds --auto-measure once, and keeps relative paths naming the same files from another directory', () => {
    const from = path.join(os.tmpdir(), 'charter-measure-args');
    const to = path.join(from, 'pkg');
    expect(measureArgs(['--ci'], from, from)).toEqual(['--auto-measure', '--ci']);
    expect(measureArgs(['--auto-measure', '--ci'], from, from)).toEqual(['--auto-measure', '--ci']);
    expect(measureArgs(['--ci', '--config', 'conf', '--context-file', path.join(from, 'ctx.json')], from, to)).toEqual([
      '--auto-measure', '--ai-dir', path.join('..', '.ai'), '--ci', '--config', path.join('..', 'conf'), '--context-file', path.join(from, 'ctx.json'),
    ]);
    expect(measureArgs(['--ai-dir', 'pkg/.ai'], from, to)).toEqual(['--auto-measure', '--ai-dir', '.ai']);
    expect(measureArgs(['--ai-dir', 'pkg'], from, to)).toEqual(['--auto-measure', '--ai-dir', '.']);
  });

  it('unmeasuredAdvice: measure here, measure where the file is, restore, or ask the owner', () => {
    const dir = repo({ 'src/app.ts': body(1), 'sub/keep.txt': '', 'src/dir.ts/keep.txt': '' });
    const sub = path.join(dir, 'sub');
    // Not measured, and the file is here: the Measure command runs here.
    expect(unmeasuredAdvice(['src/app.ts'], false, '.ai/core.adf', '.ai', dir)).toMatchObject({
      path: 'src/app.ts', measureFrom: dir, repair: expect.stringContaining('--auto-measure was not used'),
    });
    // Looked for from a subdirectory: the file is beside the .ai dir, so Measure runs there.
    const elsewhere = unmeasuredAdvice(['src/app.ts'], true, '.ai/core.adf', '../.ai', sub);
    expect(elsewhere.measureFrom).toBe(dir);
    expect(elsewhere.repair).toContain('probably looked from the wrong directory');
    // Missing everywhere: restore it; with --auto-measure already on, Rerun measures it.
    const gone = unmeasuredAdvice(['src/gone.ts'], true, '.ai/core.adf', '.ai', dir);
    expect(gone).toMatchObject({ path: 'src/gone.ts', measureFrom: null });
    expect(gone.repair).toContain(`the METRICS file src/gone.ts was not found at ${posix(path.join(dir, 'src/gone.ts'))}, so the gate used the number written in .ai/core.adf`);
    expect(gone.repair).toContain('Restore the file');
    expect(unmeasuredAdvice(['src/gone.ts'], false, '.ai/core.adf', '.ai', dir).measureFrom).toBe(dir);
    // A directory is not called missing, and Measure would stop with exit 2 on it.
    const notAFile = unmeasuredAdvice(['src/dir.ts'], true, '.ai/core.adf', '.ai', dir);
    expect(notAFile).toMatchObject({ path: 'src/dir.ts', measureFrom: null });
    expect(notAFile.repair).toContain('exists at');
    expect(notAFile.repair).toContain('but is not a regular file');
    expect(notAFile.repair).toContain('Ask the owner which file METRICS should name');
  });
});
