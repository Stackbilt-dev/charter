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

- JSON fields, keys, properties and output (`rename verdict to status in evidence JSON`, `JSON field`, `key in ... output`)
- `--format json` / `--json` and output format (`output format`, `machine-readable`)
- exit and status codes (`exit code`, `exitCode`, `exit 2 instead of 1`, `exits non-zero`, `status code`)
- a rename, removal or change of a CLI flag (`--ci`, `CLI option`), subcommand, MCP tool, exported or public symbol, or output field
- API and MCP response shapes (`response payload`, `MCP ... response`)
- breaking-change markers: `type!:` / `type(scope)!:` and `BREAKING CHANGE` / `BREAKING-CHANGE` (pass the commit body to have the footer seen)

`json` counts only as a word of its own, so `package.json`, `parseJson`, `JSON parser` and `JSON.parse` do not match, and a plain rename (`rename local variable`) is still `SURFACE`. Each contract match is reported in `signals` as `Contract pattern: <label>`.

Confidence is `HIGH` when two or more cross-cutting or contract patterns match (or, for `SURFACE`, two or more surface patterns), `MEDIUM` for one, `LOW` when defaulting to `LOCAL`.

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
