# Changelog

All notable changes to this project will be documented here. The format follows Keep a Changelog, and the project uses Semantic Versioning. While in `0.x`, public contracts may still change with migration notes.

## [Unreleased]

### Changed

- Upgraded @cfworker/json-schema to 4.2.0; `$dynamicRef`/`$dynamicAnchor` (draft 2020-12) are now validated instead of failing closed.

## [0.2.0] - 2026-12-25

### Added

- `repair-prompt` command and `buildRepairPrompt` library API: turn a case report's diagnostics into a copyable retry prompt (English/Chinese) for failures that cannot be repaired safely. The tool never calls a model; by default the prompt echoes neither the schema nor the original output (`--include-schema` / `--include-output` opt in), truncated/refused outputs get dedicated wording, and a passing output yields an empty prompt with exit code 0. Browser demo gained a matching "Repair prompt / 重试提示" tab.

- Browser demo gained a Schema compat tab: paste a schema and see per-provider compatibility (OpenAI strict, Anthropic strict, Gemini, MCP) without leaving the page.

## [0.1.0] - 2026-12-22

### Added

- Adversarial hardening: schema patterns vulnerable to catastrophic backtracking (ReDoS) are refused with SCHEMA_PATTERN_UNSAFE instead of being executed; compat and semantic repair gained depth guards. New adversarial test suite covers ReDoS, deep nesting, prototype pollution, oversized payloads, diagnostic caps, annotation injection, and external $ref.

- Cross-provider schema compatibility: `compat` command checking a schema against openai-strict, anthropic-strict, gemini, and mcp profiles, distinguishing rejected keywords from accepted-but-not-enforced ones. Rules verified against official docs on 2026-12-22 (docs/providers.md).

- Tiered repair: `repair` CLI command and `repair` diagnose option with `syntax` (deterministic text fixes) and `semantic` (schema-grounded) levels; every repair recorded, invented content never produced. Demo gained a repair-level selector.

- Browser demo (docs/index.html) sharing the same core and failure-case corpus; runs entirely client-side.

- Failure-case corpus in examples/cases.json (18 cases) verified by tests/corpus.test.mjs; doubles as the browser demo corpus.

- Full JSON Schema validation via @cfworker/json-schema behind the replaceable validator interface, with fail-closed schema linting, diagnostic mapping, and Ajv differential tests (see docs/validator.md). Replaces the temporary subset validator.

- Initial repository skeleton: core extraction/parsing/diagnosis, scoped JSON Schema subset validator behind a replaceable interface, CLI `check` command, JSONL batch mode, text/JSON/Markdown/GitHub reports, examples, and bilingual README.
