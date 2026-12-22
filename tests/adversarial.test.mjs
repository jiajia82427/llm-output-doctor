import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCompat, diagnoseCase, renderGithub, buildReport } from "../dist/index.js";

function run(payloadText, schema, options) {
  return diagnoseCase(
    { payloadText, schema, completionState: "complete", provenance: { source: "adversarial" } },
    options,
  );
}

test("ReDoS pattern in schema is refused, not executed", () => {
  const started = Date.now();
  const report = run(
    JSON.stringify({ s: "a".repeat(40) + "!" }),
    { type: "object", properties: { s: { type: "string", pattern: "^(a+)+$" } } },
  );
  assert.ok(Date.now() - started < 2000, "must not hang");
  assert.equal(report.status, "fail");
  assert.ok(report.diagnostics.some((d) => d.code === "SCHEMA_PATTERN_UNSAFE"));
});

test("overlapping alternation and backreference patterns are refused", () => {
  for (const pattern of ["^(a|aa)+$", "^(\\w+) \\1$"]) {
    const report = run('{"s":"aaaa"}', { type: "object", properties: { s: { type: "string", pattern } } });
    assert.ok(report.diagnostics.some((d) => d.code === "SCHEMA_PATTERN_UNSAFE"), pattern);
  }
});

test("ordinary patterns still validate", () => {
  const schema = { type: "object", properties: { s: { type: "string", pattern: "^[A-Z]{3}-\\d{4}$" } } };
  assert.equal(run('{"s":"ABC-1234"}', schema).status, "pass");
  assert.equal(run('{"s":"abc"}', schema).status, "fail");
});

test("deeply nested value and schema hit resource limits, not the stack", () => {
  const deep = (n) => { let v = 1; for (let i = 0; i < n; i++) v = { a: v }; return v; };
  const deepSchema = (n) => { let s = { type: "integer" }; for (let i = 0; i < n; i++) s = { type: "object", properties: { a: s } }; return s; };
  const byValue = diagnoseCase(
    { payloadValue: deep(5000), schema: { type: "object" }, completionState: "complete", provenance: { source: "t" } },
  );
  assert.ok(byValue.diagnostics.some((d) => d.code === "RESOURCE_LIMIT"));
  const bySchema = run('{"a":1}', deepSchema(5000));
  assert.ok(bySchema.diagnostics.some((d) => d.code === "RESOURCE_LIMIT"));
  const compat = checkCompat(deepSchema(5000), "openai-strict");
  assert.equal(compat.status, "incompatible");
});

test("prototype pollution keys are inert data", () => {
  const report = run('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}}', { type: "object" });
  assert.equal(report.status, "pass");
  assert.equal({}.polluted, undefined);
});

test("oversized payload is inconclusive, not parsed", () => {
  const report = run("{" + " ".repeat(11 * 1024 * 1024) + "}", undefined);
  assert.equal(report.status, "inconclusive");
  assert.ok(report.diagnostics.some((d) => d.code === "RESOURCE_LIMIT"));
});

test("diagnostics are capped", () => {
  const value = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ["k" + i, "x"]));
  const report = diagnoseCase(
    { payloadValue: value, schema: { type: "object", additionalProperties: { type: "integer" } }, completionState: "complete", provenance: { source: "t" } },
  );
  assert.ok(report.diagnostics.length <= 200);
});

test("control characters cannot break out of GitHub annotations", () => {
  const report = run('{"s":"x"}', {
    type: "object", additionalProperties: false, required: ["s"],
    properties: { s: { type: "string", enum: ["a\n::error::injected"] } },
  });
  const rendered = renderGithub(buildReport([report]));
  for (const line of rendered.split("\n")) {
    assert.ok(!line.startsWith("::error::injected"), line);
  }
});

test("external $ref is never fetched and fails closed", () => {
  const report = run('{"a":1}', { $ref: "https://example.invalid/schema.json" });
  assert.equal(report.status, "fail");
  assert.ok(report.diagnostics.some((d) => d.code === "SCHEMA_EXTERNAL_REF"));
});
