import { extractJson } from "./extract.js";
import { parseJson } from "./parse.js";
import { repairSemantic, repairSyntax } from "./repair.js";
import {
  DEFAULT_LIMITS,
  type CaseReport,
  type CaseStatus,
  type DiagnoseOptions,
  type DoctorCase,
  type DoctorReport,
} from "./types.js";
import { CfworkerValidator } from "../validator/cfworker.js";
import type { ValidatorEngine } from "../validator/types.js";

export function diagnoseCase(
  input: DoctorCase,
  options: DiagnoseOptions = {},
  validator: ValidatorEngine = new CfworkerValidator(),
): CaseReport {
  const maxPayloadLength = options.maxPayloadLength ?? DEFAULT_LIMITS.maxPayloadLength;
  const maxDepth = options.maxDepth ?? DEFAULT_LIMITS.maxDepth;
  const maxDiagnostics = options.maxDiagnostics ?? DEFAULT_LIMITS.maxDiagnostics;

  const diagnostics: CaseReport["diagnostics"] = [];
  const repairs: CaseReport["repairs"] = [];
  let value: unknown = input.payloadValue;
  let hasValue = value !== undefined;
  let syntaxRepaired = false;

  if (input.completionState === "truncated") {
    diagnostics.push({
      code: "LLM_OUTPUT_TRUNCATED",
      severity: "error",
      message: "Provider metadata says the output was truncated.",
      hint: "Raise the output limit or split the task; do not auto-close truncated JSON.",
      repairSafety: "none",
    });
  }
  if (input.completionState === "refusal") {
    diagnostics.push({
      code: "LLM_OUTPUT_REFUSAL",
      severity: "error",
      message: "Provider metadata says the model refused.",
      repairSafety: "none",
    });
  }

  if (!hasValue && input.payloadText !== undefined) {
    if (input.payloadText.length > maxPayloadLength) {
      diagnostics.push({
        code: "RESOURCE_LIMIT",
        severity: "error",
        message: `Payload exceeds the limit of ${maxPayloadLength} characters.`,
        repairSafety: "none",
      });
    } else {
      const extraction = extractJson(input.payloadText);
      diagnostics.push(...extraction.diagnostics);
      repairs.push(...extraction.repairs);
      if (extraction.text !== undefined) {
        const parsed = parseJson(extraction.text, maxDepth);
        diagnostics.push(...parsed.diagnostics);
        if (parsed.value !== undefined) {
          value = parsed.value;
          hasValue = true;
        } else if (options.repair === "syntax" || options.repair === "semantic") {
          const fixed = repairSyntax(extraction.text);
          if (fixed.repairs.length > 0) {
            const reparsed = parseJson(fixed.text, maxDepth);
            if (reparsed.value !== undefined) {
              repairs.push(...fixed.repairs);
              value = reparsed.value;
              hasValue = true;
              syntaxRepaired = true;
            }
          }
        }
      }
    }
  }

  if (hasValue && input.schema !== undefined && !syntaxRepaired) {
    diagnostics.push(...validator.validate(input.schema, value));
  } else if (hasValue && input.schema === undefined) {
    diagnostics.push({
      code: "SCHEMA_NOT_PROVIDED",
      severity: "info",
      message: "No schema was provided; only extraction and syntax were checked.",
      repairSafety: "none",
    });
  }

  let repairedValue: unknown;
  let repairedDiagnostics: CaseReport["diagnostics"] | undefined;
  if ((options.repair === "syntax" || options.repair === "semantic") && hasValue) {
    repairedValue = options.repair === "semantic" && input.schema !== undefined
      ? repairSemantic(value, input.schema, "", repairs)
      : value;
    repairedDiagnostics = input.schema !== undefined
      ? validator.validate(input.schema, repairedValue)
      : [];
    if (input.completionState === "truncated" || input.completionState === "refusal") {
      repairedDiagnostics = [...diagnostics.filter((d) => d.code.startsWith("LLM_OUTPUT_")), ...repairedDiagnostics];
    }
  } else if (syntaxRepaired) {
    // Unreachable in practice; syntax repair implies a repair level.
    repairedValue = value;
  }

  const bounded = diagnostics.slice(0, maxDiagnostics);
  const hasError = bounded.some((d) => d.severity === "error");
  const inconclusive = bounded.some(
    (d) => d.code === "RESOURCE_LIMIT" || d.code === "SCHEMA_FEATURE_NOT_CHECKED" || d.code === "SCHEMA_UNSUPPORTED_FEATURE",
  );
  const report: CaseReport = {
    ...(input.id !== undefined ? { id: input.id } : {}),
    status: hasError ? (inconclusive && !hasValue ? "inconclusive" : "fail") : "pass",
    completionState: input.completionState,
    diagnostics: bounded,
    repairs,
    ...(hasValue ? { value } : {}),
    ...(repairedDiagnostics !== undefined
      ? {
          repairedValue,
          repairedDiagnostics: repairedDiagnostics.slice(0, maxDiagnostics),
          repairedStatus: (repairedDiagnostics.some((d) => d.severity === "error") ? "fail" : "pass") as CaseStatus,
        }
      : {}),
  };
  return report;
}

export function buildReport(cases: CaseReport[]): DoctorReport {
  const byCode: Record<string, number> = {};
  for (const item of cases) {
    for (const diagnostic of item.diagnostics) {
      byCode[diagnostic.code] = (byCode[diagnostic.code] ?? 0) + 1;
    }
  }
  const sortedByCode = Object.fromEntries(
    Object.entries(byCode).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return {
    reportVersion: 1,
    tool: "llm-output-doctor",
    summary: {
      total: cases.length,
      passed: cases.filter((c) => c.status === "pass").length,
      failed: cases.filter((c) => c.status === "fail").length,
      inconclusive: cases.filter((c) => c.status === "inconclusive").length,
      byCode: sortedByCode,
    },
    cases,
  };
}

export function diagnoseCases(
  inputs: DoctorCase[],
  options: DiagnoseOptions = {},
  validator: ValidatorEngine = new CfworkerValidator(),
): DoctorReport {
  return buildReport(inputs.map((input) => diagnoseCase(input, options, validator)));
}
