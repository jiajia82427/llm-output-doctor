import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseCase } from "../dist/index.js";

function check(payloadText, schema) {
  return diagnoseCase({
    payloadText,
    schema,
    completionState: "complete",
    provenance: { source: "test" },
  });
}
const codes = (report) => report.diagnostics.map((d) => d.code);

test("format, pattern, and range violations are diagnosed", () => {
  const report = check('{"email":"nope","code":"xyz","score":150}', {
    type: "object",
    properties: {
      email: { type: "string", format: "email" },
      code: { type: "string", pattern: "^[0-9]+$" },
      score: { type: "number", maximum: 100 },
    },
  });
  assert.equal(report.status, "fail");
  const byPath = Object.fromEntries(report.diagnostics.map((d) => [d.path, d.code]));
  assert.equal(byPath["/email"], "SCHEMA_FORMAT");
  assert.equal(byPath["/code"], "SCHEMA_PATTERN");
  assert.equal(byPath["/score"], "SCHEMA_RANGE");
});

test("patternProperties and dependentRequired are really checked", () => {
  const report = check('{"x1":5,"a":1}', {
    type: "object",
    patternProperties: { "^x": { type: "string" } },
    dependentRequired: { a: ["b"] },
  });
  assert.equal(report.status, "fail");
  assert.ok(report.diagnostics.some((d) => d.code === "SCHEMA_TYPE" && d.path === "/x1"));
  assert.ok(report.diagnostics.some((d) => d.code === "SCHEMA_REQUIRED" && d.path === "/b"));
});

test("anyOf reports one summary, not branch noise", () => {
  const report = diagnoseCase({
    payloadValue: 5,
    schema: { anyOf: [{ type: "string" }, { type: "number", minimum: 10 }] },
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.deepEqual(codes(report), ["SCHEMA_ANY_OF"]);
});

test("additional property is reported once, at the property path", () => {
  const report = check('{"name":"Ada","extra":true}', {
    type: "object",
    properties: { name: { type: "string" } },
    additionalProperties: false,
  });
  const additional = report.diagnostics.filter((d) => d.code === "SCHEMA_ADDITIONAL_PROPERTY");
  assert.equal(additional.length, 1);
  assert.equal(additional[0].path, "/extra");
});

test("missing required property points at the missing field", () => {
  const report = check('{"name":"Ada"}', {
    type: "object",
    required: ["name", "age"],
  });
  const required = report.diagnostics.find((d) => d.code === "SCHEMA_REQUIRED");
  assert.equal(required.path, "/age");
});

test("unknown keywords and unasserted formats fail closed", () => {
  const typo = check('{"name":"Ada"}', { type: "object", proprties: {} });
  assert.ok(codes(typo).includes("SCHEMA_UNSUPPORTED_FEATURE"));
  const format = diagnoseCase({
    payloadValue: "x",
    schema: { type: "string", format: "idn-email" },
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.ok(codes(format).includes("SCHEMA_FEATURE_NOT_CHECKED"));
});

test("draft-07 schemas are honored via $schema", () => {
  const report = check('{"a":1}', {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    properties: { a: { type: "string" } },
  });
  assert.equal(report.status, "fail");
  assert.ok(codes(report).includes("SCHEMA_TYPE"));
});

test("deeply nested values hit the resource limit instead of crashing", () => {
  let value = {};
  let current = value;
  for (let i = 0; i < 300; i++) { current.a = {}; current = current.a; }
  const report = diagnoseCase({
    payloadValue: value,
    schema: { type: "object" },
    completionState: "complete",
    provenance: { source: "test" },
  });
  assert.ok(codes(report).includes("RESOURCE_LIMIT"));
});

test("$dynamicRef/$dynamicAnchor recursive schema is validated", () => {
  const dynSchema = {
    $id: "https://example.com/root",
    $defs: { node: { $id: "node", $dynamicAnchor: "node", type: "object",
      properties: { value: { type: "number" }, next: { $dynamicRef: "#node" } },
      required: ["value"], additionalProperties: false } },
    $ref: "#/$defs/node",
  };
  const ok = diagnoseCase({ payloadText: '{"value":1,"next":{"value":2}}', schema: dynSchema, completionState: "complete", provenance: { source: "test" } });
  assert.equal(ok.status, "pass");
  const bad = diagnoseCase({ payloadText: '{"value":1,"next":{"value":"x"}}', schema: dynSchema, completionState: "complete", provenance: { source: "test" } });
  assert.equal(bad.status, "fail");
  assert.ok(bad.diagnostics.some((d) => d.path === "/next/value"));
});
