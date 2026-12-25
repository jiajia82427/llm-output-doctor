import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildRepairPrompt, diagnoseCase } from "../dist/index.js";

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "age", "role"],
  properties: {
    name: { type: "string" },
    age: { type: "integer", minimum: 0 },
    role: { enum: ["admin", "member"] },
    email: { type: "string", format: "email" },
  },
};

function diagnose(payloadText, extra = {}) {
  return diagnoseCase({
    payloadText,
    schema,
    completionState: "complete",
    provenance: { source: "test" },
    ...extra,
  });
}

test("passing case produces an empty prompt", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","age":36,"role":"admin"}'));
  assert.equal(result.empty, true);
  assert.equal(result.prompt, "");
  assert.deepEqual(result.codes, []);
});

test("field errors become numbered problem lines (en)", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","age":"thirty","role":"boss"}'));
  assert.equal(result.empty, false);
  assert.match(result.prompt, /Your previous response did not match/);
  assert.match(result.prompt, /1\. \/age — expected integer, got string\./);
  assert.match(result.prompt, /\/role — must be one of: "admin" \| "member"\./);
  assert.match(result.prompt, /Keep every field that was already correct unchanged\./);
  assert.ok(result.codes.includes("SCHEMA_TYPE"));
  assert.ok(result.codes.includes("SCHEMA_ENUM"));
});

test("missing required field wording", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","role":"admin"}'));
  assert.match(result.prompt, /\/age — required field is missing\./);
});

test("zh skeleton snapshot", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","role":"admin"}'), { lang: "zh" });
  assert.equal(
    result.prompt,
    [
      "你上一次的回复不符合要求的 JSON 格式。请只修正下面列出的问题，并只回复完整的修正后 JSON——不要解释，不要 markdown 代码块。",
      "",
      "问题：",
      "1. /age — 必填字段缺失。",
      "",
      "规则：",
      "- 已经正确的字段保持不变。",
      "- 不要编造你不知道的值；必填值未知时，仅在 Schema 允许的情况下用 null。",
      "- 输出必须能通过之前给出的 Schema 校验。",
    ].join("\n"),
  );
});

test("en skeleton snapshot", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","role":"admin"}'));
  assert.equal(
    result.prompt,
    [
      "Your previous response did not match the required JSON format. Fix only the problems below and reply with the complete corrected JSON only — no explanation, no markdown fences.",
      "",
      "Problems:",
      "1. /age — required field is missing.",
      "",
      "Rules:",
      "- Keep every field that was already correct unchanged.",
      "- Do not invent values you don't know; if a required value is unknown, use null only where the schema allows it.",
      "- Output must validate against the schema provided earlier.",
    ].join("\n"),
  );
});

test("same code and path are deduplicated", () => {
  const report = {
    status: "fail",
    completionState: "complete",
    repairs: [],
    diagnostics: [
      { code: "SCHEMA_TYPE", severity: "error", message: "x", path: "/age", expected: "integer", actual: "string", repairSafety: "none" },
      { code: "SCHEMA_TYPE", severity: "error", message: "x", path: "/age", expected: "integer", actual: "string", repairSafety: "none" },
      { code: "SCHEMA_TYPE", severity: "error", message: "x", path: "/score", expected: "number", actual: "string", repairSafety: "none" },
    ],
  };
  const result = buildRepairPrompt(report);
  assert.equal(result.prompt.match(/\/age/g).length, 1);
  assert.match(result.prompt, /\/score/);
});

test("maxProblems truncates and notes the remainder", () => {
  const diagnostics = Array.from({ length: 25 }, (_, i) => ({
    code: "SCHEMA_TYPE",
    severity: "error",
    message: "x",
    path: `/f${i}`,
    expected: "integer",
    actual: "string",
    repairSafety: "none",
  }));
  const result = buildRepairPrompt(
    { status: "fail", completionState: "complete", repairs: [], diagnostics },
    { maxProblems: 20 },
  );
  assert.equal(result.omittedProblems, 5);
  assert.match(result.prompt, /…and 5 more problem\(s\) of the same kind\./);
  assert.doesNotMatch(result.prompt, /\/f24/);
});

test("truncated output gets dedicated wording, not field errors", () => {
  const report = diagnose('{"name":"Ada","age":36,"role":"adm', { completionState: "truncated" });
  const result = buildRepairPrompt(report);
  assert.match(result.prompt, /was cut off before it finished/);
  assert.match(result.prompt, /more concise/);
  assert.ok(result.codes.includes("LLM_OUTPUT_TRUNCATED"));
});

test("refusal gets dedicated wording", () => {
  const report = diagnose("I can't help with that.", { completionState: "refusal" });
  const result = buildRepairPrompt(report);
  assert.match(result.prompt, /did not contain the required JSON/);
  assert.ok(result.codes.includes("LLM_OUTPUT_REFUSAL"));
});

test("default prompt does not echo the original output or schema", () => {
  const payload = '{"name":"SecretName","age":"thirty","role":"admin","email":"not-an-email"}';
  const result = buildRepairPrompt(diagnose(payload), { schema, originalOutput: payload });
  assert.ok(!result.prompt.includes("SecretName"));
  assert.ok(!result.prompt.includes("not-an-email"));
  assert.ok(!result.prompt.includes("additionalProperties"));
});

test("long actual values are summarized by type only", () => {
  const report = {
    status: "fail",
    completionState: "complete",
    repairs: [],
    diagnostics: [
      {
        code: "SCHEMA_TYPE",
        severity: "error",
        message: "x",
        path: "/bio",
        expected: "integer",
        actual: `"${"a".repeat(200)}"`,
        repairSafety: "none",
      },
    ],
  };
  const result = buildRepairPrompt(report);
  assert.ok(!result.prompt.includes("a".repeat(50)));
  assert.match(result.prompt, /string \(202 chars\)/);
});

test("include-schema and include-output embed them on request", () => {
  const payload = '{"name":"Ada","role":"admin"}';
  const result = buildRepairPrompt(diagnose(payload), {
    schema,
    originalOutput: payload,
    includeSchema: true,
    includeOutput: true,
  });
  assert.match(result.prompt, /JSON Schema:/);
  assert.ok(result.prompt.includes('"additionalProperties": false'));
  assert.match(result.prompt, /Your previous response was:/);
  assert.ok(result.prompt.includes(payload));
});

test("prompt length is capped", () => {
  const result = buildRepairPrompt(diagnose('{"name":"Ada","role":"admin"}'), {
    includeOutput: true,
    originalOutput: "x".repeat(50000),
  });
  assert.ok(result.prompt.length <= 8000);
});

const corpus = JSON.parse(
  readFileSync(new URL("../examples/cases.json", import.meta.url), "utf8"),
);

for (const item of corpus.cases) {
  test(`corpus repair-prompt: ${item.id}`, () => {
    const report = diagnoseCase({
      id: item.id,
      payloadText: item.payload,
      schema: item.schema,
      completionState: item.completionState ?? "complete",
      provenance: { source: "examples/cases.json" },
    });
    const result = buildRepairPrompt(report, { schema: item.schema, originalOutput: item.payload });
    if (item.expected.status === "pass") {
      assert.equal(result.empty, true, `${item.id} should need no prompt`);
    } else {
      assert.equal(result.empty, false, `${item.id} should produce a prompt`);
      assert.ok(result.prompt.length > 0);
      for (const code of item.expected.codes) {
        assert.ok(result.codes.includes(code), `${item.id}: prompt codes missing ${code}`);
      }
      // Default mode must not echo the raw payload back.
      if (item.payload.length > 40) {
        assert.ok(!result.prompt.includes(item.payload), `${item.id} echoes payload`);
      }
    }
  });
}
