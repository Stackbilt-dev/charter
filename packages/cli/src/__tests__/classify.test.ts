import { describe, it, expect, vi } from 'vitest';
import { classifyCommand, classifySubject } from '../commands/classify';
import { getFlag } from '../flags';
import type { CLIOptions } from '../index';

const baseOptions: CLIOptions = {
  configPath: '.charter',
  format: 'text',
  ciMode: false,
  yes: false,
};

describe('classifyCommand', () => {
  it('returns 0 (SUCCESS) for valid subject', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitCode = await classifyCommand(baseOptions, ['fix', 'button', 'color']);
    expect(exitCode).toBe(0);
    vi.restoreAllMocks();
  });

  it('throws CLIError when no subject provided', async () => {
    await expect(classifyCommand(baseOptions, [])).rejects.toThrow('Usage:');
  });

  it('outputs valid JSON in json format', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    await classifyCommand({ ...baseOptions, format: 'json' }, ['OAuth', 'integration']);

    const output = JSON.parse(logs[0]);
    expect(output).toHaveProperty('suggestedClass');
    expect(output).toHaveProperty('confidence');
    expect(output).toHaveProperty('signals');
    expect(output).toHaveProperty('recommendation');

    vi.restoreAllMocks();
  });

  it('filters out flag arguments from subject', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    await classifyCommand({ ...baseOptions, format: 'json' }, ['--format', 'json', 'readme', 'update']);

    const output = JSON.parse(logs[0]);
    expect(output.suggestedClass).toBe('SURFACE');

    vi.restoreAllMocks();
  });

  it('does not read the --format or --config value as part of the subject (#446)', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    // Read as subject words, "json" would make "drop verdict json" a JSON contract
    // change, and "governance.md" would match the surface pattern for .md files.
    await classifyCommand(
      { ...baseOptions, format: 'json' },
      ['evidence: drop verdict', '--format', 'json', '--config', 'governance.md']
    );

    const output = JSON.parse(logs[0]);
    expect(output.suggestedClass).toBe('LOCAL');
    expect(output.signals).toEqual(['No strong patterns detected - defaulting to LOCAL']);

    vi.restoreAllMocks();
  });

  it('does not read json as a subject word after --config --format json (#446)', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    // "rename local variable json" would be a rename of evidence JSON (CROSS_CUTTING).
    await classifyCommand(
      { ...baseOptions, format: 'json' },
      ['rename local variable', '--config', '--format', 'json']
    );

    const output = JSON.parse(logs[0]);
    expect(output.suggestedClass).toBe('SURFACE');

    vi.restoreAllMocks();
  });

  it('classifies the text after a second --format, which run() does not read as the format (#446)', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    await classifyCommand(
      { ...baseOptions, format: 'json' },
      ['readme', '--format', 'json', '--format', 'rename verdict in evidence JSON']
    );

    const output = JSON.parse(logs[0]);
    expect(output.suggestedClass).toBe('CROSS_CUTTING');

    vi.restoreAllMocks();
  });

  it.each([
    'fix(cli): rename verdict to status in adf evidence JSON',
    'fix(cli): exit 2 instead of 1 when evidence ceiling exceeded',
  ])('classifies the contract break %j as CROSS_CUTTING and escalates it (#446)', async (subject) => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: string) => logs.push(msg));

    const exitCode = await classifyCommand({ ...baseOptions, format: 'json' }, [subject]);

    const output = JSON.parse(logs[0]);
    expect(exitCode).toBe(0);
    expect(output.suggestedClass).toBe('CROSS_CUTTING');
    expect(output.recommendation).toBe('ESCALATE');
    expect(output.signals.some((s: string) => s.startsWith('Contract pattern:'))).toBe(true);

    vi.restoreAllMocks();
  });
});

describe('classifySubject', () => {
  it('drops flags and the values of --format and --config', () => {
    expect(classifySubject(['--format', 'json', 'readme', 'update', '--config', '.charter', '--ci']))
      .toBe('readme update');
  });

  it('keeps a quoted subject that starts with --', () => {
    expect(classifySubject(['--format json prints a banner'])).toBe('--format json prints a banner');
  });

  it.each([
    ['rename local variable', '--config', '--format', 'json'],
    ['--config', '--format', 'json', 'rename local variable'],
  ])('drops the argument getFlag takes after --config even when it is --format, and --format\'s own value: %j', (...args) => {
    // getFlag takes the argument after the first occurrence of a flag, whatever it is.
    expect(getFlag(args, '--config')).toBe('--format');
    expect(getFlag(args, '--format')).toBe('json');
    expect(classifySubject(args)).toBe('rename local variable');
  });

  it('keeps the argument after a second --format, which getFlag never reads', () => {
    const args = ['readme', '--format', 'json', '--format', 'rename verdict in evidence JSON'];
    expect(getFlag(args, '--format')).toBe('json');
    expect(classifySubject(args)).toBe('readme rename verdict in evidence JSON');
    expect(classifySubject(['--config', 'a', 'readme', '--config', 'b'])).toBe('readme b');
  });
});
