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

Any cross-cutting or contract match wins over surface matches, so a contract change is never `SURFACE` or `LOCAL`. Contract patterns cover:

- JSON fields, keys, properties, schema and output (`JSON field`, `key in ... output`)
- `--format json` / `--json` and output format (`output format`, `machine-readable`)
- this program exiting with a code (`exit 2 instead of 1`, `exits non-zero`, `exits with code 1`, `return exit code 1`, `exitCode to 2`, `exit code 2 instead of 1`)
- MCP tool output (`MCP ... response`)
- breaking-change markers: `type!:` / `type(scope)!:` at the start of the text, and a `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer, uppercase at the start of a line (pass the commit body to have the footer seen; "no breaking changes" in prose does not count)
- a rename, removal or change verb on the same line as (`\n`, `\r`, U+2028 and U+2029 end a line), and at most six words before or after, one of: `JSON` as a head noun (`rename verdict to status in evidence JSON`, `evidence JSON drops verdict`), an exit, status or return code (`renaming exit codes`), a CLI flag named as a flag or option (`--json flag`, `option --config`, `CLI option`, `--ci to --check`), a subcommand, an MCP tool, an exported or public symbol (`exported type`, `public function`), an output field, or an API response body, payload or shape

A noun that modifies the next word is not the thing changed: `JSON parser`, `json variable`, `subcommand helper` and `MCP tool calls` do not match, nor do `package.json`, `parseJson`, `JSON.parse`, `non-exported` or `exported CSV`, so a plain rename (`rename local variable`) is still `SURFACE`. A bare `--flag` (`drop --frozen-lockfile`) is a build or CI argument, not a CLI contract. An exit, status or response code, or a response, named without a change verb (`handle non-zero exit code from git`, `handle malformed JSON responses`) is read as something this program reads, not something it returns. Commits typed `docs`, `test`, `tests`, `style`, `ci`, `chore(deps)` or `build(deps)` are not raised by contract patterns unless they carry `!` or a `BREAKING CHANGE:` footer; `signals` then says the patterns were skipped. Each contract match is reported in `signals` as `Contract pattern: <label>`. Matching is linear in the input length (a 65,536-character body takes a few milliseconds).

Passing a whole commit body is noisier than passing the subject: bodies explain changes in terms of exit codes, JSON keys and flags, so more of them come out `CROSS_CUTTING`. Classify the subject unless you want a `BREAKING CHANGE:` footer read.

Confidence is `HIGH` when two or more independent cross-cutting or contract signals match. Signals for the same concept (two JSON-output patterns) or that matched overlapping text (`--json` and the flag rule in `remove the --json flag`, or `schema` and the JSON pattern in `JSON schema`) count once. For `SURFACE`, it is `HIGH` for two or more surface patterns. `MEDIUM` for one, `LOW` when defaulting to `LOCAL`.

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
