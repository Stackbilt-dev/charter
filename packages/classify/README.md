# @stackbilt/classify

Heuristic change classification for [Charter Kit](https://github.com/Stackbilt-dev/charter) -- a local-first governance toolkit for software repos. Classifies changes as **SURFACE**, **LOCAL**, or **CROSS_CUTTING** using pure pattern matching. No LLM calls, runs in under 5 ms.

> **Want the full toolkit?** Just install the CLI — it includes everything:
> ```bash
> npm install -g @stackbilt/cli
> ```
> Only install this package directly if you need change classification without the CLI.

## Install

```bash
npm install @stackbilt/classify
```

## Usage

```ts
import { heuristicClassify, determineRecommendation } from '@stackbilt/classify';

const result = heuristicClassify('fix typo in readme');
// {
//   suggestedClass: 'SURFACE',
//   confidence: 'HIGH',
//   signals: ['Surface pattern: ...', 'Surface pattern: ...']
// }

const recommendation = determineRecommendation('CROSS_CUTTING', 'CLEAR', true);
// 'APPROVE_WITH_MITIGATIONS'
```

## API Reference

### `heuristicClassify(subject: string)`

Classifies a change description by matching against built-in pattern sets.

**Returns** `{ suggestedClass: ChangeClass, confidence: 'HIGH' | 'MEDIUM' | 'LOW', signals: string[] }`

| ChangeClass | Meaning | Example triggers |
|---|---|---|
| `SURFACE` | Cosmetic or documentation-only | readme, doc, typo, spelling, rename, `.md`/`.txt`/`.json` |
| `CROSS_CUTTING` | Multi-system, architectural, or a contract change | schema, API, migration, auth, infrastructure, integration; contract changes (below) |
| `LOCAL` | Single-module (default) | No strong pattern match detected |

Any cross-cutting or contract match wins over surface matches, so a change that matches a contract pattern is `CROSS_CUTTING`, not `SURFACE` or `LOCAL`. Contract patterns cover:

- JSON fields, keys, properties, schema and output (`JSON field`, `key in ... output`, with at most three words between `in` and `output`)
- `--format json` / `--json` and output format (`output format`, `machine-readable`)
- this program exiting with a code (`exit 2 instead of 1`, `exits non-zero`, `exits with code 1`, `return exit code 1`)
- an exit code or exit status followed by a number within four words (`exit status 2 on usage errors`, `the exit code is now 2`, `exit code for usage errors is 2, not 1`, `use exit code 2`, `exitCode = 2`, `exit code to 2`)
- one CLI flag renamed or removed without the word "flag": `--ci → --check` (also `->`, `=>`), `--ci is now --check`, and `rename`, `remove`, `delete` or `deprecate` followed by a `--flag` that ends the clause (`rename --ci`, `remove the --legacy.`)
- MCP tool output (`MCP ... response`)
- breaking-change markers: `type!:` on any line, so a squashed body counts (`feat!:`, `feat(cli)!:`, `feat(a)(b)!:`, `feat(cli) !:`, `[skip ci] feat!:`, `* feat!:`), and a `BREAKING CHANGE:`, `BREAKING CHANGES:` or `BREAKING-CHANGE:` footer, uppercase at the start of a line, indentation allowed (pass the commit body to have it seen; "no breaking changes" in prose does not count)
- a rename, remove, drop, delete, deprecate, replace, change, restructure or reshape verb on the same line as (`\n`, `\r`, U+2028 and U+2029 end a line), and at most six words before or after, one of: `JSON` as a head noun (`rename verdict to status in evidence JSON`, `evidence JSON drops verdict`) or a `JSON report`, `payload`, `response`, `document`, `object` or `body`; an exit, status or return code (`renaming exit codes`); a CLI flag named as a flag or option (`--json flag`, `json flag`, `option --config`, `CLI option`, `--ci to --check`); a subcommand; an MCP tool (`MCP tool`, `MCP charter_context tool`, or `tool` in a commit scoped `(mcp)`); an exported or public symbol (`exported type`, `public function`); an output field; or an API response body, payload or shape. These signals are labelled `breaking verb + <noun>`.

A noun that modifies the next word is not the thing changed: `JSON parser`, `json variable`, `subcommand helper` and `MCP tool calls` do not match, nor do `package.json`, `parseJson`, `JSON.parse`, `non-exported` or `exported CSV`, so a plain rename (`rename local variable`) is still `SURFACE`. Config and cache files named in words (`tsconfig json`, `turbo json`, `package json`, `cache JSON` and similar) are not JSON output. A bare `--flag` after `drop`, or followed by more words (`drop --frozen-lockfile`, `remove --frozen-lockfile from install`), is a build or CI argument, not a CLI contract. An exit, status or response code, or a response, named without a change verb (`handle non-zero exit code from git`, `handle malformed JSON responses`) is read as something this program reads, not something it returns. An exit-code match is skipped when another program is named right before it (`git exits 128`, `when git push exits 1`, `npm's exit code`) or right after it (`exit code of git 2.45`, `status codes from the GitHub API`, `exit 128 (git ls-tree …)`); the programs are git, npm, npx, pnpm, yarn, node, deno, bun, gh, GitHub, GitLab, docker, podman, curl, wget, tsc, eslint, prettier, vitest, jest, bash, zsh, pwsh, PowerShell, python, pip, cargo, ssh, kubectl, terraform, wrangler, a subprocess or a child or spawned process, and after `of` or `from` also anything ending in `API`. Commits typed `docs`, `test`, `tests`, `style`, `ci`, `chore(deps)`, `chore(deps-dev)`, `build(deps)` or `build(deps-dev)` are not raised by contract patterns unless a line carries `!:` or a `BREAKING CHANGE:` footer; when that leaves the result `SURFACE` or `LOCAL`, `signals` says the patterns were skipped (`Contract patterns skipped: a chore(deps-dev) commit does not change behaviour`). Each contract match is reported in `signals` as `Contract pattern: <label>`. Matching is linear in the input length (a 65,536-character body takes a few milliseconds).

Known misses: a field or key renamed without naming JSON or output (`rename verdict field to status`), more than three words between `in` and `output` (`key in the adf evidence xyz output`), `process.exit(2)`, a number more than four words after `exit code` (`exit code for usage errors in the classify command is 2`), an MCP tool not called one outside an `(mcp)` scope (`rename charter_context tool`), a verb more than six words from its noun or on another line, JSONL and JSON5, `Revert "feat!: …"` and a bare `BREAKING:` prefix. Known false hits: a bare flag removal that ends the subject (`chore: remove --frozen-lockfile`), JSON as a format being replaced (`replace JSON with YAML for internal cache`), exit codes described rather than changed (`feat: document exit codes 0, 1 and 2`, unless typed `docs:`), any mention of `--json` or `--format json`, and a change to how a response is parsed (`fix: change how we parse the response body`). An exit code of this program next to one of the program names above is also skipped (`fix: node exits 1 when charter throws` stays `LOCAL`).

Passing a whole commit body is noisier than passing the subject: bodies explain changes in terms of exit codes, JSON keys and flags, so more of them come out `CROSS_CUTTING`. Classify the subject unless you want a `BREAKING CHANGE:` footer or a squashed `type!:` line read.

Confidence is `HIGH` when two or more independent cross-cutting or contract signals match. Signals for the same concept (two JSON-output patterns) or that matched overlapping text (`--json` and the flag rule in `remove the --json flag`, or `schema` and the JSON pattern in `JSON schema`) count once; a verb-plus-noun signal covers only the noun, so `remove auth and database fields from evidence JSON` keeps `auth` and `database` apart. It is never lower than the cross-cutting patterns alone give (`HIGH` for two of them). For `SURFACE`, it is `HIGH` for two or more surface patterns. `MEDIUM` for one, `LOW` when defaulting to `LOCAL`.

### `determineRecommendation(changeClass, governanceStatus, mitigationsRequired)`

Returns `APPROVE`, `APPROVE_WITH_MITIGATIONS`, `REJECT`, or `ESCALATE` based on classification context.

### `formatChangeClassification(classification: ChangeClassification)`

Renders a full classification as human-readable Markdown.

## Requirements

- Node >= 18
- Peer dependency: `@stackbilt/types`

## License

Apache-2.0

## Links

- [Repository](https://github.com/Stackbilt-dev/charter)
- [Issues](https://github.com/Stackbilt-dev/charter/issues)
