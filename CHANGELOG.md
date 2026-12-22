# Changelog

All notable changes to this project will be documented here. The format follows Keep a Changelog, and the project uses Semantic Versioning. While in `0.x`, public contracts may still change with migration notes.

## [Unreleased]

### Added

- Browser demo gained a Schema compat tab: paste a schema and see per-provider compatibility (OpenAI strict, Anthropic strict, Gemini, MCP) without leaving the page.

### Added

- Adversarial hardening: schema patterns vulnerable to catastrophic backtracking (ReDoS) are refused with SCHEMA_PATTERN_UNSAFE instead of being executed; compat and semantic repair gained depth guards. New adversarial test suite covers ReDoS, deep nesting, prototype pollution, oversized payloads, diagnostic caps, annotation injection, and external $ref.

- Cross-provider schema compatibility: `compat` command checking a schema against openai-strict, anthropic-strict, gemini, and mcp profiles, distinguishing rejected keywords from accepted-but-not-enforced ones. Rules verified against official docs on 2026-12-22 (docs/providers.md).

- Tiered repair: `repair` CLI command and `repair` diagnose option with `syntax` (deterministic text fixes) and `semantic` (schema-grounded) levels; every repair recorded, invented content never produced. Demo gained a repair-level selector.

- Browser demo (docs/index.html) sharing the same core and failure-case corpus; runs entirely client-side.

- Failure-case corpus in examples/cases.json (18 cases) verified by tests/corpus.test.mjs; doubles as the browser demo corpus.

- Full JSON Schema validation via @cfworker/json-schema behind the replaceable validator interface, with fail-closed schema linting, diagnostic mapping, and Ajv differential tests (see docs/validator.md). Replaces the temporary subset validator.

- Initial repository skeleton: core extraction/parsing/diagnosis, scoped JSON Schema subset validator behind a replaceable interface, CLI `check` command, JSONL batch mode, text/JSON/Markdown/GitHub reports, examples, and bilingual README.
