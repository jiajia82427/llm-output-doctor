import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCompat, checkCompatAll } from "../dist/index.js";

const strictFriendly = {
  type: "object",
  additionalProperties: false,
  required: ["name", "age"],
  properties: {
    name: { type: "string" },
    age: { type: "integer", minimum: 0 },
  },
};

test("numeric bounds: fine for OpenAI, rejected by Anthropic, ignored pieces on Gemini", () => {
  assert.equal(checkCompat(strictFriendly, "openai-strict").status, "compatible");
  const anthropic = checkCompat(strictFriendly, "anthropic-strict");
  assert.equal(anthropic.status, "incompatible");
  assert.ok(anthropic.diagnostics.some((d) => d.code === "COMPAT_KEYWORD_REJECTED" && d.path === "/properties/age"));
  assert.equal(checkCompat(strictFriendly, "gemini").status, "compatible");
  assert.equal(checkCompat(strictFriendly, "mcp").status, "compatible");
});

test("optional property breaks OpenAI strict but not others", () => {
  const schema = structuredClone(strictFriendly);
  schema.required = ["name"];
  const openai = checkCompat(schema, "openai-strict");
  assert.equal(openai.status, "incompatible");
  assert.ok(openai.diagnostics.some((d) => d.code === "COMPAT_OPTIONAL_PROPERTY"));
});

test("missing additionalProperties:false breaks both strict modes", () => {
  const schema = structuredClone(strictFriendly);
  delete schema.additionalProperties;
  delete schema.properties.age.minimum;
  for (const profile of ["openai-strict", "anthropic-strict"]) {
    const report = checkCompat(schema, profile);
    assert.equal(report.status, "incompatible", profile);
    assert.ok(report.diagnostics.some((d) => d.code === "COMPAT_ADDITIONAL_PROPERTIES"), profile);
  }
  assert.equal(checkCompat(schema, "gemini").status, "compatible");
});

test("pattern and minLength are silently unenforced on Gemini/Anthropic", () => {
  const schema = {
    type: "object", additionalProperties: false, required: ["code"],
    properties: { code: { type: "string", pattern: "^[A-Z]{3}$", minLength: 3 } },
  };
  const gemini = checkCompat(schema, "gemini");
  assert.equal(gemini.status, "compatible-with-warnings");
  assert.equal(gemini.diagnostics.filter((d) => d.code === "COMPAT_KEYWORD_IGNORED").length, 2);
  const anthropic = checkCompat(schema, "anthropic-strict");
  assert.equal(anthropic.status, "compatible-with-warnings");
  assert.ok(anthropic.diagnostics.some((d) => d.code === "COMPAT_KEYWORD_NOT_ENFORCED"));
  assert.equal(checkCompat(schema, "openai-strict").status, "compatible");
});

test("allOf rejected by OpenAI, ignored by Gemini, allowed by Anthropic", () => {
  const schema = {
    type: "object", additionalProperties: false, required: ["a"],
    properties: { a: { allOf: [{ type: "string" }] } },
  };
  assert.equal(checkCompat(schema, "openai-strict").status, "incompatible");
  assert.equal(checkCompat(schema, "gemini").status, "compatible-with-warnings");
  assert.equal(checkCompat(schema, "anthropic-strict").status, "compatible");
});

test("uri format unsupported on OpenAI, supported on Anthropic", () => {
  const schema = {
    type: "object", additionalProperties: false, required: ["url"],
    properties: { url: { type: "string", format: "uri" } },
  };
  assert.equal(checkCompat(schema, "openai-strict").status, "compatible-with-warnings");
  assert.equal(checkCompat(schema, "anthropic-strict").status, "compatible");
});

test("checkCompatAll covers all four profiles", () => {
  const reports = checkCompatAll(strictFriendly);
  assert.deepEqual(reports.map((r) => r.profile),
    ["openai-strict", "anthropic-strict", "gemini", "mcp"]);
});
