import assert from "node:assert/strict";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { diagnoseCase } from "../dist/index.js";

/**
 * Differential testing against Ajv (dev-only oracle, never shipped).
 * The corpus is LLM-output-shaped schemas. Known intentional divergences
 * are listed explicitly; anything else failing here is a bug to investigate.
 */

const corpus = [
  [{ type: "object", required: ["name"], properties: { name: { type: "string" } }, additionalProperties: false }, { name: "Ada" }],
  [{ type: "object", required: ["name"], properties: { name: { type: "string" } }, additionalProperties: false }, { name: 3, extra: 1 }],
  [{ type: "array", items: { type: "integer" }, minItems: 1 }, [1, 2, "3"]],
  [{ type: "string", format: "email" }, "ada@example.com"],
  [{ type: "string", format: "email" }, "not-an-email"],
  [{ type: "string", pattern: "^[A-Z]{3}-\\d+$" }, "abc-123"],
  [{ enum: ["admin", "member", null] }, null],
  [{ type: "object", patternProperties: { "^x-": { type: "string" } }, additionalProperties: false }, { "x-trace": "1", other: 2 }],
  [{ anyOf: [{ type: "string" }, { type: "array", items: { type: "number" } }] }, [1, "2"]],
  [{ oneOf: [{ type: "number" }, { minimum: 0 }] }, 5],
  [{ type: "object", dependentRequired: { card: ["billingZip"] } }, { card: "4242" }],
  [{ type: "number", exclusiveMinimum: 0, multipleOf: 0.5 }, 1.3],
  [{ $defs: { pos: { type: "integer", minimum: 1 } }, type: "object", properties: { count: { $ref: "#/$defs/pos" } } }, { count: 0 }],
  [{ type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false }, ["a", 1, true]],
  [{ if: { properties: { kind: { const: "a" } }, required: ["kind"] }, then: { required: ["aField"] } }, { kind: "a" }],
  [{ type: "object", properties: { tags: { type: "array", uniqueItems: true } } }, { tags: ["x", "x"] }],
];

test("verdicts agree with Ajv on the LLM-shaped corpus", () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const [schema, value] of corpus) {
    const ajvValid = ajv.compile(schema)(value);
    const report = diagnoseCase({
      payloadValue: value,
      schema,
      completionState: "complete",
      provenance: { source: "differential-test" },
    });
    const ourValid = report.status === "pass";
    assert.equal(
      ourValid,
      ajvValid,
      `verdict mismatch for schema ${JSON.stringify(schema)} value ${JSON.stringify(value)}: ours=${ourValid} ajv=${ajvValid} codes=${report.diagnostics.map((d) => d.code)}`,
    );
  }
});
