import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnoseCase } from "../dist/index.js";

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "age", "role"],
  properties: {
    name: { type: "string" },
    age: { type: "integer" },
    role: { enum: ["admin", "member"] },
    nickname: { type: "string" },
  },
};

function run(payloadText, repair, extra = {}) {
  return diagnoseCase(
    { payloadText, schema, completionState: "complete", provenance: { source: "test" }, ...extra },
    { repair },
  );
}

test("check mode never repairs syntax", () => {
  const report = run('{"name":"Ada","age":36,"role":"admin",}', "none");
  assert.equal(report.status, "fail");
  assert.equal(report.repairedValue, undefined);
});

test("syntax repair fixes trailing comma, single quotes, unquoted keys, comments", () => {
  const report = run("{name: 'Ada', /* note */ age: 36, role: 'admin',}", "syntax");
  assert.equal(report.status, "fail"); // original output was invalid
  assert.equal(report.repairedStatus, "pass");
  assert.deepEqual({ ...report.repairedValue }, { name: "Ada", age: 36, role: "admin" });
  const rules = report.repairs.map((r) => r.ruleId);
  for (const rule of ["REPAIR_TRAILING_COMMA", "REPAIR_SINGLE_QUOTES", "REPAIR_UNQUOTED_KEY", "REPAIR_REMOVE_COMMENT"]) {
    assert.ok(rules.includes(rule), rule);
  }
});

test("syntax repair does not rewrite string contents", () => {
  const report = run('{"name":"a, } // not a comment","age":36,"role":"admin",}', "syntax");
  assert.equal(report.repairedStatus, "pass");
  assert.equal(report.repairedValue.name, "a, } // not a comment");
});

test("python literals and NaN become JSON values", () => {
  const report = diagnoseCase(
    { payloadText: '{"ok": True, "score": NaN, "missing": None}', completionState: "complete", provenance: { source: "t" } },
    { repair: "syntax" },
  );
  assert.deepEqual({ ...report.repairedValue }, { ok: true, score: null, missing: null });
});

test("semantic repair coerces, fixes enum case, drops extras, removes null optional", () => {
  const report = run(
    '{"name":"Ada","age":"36","role":"Admin","nickname":null,"confidence":0.9}',
    "semantic",
  );
  assert.equal(report.repairedStatus, "pass");
  assert.deepEqual({ ...report.repairedValue }, { name: "Ada", age: 36, role: "admin" });
  const rules = report.repairs.map((r) => r.ruleId);
  for (const rule of ["REPAIR_COERCE_NUMBER", "REPAIR_ENUM_CASE", "REPAIR_DROP_ADDITIONAL_PROPERTY", "REPAIR_REMOVE_NULL_OPTIONAL"]) {
    assert.ok(rules.includes(rule), rule);
  }
});

test("semantic repair never invents a missing required value", () => {
  const report = run('{"name":"Ada","role":"admin"}', "semantic");
  assert.equal(report.repairedStatus, "fail");
  assert.ok(report.repairedDiagnostics.some((d) => d.code === "SCHEMA_REQUIRED"));
  assert.equal("age" in report.repairedValue, false);
});

test("ambiguous enum case is left alone", () => {
  const report = diagnoseCase(
    { payloadText: '{"role":"ADMIN"}', schema: { type: "object", properties: { role: { enum: ["admin", "Admin"] } } }, completionState: "complete", provenance: { source: "t" } },
    { repair: "semantic" },
  );
  assert.equal(report.repairedValue.role, "ADMIN");
  assert.equal(report.repairedStatus, "fail");
});

test("double-encoded arguments unwrap at semantic level only", () => {
  const payload = JSON.stringify({ arguments: JSON.stringify({ name: "Ada", age: 36, role: "admin" }) });
  const argsSchema = { type: "object", properties: { arguments: schema } };
  assert.equal(diagnoseCase({ payloadText: payload, schema: argsSchema, completionState: "complete", provenance: { source: "t" } }, { repair: "syntax" }).repairedStatus, "fail");
  const report = diagnoseCase({ payloadText: payload, schema: argsSchema, completionState: "complete", provenance: { source: "t" } }, { repair: "semantic" });
  assert.equal(report.repairedStatus, "pass");
  assert.ok(report.repairs.some((r) => r.ruleId === "REPAIR_UNWRAP_DOUBLE_ENCODED"));
});

test("truncated output is never auto-closed", () => {
  const report = run('{"name":"Ada","age":36,"role":"adm', "semantic", { completionState: "truncated" });
  assert.equal(report.repairedStatus, undefined);
  assert.ok(report.diagnostics.some((d) => d.code === "LLM_OUTPUT_TRUNCATED"));
});
