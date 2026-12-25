/**
 * The ADF spec's conformance fixtures (#550), copied from
 * https://github.com/adf-spec/adf at the commit in SOURCE.json. Do not edit
 * them here: `node scripts/check-spec-fixtures.mjs --write` updates them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileAdf, findUnreadLines, parseAdf, parseManifest, parseSpecAst, resolveModules } from '../index';

const ROOT = path.join(__dirname, '__fixtures__', 'adf-spec', 'conformance');
const read = (...parts: string[]) => fs.readFileSync(path.join(ROOT, ...parts), 'utf-8').replace(/\r\n/g, '\n');
const json = (...parts: string[]) => JSON.parse(read(...parts));
const fixtures = (level: string) => fs.readdirSync(path.join(ROOT, level), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();

/** The levels this file runs. */
const LEVELS = ['compiler', 'parser', 'resolver'];

it('has a runner for every level of the spec', () => {
  const unknown = fs.readdirSync(ROOT).filter(name => !LEVELS.includes(name) && name !== 'schema.json');
  expect(unknown, `conformance/ of the spec has ${unknown.join(', ')}, which no test here runs. For a new level, add a runner to this file and the level to LEVELS.`).toEqual([]);
});

it.each(LEVELS)('has fixtures of the %s level, each in a folder', level => {
  const stray = fs.readdirSync(path.join(ROOT, level), { withFileTypes: true }).filter(entry => !entry.isDirectory()).map(entry => entry.name);
  expect(stray, `conformance/${level}/ of the spec has ${stray.join(', ')} outside the fixture folders, which the runner here does not use. Change the runner for it.`).toEqual([]);
  expect(fixtures(level).length).toBeGreaterThan(0);
});

it('is a copy of a commit on the spec\'s main branch', () => {
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'SOURCE.json'), 'utf-8'));
  expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(source.unconfirmed, 'SOURCE.json says the fixtures are not known to be on main of adf-spec/adf: run `node scripts/check-spec-fixtures.mjs --write`').toBeUndefined();
});

describe('parser level', () => {
  it.each(fixtures('parser'))('%s', name => {
    const input = read('parser', name, 'input.adf');
    expect(parseSpecAst(input)).toEqual(json('parser', name, 'expected.json'));
    // Without an unread.json, the fixture expects no line to be reported
    const unread = fs.existsSync(path.join(ROOT, 'parser', name, 'unread.json')) ? json('parser', name, 'unread.json') : [];
    expect(findUnreadLines(input).filter(l => l.kind === 'dropped').map(l => l.line)).toEqual(unread);
  });
});

describe('resolver level', () => {
  it.each(fixtures('resolver'))('%s', name => {
    const manifest = parseManifest(parseAdf(read('resolver', name, 'manifest.adf')));
    expect(resolveModules(manifest, json('resolver', name, 'keywords.json'))).toEqual(json('resolver', name, 'expected.json'));
  });
});

// The library function: `charter adf compile` adds the preflight block, which the spec does not provide for yet (adf-spec/adf#3)
describe('compiler level', () => {
  it.each(fixtures('compiler'))('%s', name => {
    const readFile = (file: string) => fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
    const { output } = compileAdf({ target: 'agents', aiDir: path.join(ROOT, 'compiler', name, 'tree', '.ai'), displayAiDir: '.ai', readFile });
    expect(output).toBe(read('compiler', name, 'expected.AGENTS.md'));
  });
});

describe('parseSpecAst', () => {
  const only = (input: string) => parseSpecAst(input).sections[0];

  it('says whether there was a version line', () => {
    expect(parseSpecAst('ADF: 0.1\n').version).toBe('0.1');
    expect(parseSpecAst('').version).toBeNull();
    expect(parseSpecAst('STATE: x\n').version).toBeNull();
    expect(() => parseSpecAst('ADF: 9\n')).toThrow('Unsupported ADF version');
  });

  // parseAdf drops a first line that starts with a byte order mark, and findUnreadLines reports it unless it is `ADF: 0.1`
  it('takes a version line behind a byte order mark for one only when it says 0.1', () => {
    expect(parseSpecAst('\uFEFFADF: 0.1\nSTATE: x\n')).toMatchObject({ version: '0.1', sections: [{ key: 'STATE' }] });
    expect(findUnreadLines('\uFEFFADF: 0.1\nSTATE: x\n')).toEqual([]);
    expect(parseSpecAst('\uFEFFadf : 0.1 \r\n').version).toBe('0.1');

    const unsupported = parseSpecAst('\uFEFFADF: 9\nSTATE: x\n');
    expect(unsupported).toMatchObject({ version: null, sections: [{ key: 'STATE' }] });
    expect(findUnreadLines('\uFEFFADF: 9\nSTATE: x\n').map(l => l.line)).toEqual([1]);
    expect(parseSpecAst('\uFEFFADF: 0.10\n').version).toBeNull();
    expect(parseSpecAst('\uFEFFSTATE: x\n')).toEqual({ version: null, sections: [] });
    expect(parseSpecAst('\uFEFF\uFEFFADF: 0.1\n').version).toBeNull();
    // parseAdf is the same with and without the mark
    expect(parseAdf('\uFEFFADF: 0.1\nSTATE: x\n')).toEqual(parseAdf('ADF: 0.1\nSTATE: x\n'));
  });

  it('keeps the header text and the body apart', () => {
    expect(only('NOTES: first\n  second\n\n  third\n')).toMatchObject({ type: 'text', inline: 'first', body: 'second\n\nthird' });
    expect(only('NOTES:\n  second\n')).toMatchObject({ type: 'text', inline: null, body: 'second' });
    expect(only('NOTES:\n')).toMatchObject({ type: 'text', inline: null, body: '' });
    expect(only('NOTES: first\n  - a\n')).toMatchObject({ type: 'list', inline: 'first', body: ['a'] });
  });

  it('keeps the decoration as written', () => {
    expect(only('\u26A0\uFE0F RULES: x\n').emoji).toBe('\u26A0\uFE0F');
    expect(only('\u26A0 RULES: x\n').emoji).toBe('\u26A0');
    expect(only('RULES: x\n').emoji).toBeNull();
  });

  it('matches each section with its own header line', () => {
    const { version, sections } = parseSpecAst('\uFEFFADF: 0.1\n# Title\n\n\u26A0\uFE0F A [advisory]: 1\n\nA:\n  K: v\n  K: w\n\nLONG NAME: 2\n');
    expect(sections).toEqual([
      { key: 'A', emoji: '\u26A0\uFE0F', weight: 'advisory', inline: '1', type: 'text', body: '' },
      { key: 'A', emoji: null, weight: null, inline: null, type: 'map', body: { K: 'w' } },
      { key: 'LONG NAME', emoji: null, weight: null, inline: '2', type: 'text', body: '' },
    ]);
    expect(version).toBe('0.1');
  });
});
