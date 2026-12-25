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
const fixtures = (level: string) => fs.readdirSync(path.join(ROOT, level)).sort();

it('has fixtures of every level', () => {
  expect(fs.readdirSync(ROOT).sort()).toEqual(['compiler', 'parser', 'resolver', 'schema.json']);
  for (const level of ['parser', 'resolver', 'compiler']) expect(fixtures(level).length).toBeGreaterThan(0);
});

describe('parser level', () => {
  it.each(fixtures('parser'))('%s', name => {
    const input = read('parser', name, 'input.adf');
    expect(parseSpecAst(input)).toEqual(json('parser', name, 'expected.json'));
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
    const { sections } = parseSpecAst('\uFEFFADF: 0.1\n# Title\n\n\u26A0\uFE0F A [advisory]: 1\n\nA:\n  K: v\n  K: w\n\nLONG NAME: 2\n');
    expect(sections).toEqual([
      { key: 'A', emoji: '\u26A0\uFE0F', weight: 'advisory', inline: '1', type: 'text', body: '' },
      { key: 'A', emoji: null, weight: null, inline: null, type: 'map', body: { K: 'w' } },
      { key: 'LONG NAME', emoji: null, weight: null, inline: '2', type: 'text', body: '' },
    ]);
  });
});
