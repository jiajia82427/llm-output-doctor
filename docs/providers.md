# Provider schema compatibility

A schema can be valid JSON Schema and still fail — or silently lose
constraints — on a provider's structured-output implementation. The
`compat` command checks a schema against each provider profile and
distinguishes three outcomes per keyword:

- **rejected** — the provider returns an error for this schema;
- **not enforced / ignored** — the provider accepts the schema but the
  constraint does not hold for generated output (validate client-side);
- **compatible** — no documented restriction is violated.

```bash
llm-output-doctor compat schema.json                 # all providers
llm-output-doctor compat schema.json --provider openai-strict
llm-output-doctor compat schema.json --format json
```

Exit code is 1 when any checked profile is incompatible; warnings
(unenforced constraints) still exit 0 so CI can decide its own policy.

## Profiles and sources

Rules encode only restrictions verified against official documentation
on **2026-12-22**. Anything undocumented is reported as unverified
rather than guessed. Provider rules change; if you find a discrepancy,
please open an issue with a documentation link.

### openai-strict
OpenAI structured outputs / strict function calling.
Source: https://developers.openai.com/api/docs/guides/structured-outputs

- Root must be an object; `anyOf` at the root is rejected.
- Every object needs `additionalProperties: false`; every property
  must be in `required` (optional = required + nullable type).
- `allOf`, `not`, `if`/`then`/`else`, `dependentRequired`,
  `dependentSchemas` are rejected.
- Numeric bounds, `pattern`, `minLength`/`maxLength`,
  `minItems`/`maxItems` are enforced.
- Formats: date-time, time, date, duration, email, hostname, ipv4,
  ipv6, uuid (no `uri`).
- Limits: ≤10 nesting levels, ≤1,000 enum values per schema,
  ≤5,000 total properties.
- Recursive `$ref`/`$defs` supported.

### anthropic-strict
Claude structured outputs and strict tool use.
Sources: https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
and .../structured-outputs/later-models

- Every object needs `additionalProperties: false`; optional
  properties are allowed (models up to 5.5 cap optional parameters at
  24 per request across strict schemas).
- Numerical constraints (`minimum`, `maximum`, `exclusive*`,
  `multipleOf`) and `maxItems` are rejected with 400; `minItems` only
  0 or 1.
- `minLength`/`maxLength` are accepted but **not enforced**.
- `oneOf` and `not` are rejected; `anyOf` must not sit next to
  `type`/`properties`/`items`; `allOf` is supported with restrictions.
- External `$ref` and recursive `$defs` schemas are rejected.
- Enum/const values must be primitive.
- Formats: the OpenAI list plus `uri`.

### gemini
Gemini structured outputs (`responseJsonSchema`).
Source: https://ai.google.dev/gemini-api/docs/generate-content/structured-output

- Supported and enforced: types (incl. `["string","null"]`),
  `properties`/`required`/`additionalProperties`, `enum`,
  `minimum`/`maximum`, `items`/`prefixItems`/`minItems`/`maxItems`,
  `anyOf` (without sibling `type`), `$defs`/`$ref`.
- `oneOf` is treated as `anyOf` (exclusivity not enforced).
- `allOf` and `anyOf`/`oneOf` next to a sibling `type` are ignored.
- Unsupported keywords (`pattern`, `minLength`, `const`, `multipleOf`,
  `exclusiveMinimum`/`exclusiveMaximum`, `uniqueItems`, `contains`,
  `not`, `if`/`then`/`else`, `patternProperties`, `dependentRequired`,
  `minProperties`/`maxProperties`, …) are **ignored, not enforced** —
  per Google's general rule that unsupported properties are ignored.
- Only `date-time`, `date`, `time` formats are exemplified in the docs.

### mcp
Model Context Protocol tool `inputSchema` (spec 2025-11-25).
Sources: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
and https://modelcontextprotocol.io/specification/2025-11-25/basic#json-schema-usage

- MCP is protocol-level validation, not constrained decoding: no
  keyword subset. Default dialect is JSON Schema 2020-12.
- `inputSchema` must be a JSON Schema object describing tool
  arguments; in practice clients assume an object schema.
- Note: when a client forwards the schema to a model, that model's
  profile above applies on top.
