import { describe, expect, it } from 'vitest';
import { codeFenceMask, findCodeFences, parseMarkdownSections, stripCharterSentinels } from '../index';

/** Which lines of `text` are code, as a string of 0s and 1s. */
const mask = (text: string, closedOnly = false): string =>
  codeFenceMask(text.split('\n'), closedOnly).map(Number).join('');

describe('findCodeFences', () => {
  it.each([
    ['backticks', 'a\n```sh\n## x\n```\nb', '01110'],
    ['tildes', 'a\n~~~ sh title="`x`"\n## x\n~~~\nb', '01110'],
    ['CRLF', 'a\r\n```sh\r\n## x\r\n```\r\nb', '01110'],
    ['a longer fence around a shorter one', '````md\n```js\n## x\n```\n````\nb', '111110'],
    ['a longer closing fence', '```\nx\n`````\nb', '1110'],
    ['the other character does not close it', '```\n~~~\n```\nb', '1110'],
    ['a fence with an info string does not close it', '```\n```js\n```\nb', '1110'],
    ['up to three spaces of indent', '   ```\n## x\n  ```\nb', '1110'],
    ['an indented closing line that is not one', '```\n    ```\n```\nb', '1110'],
    ['a backtick in the info string makes it text', '```js```\n## x', '00'],
    ['two backticks are not a fence', '``\n## x', '00'],
    ['never closed', 'a\n```\n## x\n\nb', '01111'],
    ['inside a list item', '- a\n    ```sh\n    ## x\n    ```\nb', '01110'],
    ['inside a list item, with a tab', '- a\n\t~~~\n\t## x\n\t~~~\nb', '01110'],
    ['on a bullet line', '- ```sh\n  ## x\n  ```\nb', '1110'],
    ['on a numbered line', '1. ~~~\n   ## x\n   ~~~\nb', '1110'],
    ['a list item that ends closes its fence', '- ```sh\n  ## x\n## b', '110'],
  ])('%s', (_name, text, expected) => {
    expect(mask(text)).toBe(expected);
  });

  it('reports the marker, the info string and whether the fence was closed', () => {
    expect(findCodeFences(['~~~~ sh  x ', 'a', '~~~~~', '```', 'b'])).toEqual([
      { start: 0, bodyEnd: 2, end: 3, open: false, marker: '~~~~', info: 'sh  x' },
      { start: 3, bodyEnd: 5, end: 5, open: true, marker: '```', info: '' },
    ]);
  });

  it('closedOnly leaves out a fence that is never closed', () => {
    expect(mask('```\na\n```\n~~~\nb', true)).toBe('11100');
  });
});

describe('parseMarkdownSections with code fences', () => {
  it.each([
    ['tildes', '~~~sh', '~~~', { language: 'sh', fence: '~~~' }],
    ['a longer fence', '````md', '````', { language: 'md', fence: '````' }],
    ['an info string', '```bash title=x', '```', { language: 'bash title=x', fence: '```' }],
    ['a language with symbols', '```c++', '```', { language: 'c++', fence: '```' }],
    ['a bullet line', '- ```sh', '  ```', { language: 'sh', fence: '```' }],
  ])('%s: nothing in it is a heading, rule or table', (_name, open, close, expected) => {
    const body = '  ## x\n  - y\n  | a | b |\n\n  1. z';
    const sections = parseMarkdownSections(`## A\nbefore\n${open}\n${body}\n${close}\nafter\n\n## B\n- rule\n`);
    expect(sections.map(s => s.heading)).toEqual(['A', 'B']);
    expect(sections[0].elements).toEqual([
      { type: 'prose', content: 'before' },
      { type: 'code-block', content: body, block: body, ...expected },
      { type: 'prose', content: 'after' },
    ]);
  });

  it('a plain ``` block has the same element as before, with no fence', () => {
    expect(parseMarkdownSections('## A\n```sh\n## x\n```\n```\ny\n```\n')[0].elements).toEqual([
      { type: 'code-block', content: '## x', block: '## x', language: 'sh' },
      { type: 'code-block', content: 'y', block: 'y', language: '' },
    ]);
  });

  it('CRLF and a fence that is never closed', () => {
    const sections = parseMarkdownSections('## A\r\n```sh\r\n## x\r\n\r\n## y');
    expect(sections).toHaveLength(1);
    expect(sections[0].elements).toEqual([
      { type: 'code-block', content: '## x\n\n## y', block: '## x\n\n## y', language: 'sh', fence: '```' },
    ]);
  });
});

describe('stripCharterSentinels with code fences', () => {
  const block = '<!-- charter:x:start -->\ngenerated\n<!-- charter:x:end -->';

  it('keeps markers quoted in a closed fence, and everything after them', () => {
    const quoted = '```\n<!-- charter:x:start -->\n```\nmine';
    expect(stripCharterSentinels(quoted)).toBe(quoted);
    expect(stripCharterSentinels(`~~~\n${block}\n~~~\n${block}\nmine`)).toBe(`~~~\n${block}\n~~~\nmine`);
  });

  it('a fence left open before or inside a block does not hide the block or the next one', () => {
    expect(stripCharterSentinels(`\`\`\`\na\n${block}\nb`)).toBe('```\na\nb');
    expect(stripCharterSentinels(`${block.replace('generated', '```')}\n${block}\n\`\`\`\nb\n\`\`\``)).toBe('```\nb\n```');
  });
});

describe('stripCharterSentinels on many blocks', () => {
  it('stays linear when no fence crosses an end marker', () => {
    const text = Array.from({ length: 20_000 }, () => '<!-- charter:x:start -->\n<!-- charter:x:end -->').join('\n');
    const start = Date.now();
    expect(stripCharterSentinels(`${text}\nkept`)).toBe('kept');
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('still ends a fence left open inside a block with that block', () => {
    // Read from the top, the block's ``` closes at the line after `a`, so the
    // second start marker would look unfenced. The block's fence ends with the
    // block, so that ``` opens a fence that quotes the second block instead.
    const quoted = ['```', '<!-- charter:y:start -->', 'b', '<!-- charter:y:end -->', '```'];
    const text = ['<!-- charter:x:start -->', '```', '<!-- charter:x:end -->', 'a', ...quoted].join('\n');
    expect(stripCharterSentinels(text)).toBe(['a', ...quoted].join('\n'));
  });
});
