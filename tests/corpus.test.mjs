import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { diagnoseCase } from "../dist/index.js";

/**
 * The example corpus is executable documentation: every case in
 * examples/cases.json must produce its documented status and codes.
 * The same corpus powers the browser demo.
 */
const corpus = JSON.parse(
  readFileSync(new URL("../examples/cases.json", import.meta.url), "utf8"),
);

test("corpus has at least 12 cases with unique ids", () => {
  assert.ok(corpus.cases.length >= 12);
  assert.equal(new Set(corpus.cases.map((c) => c.id)).size, corpus.cases.length);
});

for (const item of corpus.cases) {
  test(`corpus case: ${item.id}`, () => {
    const report = diagnoseCase({
      id: item.id,
      payloadText: item.payload,
      schema: item.schema,
      completionState: item.completionState ?? "complete",
      provenance: { source: "examples/cases.json" },
    });
    assert.equal(report.status, item.expected.status, JSON.stringify(report.diagnostics));
    const codes = report.diagnostics.map((d) => d.code);
    for (const expected of item.expected.codes) {
      assert.ok(codes.includes(expected), `${item.id}: expected ${expected}, got ${codes.join(", ")}`);
    }
    if (item.expected.codes.length === 0) {
      assert.deepEqual(codes, []);
    }
  });
}
