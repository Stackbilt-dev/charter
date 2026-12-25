/**
 * First contact: what Charter says about a repository it has never seen.
 * Cited or absent: each finder returns what the repository shows, with where,
 * or nothing.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectJsonStyle, stringifyLike } from '../commands/json-style';
import { conventionalCommitsSource, findAgentPolicy, readmeFirstSentence, sourceOf, stripSource, withSource } from '../commands/repo-conventions';
import { isSupportingPackage } from '../commands/stack-evidence';
import { detectStack, loadPackageContexts, syncPackageManifest } from '../commands/setup';
import { bootstrapCoreScaffold } from '../commands/bootstrap-scaffolds';
import { CORE_SCAFFOLD, manifestForPreset } from '../commands/adf';
import { parseAdf, parseManifest } from '@stackbilt/adf';

const originalCwd = process.cwd();
const tempDirs: string[] = [];

function tmp(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'charter-first-contact-')));
  tempDirs.push(dir);
  process.chdir(dir);
  return dir;
}

function write(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.resolve(rel)), { recursive: true });
  fs.writeFileSync(rel, text);
}

afterEach(() => {
  process.chdir(originalCwd);
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('package.json keeps its formatting', () => {
  const value = { name: 'x', scripts: { test: 'ava' }, files: ['dist'] };

  it.each([
    ['tabs', '\t', '\n', '\n'],
    ['four spaces', '    ', '\n', '\n'],
    ['two spaces, CRLF', '  ', '\r\n', '\r\n'],
    ['tabs, no final newline', '\t', '\n', ''],
  ])('%s: re-serializing the same value gives the same bytes', (_label, indent, eol, tail) => {
    const raw = JSON.stringify(value, null, indent).replace(/\n/g, eol) + tail;
    expect(detectJsonStyle(raw)).toEqual({ indent, eol, tail });
    expect(stringifyLike(raw, JSON.parse(raw))).toBe(raw);
  });

  it('a one-line file stays one line', () => {
    expect(stringifyLike('{"a":1}', { a: 1, b: 2 })).toBe('{"a":1,"b":2}');
  });

  it('syncPackageManifest on a tab-indented CRLF package.json changes only the lines it adds', () => {
    tmp();
    const before = JSON.stringify({ name: 'lib', scripts: { test: 'ava' }, devDependencies: { ava: '^6.0.0' }, files: ['dist'] }, null, '\t').replace(/\n/g, '\r\n') + '\r\n';
    write('package.json', before);
    syncPackageManifest('minimal', true, true);
    const after = fs.readFileSync('package.json', 'utf-8');
    expect(after).not.toMatch(/[^\r]\n/);
    expect(after.endsWith('}\r\n')).toBe(true);
    const beforeLines = before.split('\r\n');
    const afterLines = after.split('\r\n');
    // Every original line survives, but for the two that gained a trailing comma.
    const gone = beforeLines.filter(l => !afterLines.includes(l));
    expect(gone).toEqual(['\t\t"test": "ava"', '\t\t"ava": "^6.0.0"']);
    for (const added of afterLines.filter(l => !beforeLines.includes(l))) expect(added).toMatch(/^\t\t"/);
    expect(JSON.parse(after).scripts['charter:doctor']).toBe('charter doctor --format json');
  });
});

describe('README summary: the first real sentence, or nothing', () => {
  it('skips an HTML banner, badges and a sponsor block', () => {
    const readme = [
      '<div align="center">', '\t<br>', '\t<div>', '\t\t<img width="600" src="media/logo.svg" alt="ky">', '\t</div>',
      '\t<p>', '\t\t<sup>', "\t\t\tSindre's open source work is supported by the community.", '\t\t</sup>', '\t</p>', '</div>', '',
      '[![Coverage](https://codecov.io/badge.svg)](https://codecov.io/gh/x) [![](https://badgen.net/x)](https://y)', '',
      'Ky targets [modern browsers](#browser-support), Node.js, Bun, and Deno. It has no dependencies.', '',
    ].join('\n');
    expect(readmeFirstSentence(readme)).toBe('Ky targets modern browsers, Node.js, Bun, and Deno.');
  });

  it('never returns markup', () => {
    expect(readmeFirstSentence('<div align="center"> <br>\n<img src="x.png">\n</div>\n')).toBeUndefined();
    expect(readmeFirstSentence('<div align="center"><img src="https://example.com/logo.png" alt="click"></div>\n\n# click\n')).toBeUndefined();
    expect(readmeFirstSentence('# Title\n\n[![a](b)](c)\n\n```sh\nnpm install some thing here now\n```\n')).toBeUndefined();
  });

  it('reads a quoted tagline, a bold tagline inside a centered div, and text under a setext heading', () => {
    expect(readmeFirstSentence('# ky\n\n> Ky is a tiny and elegant HTTP client based on the Fetch API\n')).toBe('Ky is a tiny and elegant HTTP client based on the Fetch API');
    expect(readmeFirstSentence('<div align="center">\n\n<a href="x">\n  <img alt="Cobra" src="logo.svg">\n</a>\n\n**A Commander for modern Go CLI interactions.**\n\n</div>\n'))
      .toBe('A Commander for modern Go CLI interactions.');
    expect(readmeFirstSentence('ripgrep (rg)\n------------\nripgrep is a line-oriented search tool that recursively searches\nthe current directory for a regex pattern. By default it respects gitignore.\n'))
      .toBe('ripgrep is a line-oriented search tool that recursively searches the current directory for a regex pattern.');
  });

  it('does not take an admonition for the summary', () => {
    expect(readmeFirstSentence('# x\n\n> [!NOTE]\n> This readme is for the next version of the package.\n')).toBeUndefined();
  });
});

describe('stack detection: only what the repository shows', () => {
  it('express as a devDependency is test tooling, not the stack (a fetch client tested against a server)', () => {
    tmp();
    write('package.json', JSON.stringify({ name: 'fetch-lib', engines: { node: '>=22' }, devDependencies: { express: '^5.0.0', typescript: '^5.9.0' } }, null, '\t'));
    const d = detectStack(loadPackageContexts());
    expect(d.signals.hasBackend).toBe(false);
    expect(d.frameworks).toEqual([]);
    expect(d.suggestedPreset).toBe('minimal');
    expect(d.runtime).toEqual(['node']);
  });

  it('express as a dependency is the stack', () => {
    tmp();
    write('package.json', JSON.stringify({ name: 'api', dependencies: { express: '^5.0.0' } }));
    const d = detectStack(loadPackageContexts());
    expect(d.suggestedPreset).toBe('backend');
    expect(d.frameworks).toEqual(['express']);
  });

  it('a framework only in an examples/ workspace package is not the stack', () => {
    tmp();
    write('package.json', JSON.stringify({ name: 'lib', workspaces: ['examples/*'] }));
    write('examples/next-app/package.json', JSON.stringify({ name: 'example', dependencies: { next: '15.0.0', react: '19.0.0', express: '5.0.0' } }));
    expect(isSupportingPackage('examples/next-app/package.json')).toBe(true);
    expect(isSupportingPackage('packages/core/package.json')).toBe(false);
    const d = detectStack(loadPackageContexts());
    expect(d.frameworks).toEqual([]);
    expect(d.signals).toMatchObject({ hasFrontend: false, hasBackend: false, hasReact: false });
  });

  it('wrangler as a devDependency with no wrangler config is not a Worker; with one it is (a multi-runtime library)', () => {
    tmp();
    write('package.json', JSON.stringify({ name: 'router', devDependencies: { wrangler: '4.0.0', vitest: '5.0.0' } }));
    let d = detectStack(loadPackageContexts());
    expect(d.signals).toMatchObject({ hasWorker: false, hasCloudflare: false });
    expect(d.suggestedPreset).toBe('minimal');
    write('wrangler.toml', 'name = "app"\n');
    d = detectStack(loadPackageContexts());
    expect(d.signals).toMatchObject({ hasWorker: true, hasCloudflare: true });
    expect(d.suggestedPreset).toBe('worker');
  });

  it("a dependency on the repository's own package is not a framework it is built on", () => {
    tmp();
    write('package.json', JSON.stringify({ name: 'hono', workspaces: ['adapters/*'] }));
    write('adapters/bun/package.json', JSON.stringify({ name: '@hono/bun', dependencies: { hono: 'workspace:*' } }));
    const d = detectStack(loadPackageContexts());
    expect(d.signals.hasHono).toBe(false);
    expect(d.frameworks).toEqual([]);
  });

  it.each([
    ['pyproject.toml', '[project]\nname = "tool"\n', 'python'],
    ['go.mod', 'module example.com/tool\n\ngo 1.22\n', 'go'],
  ])('a repo with %s and no package.json is named by that manifest, on the neutral preset', (file, text, language) => {
    tmp();
    write(file, text);
    const d = detectStack(loadPackageContexts());
    expect(d.suggestedPreset).toBe('minimal');
    expect(d.runtime).toEqual([language]);
    expect(d.sources).toEqual([file]);
    expect(d.frameworks).toEqual([]);
    expect(Object.values(d.signals).every(v => v === false)).toBe(true);
  });
});

describe('the neutral scaffold', () => {
  it('the minimal manifest routes the two default modules and names no stack trigger', () => {
    const manifest = parseManifest(parseAdf(manifestForPreset('minimal')));
    expect(manifest.defaultLoad).toEqual(['core.adf', 'state.adf']);
    expect(manifest.onDemand).toEqual([]);
    expect(manifestForPreset('minimal')).not.toMatch(/React|CSS|API|Node|DB/);
  });

  it("bootstrap's core.adf is the template without its starter CONSTRAINTS, and nothing else differs", () => {
    const core = bootstrapCoreScaffold();
    const keys = parseAdf(core).sections.map(s => s.key);
    expect(keys).toEqual(parseAdf(CORE_SCAFFOLD).sections.map(s => s.key).filter(k => k !== 'CONSTRAINTS'));
    for (const generic of ['Use Conventional Commits', 'Pure functions in library code', 'Never commit secrets']) expect(core).not.toContain(generic);
    const lines = new Set(CORE_SCAFFOLD.split('\n'));
    expect(core.split('\n').every(l => lines.has(l))).toBe(true);
  });
});

describe('sourced rules', () => {
  it('a rule is the same rule whatever its source says', () => {
    const a = withSource('Use Conventional Commits (feat, fix, docs, chore)', 'git log, 97 of the last 100 commit subjects');
    const b = withSource('Use Conventional Commits (feat, fix, docs, chore)', 'commitlint.config.js');
    expect(stripSource(a)).toBe(stripSource(b));
    expect(stripSource(a)).toBe('Use Conventional Commits (feat, fix, docs, chore)');
    expect(sourceOf(b)).toBe('commitlint.config.js');
    expect(sourceOf('No source here (just a note)')).toBeUndefined();
    expect(sourceOf(withSource('x', 'package.json "type": "module" (root)'))).toBe('package.json "type": "module" (root)');
  });

  it('Conventional Commits: a commitlint config or a CONTRIBUTING line is the source; with neither, and no log, there is none', () => {
    tmp();
    expect(conventionalCommitsSource()).toBeUndefined();
    write('CONTRIBUTING.md', '# Contributing\n\nBe kind.\n\nWe follow [Conventional Commits](https://www.conventionalcommits.org).\n');
    expect(conventionalCommitsSource()).toBe('CONTRIBUTING.md:5');
    write('commitlint.config.js', 'module.exports = {};\n');
    expect(conventionalCommitsSource()).toBe('commitlint.config.js');
  });
});

describe("the repository's own policy on AI agents", () => {
  it('finds a file named for it, with the line it starts on', () => {
    tmp();
    expect(findAgentPolicy()).toBeUndefined();
    write('AI_POLICY.md', '\n# AI policy\n\nNo autonomous agents.\n');
    expect(findAgentPolicy()).toEqual({ file: 'AI_POLICY.md', line: 2 });
  });

  it('finds a heading about it in CONTRIBUTING', () => {
    tmp();
    write('docs/CONTRIBUTING.md', '# Contributing\n\nThanks.\n\n## AI Usage Policy\n\nYou may use AI.\n');
    expect(findAgentPolicy()).toEqual({ file: 'docs/CONTRIBUTING.md', line: 5 });
  });

  it('does not take a file that merely mentions AI', () => {
    tmp();
    write('CONTRIBUTING.md', '# Contributing\n\nWe maintain the AIX port by hand.\n');
    write('MAINTAINERS.md', 'AI\n');
    expect(findAgentPolicy()).toBeUndefined();
  });
});
