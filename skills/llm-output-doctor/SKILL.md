---
name: llm-output-doctor
description: Diagnose, safely repair, and validate LLM structured JSON outputs against JSON Schema, locally and without an API key. Use when model output is malformed JSON, fails schema validation, needs a retry prompt, or when checking whether a JSON Schema behaves the same across OpenAI, Anthropic, Gemini, or MCP.
---

# llm-output-doctor

Use this tool for outputs you already have: logs, saved model responses,
JSONL batches, or a failing structured-output case in CI. It makes no
model calls, uploads nothing, and needs no API key.

## Diagnose first (never modifies anything)

```bash
npx llm-output-doctor check output.txt --schema schema.json --format json
npx llm-output-doctor check logs.jsonl --schema schema.json --input-field output --format json
```

Read the JSON report's `summary.byCode` and each case's `diagnostics`
(`code`, `path`, `expected`, `actual`, `repairSafety`) before proposing
any fix. Report the failing paths and codes; do not guess a cause the
diagnostics do not support.

Exit codes: `0` all passed, `1` validation failed, `2` usage/schema
error, `4` I/O error. Treat `2` and `4` as setup problems to fix,
not as model-output failures.

## Repair only when asked, and only as far as asked

```bash
# Deterministic text fixes only (trailing commas, single quotes, …)
npx llm-output-doctor repair output.txt --schema schema.json --level syntax

# Syntax plus schema-grounded changes (stringified numbers, enum case, …)
npx llm-output-doctor repair output.txt --schema schema.json --level semantic
```

- Default to `--level syntax`; use `semantic` only when the user agrees
  to schema-grounded changes.
- Never invent missing required values, never auto-close truncated
  output, and never resolve an ambiguous enum by guessing. The tool
  already refuses these; do not work around it by hand-editing.
- Repaired JSON goes to stdout and the report summary to stderr.
  Show the user what changed before writing it anywhere.

## When repair is not safe, generate a retry prompt

```bash
npx llm-output-doctor repair-prompt output.txt --schema schema.json
npx llm-output-doctor repair-prompt output.txt --schema schema.json --lang zh
```

By default the prompt contains neither the schema nor the original
output. Do not add `--include-output` unless the user explicitly wants
the original output embedded — it can leak whatever the model produced.
Empty output with exit code `0` means the output already passes.

## Check cross-provider schema behaviour

```bash
npx llm-output-doctor compat schema.json
npx llm-output-doctor compat schema.json --provider openai-strict --format json
```

Use this before shipping one schema to multiple providers: the same
valid JSON Schema can be rejected by one provider and silently
under-enforced by another. Report both kinds of finding separately —
"rejected" and "accepted but not enforced" need different fixes.

## Boundaries

- Do not upload the user's outputs or schemas anywhere to "check" them;
  this tool runs locally for a reason.
- Do not present a repaired value as the model's original output.
- If diagnostics are inconclusive or a construct is unsupported, say so
  plainly instead of declaring the output valid.
```
