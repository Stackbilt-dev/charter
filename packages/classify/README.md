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
- exit and status codes (`exit code`, `exitCode`, `exit 2 instead of 1`, `exits non-zero`, `status code`)
- MCP tool output (`MCP ... response`)
- breaking-change markers: `type!:` / `type(scope)!:` at the start of the text, and a `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer, uppercase at the start of a line (pass the commit body to have the footer seen; "no breaking changes" in prose does not count)
- a rename, removal or change verb on the same line as, and at most six words from, one of: `JSON` as a head noun (`rename verdict to status in evidence JSON`, `evidence JSON: drop verdict`), a CLI flag named as a flag or option (`--json flag`, `option --config`, `CLI option`, `--ci to --check`), a subcommand, an MCP tool, an exported or public symbol, an output field, or an API response body, payload or shape

`json` does not match inside `package.json`, `parseJson`, `--json` or `JSON.parse`, or as a modifier of an implementation noun (`JSON parser`, `json variable`), so a plain rename (`rename local variable`) is still `SURFACE`. A bare `--flag` (`drop --frozen-lockfile`) is a build or CI argument, not a CLI contract, and a response named without a change verb (`handle malformed JSON responses`) is read as parsing someone else's response. Each contract match is reported in `signals` as `Contract pattern: <label>`. Every pattern is linear in the input length, so commit bodies are safe to pass.

Confidence is `HIGH` when two or more independent cross-cutting or contract signals match (contract patterns that describe the same concept, such as two JSON-output patterns, count once; for `SURFACE`, two or more surface patterns), `MEDIUM` for one, `LOW` when defaulting to `LOCAL`.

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
