# llm-output-doctor

[简体中文](README.zh-CN.md)

Diagnose, safely repair, and validate LLM structured JSON outputs against JSON Schema — locally, in CI, and without an API key.

> Status: v0.2.0, published on npm. Four commands — `check`, `repair`, `repair-prompt`, `compat`. The design and roadmap live in [docs/design.md](docs/design.md).

`llm-output-doctor` is not another JSON validator and not a generation-time retry framework. It is a local-first diagnostic tool for outputs you already have: it explains why an output is unusable, which layer failed, what can be safely repaired, and what must be fixed in the prompt/schema or re-asked — with machine-readable, auditable reports.

If you are building a brand-new single-provider online app, native structured outputs plus Zod/Pydantic validation is probably enough. This tool is for existing logs, multiple providers or local models, CI gates, and data you do not want to upload.

## Install

```bash
npx llm-output-doctor check output.txt --schema schema.json
# or
npm install -g llm-output-doctor
```

## Try it locally

```bash
npm install
npm run build
node dist/cli.js check examples/valid.txt --schema examples/schema.json
node dist/cli.js check examples/fenced.txt --schema examples/schema.json
node dist/cli.js check examples/broken.txt --schema examples/schema.json
node dist/cli.js check examples/logs.jsonl --schema examples/schema.json --input-field output
cat examples/valid.txt | node dist/cli.js check - --schema examples/schema.json --format json
```

Try the [browser demo](https://jiajia82427.github.io/llm-output-doctor/) — it runs entirely client-side. See [examples/cases.json](examples/cases.json) for 18 realistic failure cases (fences, truncation, refusals, hallucinated fields, double-encoded tool arguments, and more), each verified in CI.

## What it checks today

- Raw JSON, Markdown-fenced JSON, and a single JSON value embedded in prose
- Ambiguous multiple JSON candidates (reported, never guessed)
- Syntax errors with line/column, duplicate keys, trailing commas
- Full JSON Schema validation (2020-12 primary; 2019-09, draft-07, draft-04 via `$schema`) through an interpretive, no-eval engine — see [docs/validator.md](docs/validator.md) for the selection spike
- Unsupported constructs (`$vocabulary`, unknown keywords, unasserted formats) fail closed with a diagnostic instead of being silently ignored
- JSONL batches with per-record isolation, finish/stop-reason awareness, and failure-code aggregation
- Text, JSON, Markdown, and GitHub Actions annotation reports
- Stable exit codes: `0` pass, `1` validation failed, `2` usage/schema error, `4` I/O error

## Repair levels

`check` never modifies anything. `repair` is explicit and tiered:

- `--level syntax`: deterministic text fixes only — trailing commas, comments, single-quoted strings, unquoted keys, Python literals (`True`/`False`/`None`), `NaN`/`Infinity` → `null`.
- `--level semantic`: syntax plus schema-grounded changes — stringified number/boolean coercion, unique enum case fix, dropping fields the schema forbids, removing null from optional properties, unwrapping double-encoded JSON.

Every repair is recorded with its rule id and path. Missing required values are never invented, ambiguous enum matches are left alone, and truncated output is never auto-closed. `repair` exits 0 only when the repaired value passes validation.

```bash
llm-output-doctor repair output.txt --schema schema.json --level semantic
```

## Retry prompts

Some failures cannot be repaired safely — a missing required value, an ambiguous enum, truncated or refused output. For those, `repair-prompt` turns the diagnostics into a copyable retry prompt to paste back to the model. The tool itself never calls a model and never runs a retry loop:

```bash
llm-output-doctor repair-prompt output.txt --schema schema.json
llm-output-doctor repair-prompt output.txt --schema schema.json --lang zh
llm-output-doctor repair-prompt logs.jsonl --schema schema.json --input-field output --case 3
```

By default the prompt contains only paths plus expected/actual summaries — neither the schema nor the original output is echoed (`--include-schema` / `--include-output` embed them on request). Truncated and refused outputs get dedicated wording instead of fake field errors. Output is empty with exit code 0 when the output already passes; a generated prompt exits 1. The library API is `buildRepairPrompt(report, options?)`, and the browser demo has a matching tab.

## Cross-provider schema compatibility

The same valid JSON Schema behaves differently per provider: OpenAI strict rejects optional properties, Anthropic rejects numeric bounds but silently does not enforce `minLength`, Gemini ignores unsupported keywords entirely. `compat` reports, per provider, what will be rejected and what will be accepted but not enforced:

```bash
llm-output-doctor compat schema.json   # openai-strict, anthropic-strict, gemini, mcp
```

Rules are verified against official provider documentation; see [docs/providers.md](docs/providers.md) for sources and the verification date.

## Use it from an AI agent

An example agent skill lives at [skills/llm-output-doctor/SKILL.md](skills/llm-output-doctor/SKILL.md). Copy it into your agent's skills directory and the agent will know when to call this tool, how to read its exit codes, and which repairs it must never improvise — no invented required values, no auto-closing truncated output, and no embedding the original output in a retry prompt unless you ask.

## Safety promises

- No model calls, no uploads, no telemetry, no API key, no network requests
- Input files are never modified; repairs are reported, not silently applied to your data
- External `$ref` values are never fetched
- JSON reports omit parsed values by default so they are safer to share
- Resource limits on payload size, nesting depth, and diagnostic count

## Roadmap

- v0.1: core diagnosis, CLI, JSONL batches, CI reports, browser demo
- v0.2 (released): provider profiles (OpenAI strict, Anthropic strict, Gemini, MCP), schema compatibility check, repair prompts
- Next: baseline drift diff, tool-call mode, schema conversion
- Later: OpenAPI and OpenTelemetry adapters, streaming partial-JSON diagnosis, declarative business rules

See [docs/design.md](docs/design.md) for the full research, architecture, threat model, and acceptance criteria.

## Development

```bash
npm install
npm test
```

## Contributing

The most valuable contribution is a redacted failing sample: raw model output with secrets removed, the schema if relevant, the expected diagnosis, and whether a repair is safe. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
