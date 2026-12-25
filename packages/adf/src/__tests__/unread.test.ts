import { describe, expect, it } from 'vitest';
import { findUnreadLines, formatAdf, parseAdf } from '../index';

const after = (header: string) => `ADF: 0.1\n\nSTATE:\n  - ok\n\n${header}\n  - NEVER deploy\n`;

describe('findUnreadLines (#552)', () => {
  it.each([
    ['⚠️ CONSTRAINTS [load bearing]:', 'CONSTRAINTS [load-bearing]:'],
    ['⚠️ CONSTRAINTS [critical]:', 'CONSTRAINTS: [critical]'],
    ['⚠️🔥 CONSTRAINTS:', 'CONSTRAINTS:'],
    ['constraints:', 'CONSTRAINTS:'],
    ['CONSTRAINTS (core): *.lock files', 'CONSTRAINTS: (core) *.lock files'],
    ['## FILES: _redirects, _headers', 'FILES: _redirects, _headers'],
    ['**FILES:** **/*.ts', 'FILES: **/*.ts'],
    ['**CONTEXT**: __init__.py is generated', 'CONTEXT: __init__.py is generated'],
    ['⚠️ CONSTRAINTS', 'CONSTRAINTS:'],
    ['CONSTRAINTS', 'CONSTRAINTS:'],
    ['## CONSTRAINTS', 'CONSTRAINTS:'],
    ['## Constraints', 'CONSTRAINTS:'],
    ['**CONSTRAINTS:** never', 'CONSTRAINTS: never'],
    ['→ CONSTRAINTS:', 'CONSTRAINTS:'],
    ['CONSTRAINTS\uFF1A', 'CONSTRAINTS:'],
    ['On Demand:', 'ON_DEMAND:'],
    ['metrics:', 'METRICS:'],
    ['Metrics [load-bearing]:', 'METRICS [load-bearing]:'],
    ['## Metrics', 'METRICS:'],
    ['SET-UP:', 'SET_UP:'],
    ['NOTES (old) [LOAD-BEARING]: hi', 'NOTES [load-bearing]: (old) hi'],
    ['📋 KNOWN ISSUES (update as discovered):', 'KNOWN ISSUES: (update as discovered)'],
    ['2FA:', undefined],
    ['**⚠️ CONSTRAINTS:** never deploy', 'CONSTRAINTS: never deploy'],
    ['**📋 CONTEXT**: never deploy', 'CONTEXT: never deploy'],
    ['**CONSTRAINTS: never deploy**', 'CONSTRAINTS: never deploy'],
    ['**CONSTRAINTS: never** or **always**', 'CONSTRAINTS: never** or **always**'],
    ['**_RULES:_** a', 'RULES: a'],
    ['**_RULES_:** a', 'RULES: a'],
    ['**CONSTRAINTS: never edit dist/**', undefined],
    ['RULES [a](b): x', undefined],
    ['SETUP - LINUX: x', 'SETUP LINUX: x'],
  ])('finds %s and names a header that is read', (header, suggestion) => {
    const [found, ...more] = findUnreadLines(after(header));
    expect(more).toEqual([]);
    expect(found).toEqual({ line: 6, text: header, kind: 'absorbed', section: 'STATE', ...(suggestion && { suggestion }) });
    if (suggestion) {
      expect(findUnreadLines(after(suggestion))).toEqual([]);
      expect(parseAdf(after(suggestion)).sections).toHaveLength(2);
    }
  });

  it.each([
    'Plain text.', 'See https://example.com', 'It is context: read it', '**IMPORTANT**: never', '## API',
    '<!-- RULES: see foo.md -->', '`SESSION_KV`: stores sessions', '`context`: the var', '`CONTEXT:` x', '`state`', '~~RULES:~~ old', '| KV: Sessions | `SESSION_KV` (ID: `7`) |', '- CONSTRAINTS (a):', '  constraints:', 'key: value', 'API', '> NOTE: never deploy', '✅ DONE', 'HTTP (port 80)', 'Context: we use Hono', 'Metrics: we count lines', 'state: 3 / 5 [x]', 'x'.repeat(200) + ':',
  ])('leaves alone the text %s', line => {
    expect(findUnreadLines(after(line))).toEqual([]);
  });

  it('leaves alone a header in a code block', () => {
    expect(findUnreadLines(after('```\nconstraints:\n```'))).toEqual([]);
  });

  it('lists every line above the first section, and those lines are exactly what a rewrite loses', () => {
    const text = '# Title\r\n\r\nconstraints:\r\n  - NEVER deploy\r\n\r\nSTATE:\r\n  - ok\r\n';
    const found = findUnreadLines(text);
    expect(found).toEqual([
      { line: 1, text: '# Title', kind: 'dropped' },
      { line: 3, text: 'constraints:', kind: 'dropped', suggestion: 'CONSTRAINTS:' },
      { line: 4, text: '  - NEVER deploy', kind: 'dropped' },
    ]);
    const rewritten = formatAdf(parseAdf(text));
    for (const line of text.split('\r\n').filter(l => l.trim())) {
      expect(rewritten.includes(line.trim())).toBe(!found.some(f => f.text === line));
    }
  });

  it('does not count the version line, with a byte order mark too, but does count a header hidden by one', () => {
    expect(findUnreadLines('ADF: 0.1\nSTATE:\n  - ok\n')).toEqual([]);
    expect(findUnreadLines('\uFEFFADF: 0.1\nSTATE:\n  - ok\n')).toEqual([]);
    expect(findUnreadLines('\uFEFFSTATE:\n  - ok\n')[0]).toMatchObject({ line: 1, kind: 'dropped', suggestion: 'STATE:' });
    expect(findUnreadLines('\uFEFFP0:\n  - never\n')[0]).toMatchObject({ suggestion: 'P0:' });
    // The parser refuses these without the mark, and with it would lose them
    for (const line of ['\uFEFFADF: keep this', '\uFEFFADF: 0.2']) {
      expect(findUnreadLines(`${line}\n\nSTATE:\n  - ok\n`)).toEqual([{ line: 1, text: line, kind: 'dropped' }]);
    }
    expect(findUnreadLines('')).toEqual([]);
  });

  it('stays linear on very long lines', () => {
    const start = Date.now();
    for (const line of [`A${' '.repeat(2e5)}x`, '['.repeat(2e5), `A${' '.repeat(2e5)}:`, '\u26A0'.repeat(2e5), `A:${' '.repeat(2e5)}x`]) findUnreadLines(after(line));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
