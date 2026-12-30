import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseCase, diagnoseCases, extractJson, parseJson } from "../dist/index.js";

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    name: { type: "string" },
    age: { type: "integer", minimum: 0 },
    role: { enum: ["admin", "member"] },
  },
  required: ["name", "age", "role"],
  additionalProperties: false,
};

function codes(report) {
  return report.diagnostics.map((d) => d.code);
}

test("valid bare JSON passes", () => {
  const report = diagnoseCase({
    payloadText: '{"name":"Ada","age":36,"role":"admin"}',
    schema,
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.equal(report.status, "pass");
  assert.deepEqual(codes(report), []);
});

test("fenced JSON is extracted with a warning and repair record", () => {
  const report = diagnoseCase({
    payloadText: "Here you go:\n```json\n{\"name\":\"Ada\",\"age\":36,\"role\":\"admin\"}\n```",
    schema,
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.equal(report.status, "pass");
  assert.ok(codes(report).includes("LLM_JSON_FENCED"));
  assert.equal(report.repairs[0].ruleId, "REPAIR_MARKDOWN_FENCE");
});

test("missing required, wrong type, enum, and additional property are diagnosed by path", () => {
  const report = diagnoseCase({
    payloadText: '{"name":"Ada","age":"36","role":"Admin","extra":true}',
    schema,
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.equal(report.status, "fail");
  const byCode = Object.fromEntries(report.diagnostics.map((d) => [d.code, d.path]));
  assert.equal(byCode.SCHEMA_TYPE, "/age");
  assert.equal(byCode.SCHEMA_ENUM, "/role");
  assert.equal(byCode.SCHEMA_ADDITIONAL_PROPERTY, "/extra");
});

test("duplicate keys are errors, not silently overwritten", () => {
  const parsed = parseJson('{"a":1,"a":2}', 100);
  assert.ok(parsed.diagnostics.some((d) => d.code === "LLM_JSON_DUPLICATE_KEY"));
});

test("trailing comma is diagnosed", () => {
  const parsed = parseJson('{"a":1,}', 100);
  assert.ok(parsed.diagnostics.some((d) => d.code === "LLM_JSON_TRAILING_COMMA"));
});

test("multiple JSON candidates are ambiguous", () => {
  const result = extractJson('{"a":1} and {"b":2}');
  assert.ok(result.diagnostics.some((d) => d.code === "LLM_JSON_AMBIGUOUS"));
  assert.equal(result.text, undefined);
});

test("unsupported schema keywords fail closed", () => {
  const report = diagnoseCase({
    payloadText: '{"name":"Ada","age":36,"role":"admin"}',
    schema: { ...schema, $vocabulary: { "https://example.com/vocab": true } },
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.ok(codes(report).includes("SCHEMA_UNSUPPORTED_FEATURE"));
  assert.equal(report.status, "fail");
});

test("external $ref is never fetched", () => {
  const report = diagnoseCase({
    payloadText: '{"name":"Ada"}',
    schema: { $ref: "https://example.com/schema.json" },
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.ok(codes(report).includes("SCHEMA_EXTERNAL_REF"));
});

test("batch report aggregates failure codes deterministically", () => {
  const report = diagnoseCases([
    { payloadText: '{"name":"Ada","age":36,"role":"admin"}', schema, completionState: "complete", provenance: { source: "test" } },
    { payloadText: "no json here", schema, completionState: "unknown", provenance: { source: "test" } },
  ]);
  assert.equal(report.reportVersion, 1);
  assert.equal(report.summary.passed, 1);
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.byCode.LLM_JSON_NOT_FOUND, 1);
});
