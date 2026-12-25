/**
 * Turn a CaseReport's diagnostics into a copyable retry prompt.
 *
 * The tool never calls a model and never runs a retry loop; it only renders
 * text the user can paste back to whatever model produced the output.
 * By default the prompt contains no original output and no schema — only
 * paths plus expected/actual summaries — so it is safe to share.
 */
import type { CaseReport, Diagnostic } from "./types.js";

export type RepairPromptLang = "en" | "zh";

export interface RepairPromptOptions {
  /** Prompt language. Default "en". */
  lang?: RepairPromptLang;
  /** Embed the JSON Schema in the prompt. Default false. */
  includeSchema?: boolean;
  /** Embed the original model output in the prompt. Default false. */
  includeOutput?: boolean;
  /** Schema value, used only when includeSchema is true. */
  schema?: unknown;
  /** Original output text, used only when includeOutput is true. */
  originalOutput?: string;
  /** Maximum problem lines before truncating. Default 20. */
  maxProblems?: number;
}

export interface RepairPromptResult {
  /** The retry prompt text; empty string when the case passed. */
  prompt: string;
  /** Diagnostic codes the prompt was built from (deduplicated, in order). */
  codes: string[];
  /** True when there is nothing to fix (empty prompt). */
  empty: boolean;
  /** Number of problem lines omitted by the maxProblems cap. */
  omittedProblems: number;
}

/** Hard cap on total prompt length, in UTF-16 code units. */
export const MAX_REPAIR_PROMPT_LENGTH = 8000;

/** Actual values longer than this are summarized by type only. */
const MAX_ACTUAL_LENGTH = 80;

const TEXT = {
  en: {
    intro:
      "Your previous response did not match the required JSON format. Fix only the problems below and reply with the complete corrected JSON only — no explanation, no markdown fences.",
    truncated:
      "Your previous response was cut off before it finished. Reply again with the complete JSON only — no explanation, no markdown fences — and be more concise so the full output fits.",
    refusal:
      "Your previous response did not contain the required JSON. Reply with the complete JSON only, in exactly the required format — no explanation, no markdown fences.",
    problems: "Problems:",
    moreProblems: (n: number) => `…and ${n} more problem(s) of the same kind.`,
    rules: [
      "Rules:",
      "- Keep every field that was already correct unchanged.",
      "- Do not invent values you don't know; if a required value is unknown, use null only where the schema allows it.",
      "- Output must validate against the schema provided earlier.",
    ].join("\n"),
    schemaHeading: "JSON Schema:",
    outputHeading: "Your previous response was:",
    root: "(root)",
  },
  zh: {
    intro:
      "你上一次的回复不符合要求的 JSON 格式。请只修正下面列出的问题，并只回复完整的修正后 JSON——不要解释，不要 markdown 代码块。",
    truncated:
      "你上一次的回复被截断了，没有输出完整。请重新只回复完整的 JSON——不要解释，不要 markdown 代码块——并写得更简洁，确保能完整输出。",
    refusal:
      "你上一次的回复里没有要求的 JSON。请直接按要求的格式只回复完整的 JSON——不要解释，不要 markdown 代码块。",
    problems: "问题：",
    moreProblems: (n: number) => `……还有 ${n} 处同类问题。`,
    rules: [
      "规则：",
      "- 已经正确的字段保持不变。",
      "- 不要编造你不知道的值；必填值未知时，仅在 Schema 允许的情况下用 null。",
      "- 输出必须能通过之前给出的 Schema 校验。",
    ].join("\n"),
    schemaHeading: "JSON Schema：",
    outputHeading: "你上一次的回复是：",
    root: "（根）",
  },
} as const;

/** Summarize an actual value: short values verbatim, long ones by type only. */
function summarizeActual(actual: string): string {
  if (actual.length <= MAX_ACTUAL_LENGTH) return actual;
  const trimmed = actual.trimStart();
  const kind = trimmed.startsWith('"')
    ? "string"
    : trimmed.startsWith("{")
      ? "object"
      : trimmed.startsWith("[")
        ? "array"
        : /^-?\d/.test(trimmed)
          ? "number"
          : "value";
  return `${kind} (${actual.length} chars)`;
}

function problemLine(diagnostic: Diagnostic, lang: RepairPromptLang): string {
  const t = TEXT[lang];
  const where = diagnostic.path ? diagnostic.path : t.root;
  const expected = diagnostic.expected ? summarizeActual(diagnostic.expected) : undefined;
  const actual = diagnostic.actual ? summarizeActual(diagnostic.actual) : undefined;
  if (lang === "zh") {
    switch (diagnostic.code) {
      case "SCHEMA_REQUIRED":
        return `${where} — 必填字段缺失。`;
      case "SCHEMA_TYPE":
        return `${where} — 期望 ${expected ?? "其他类型"}，实际是 ${actual ?? "其他类型"}。`;
      case "SCHEMA_ENUM":
        return `${where} — 必须是以下之一：${expected ?? "允许的枚举值"}。`;
      case "SCHEMA_CONST":
        return `${where} — 必须是 ${expected ?? "固定值"}。`;
      case "SCHEMA_ADDITIONAL_PROPERTY":
        return `${where} — 不允许出现这个字段，请删除。`;
      case "LLM_JSON_SYNTAX":
      case "LLM_JSON_TRAILING_COMMA":
      case "LLM_JSON_DUPLICATE_KEY":
        return `${where} — JSON 语法错误：${diagnostic.message}`;
      case "LLM_JSON_NOT_FOUND":
      case "LLM_OUTPUT_EMPTY":
        return `${where} — 回复中没有找到 JSON，请直接输出 JSON。`;
      case "LLM_JSON_AMBIGUOUS":
        return `${where} — 回复中有多个 JSON 值，请只输出一个。`;
      default:
        return `${where} — ${diagnostic.message}`;
    }
  }
  switch (diagnostic.code) {
    case "SCHEMA_REQUIRED":
      return `${where} — required field is missing.`;
    case "SCHEMA_TYPE":
      return `${where} — expected ${expected ?? "a different type"}, got ${actual ?? "a different type"}.`;
    case "SCHEMA_ENUM":
      return `${where} — must be one of: ${expected ?? "the allowed values"}.`;
    case "SCHEMA_CONST":
      return `${where} — must be ${expected ?? "the fixed value"}.`;
    case "SCHEMA_ADDITIONAL_PROPERTY":
      return `${where} — this field is not allowed; remove it.`;
    case "LLM_JSON_SYNTAX":
    case "LLM_JSON_TRAILING_COMMA":
    case "LLM_JSON_DUPLICATE_KEY":
      return `${where} — JSON syntax error: ${diagnostic.message}`;
    case "LLM_JSON_NOT_FOUND":
    case "LLM_OUTPUT_EMPTY":
      return `${where} — no JSON found in the response; output JSON only.`;
    case "LLM_JSON_AMBIGUOUS":
      return `${where} — multiple JSON values in the response; output exactly one.`;
    default:
      return `${where} — ${diagnostic.message}`;
  }
}

export function buildRepairPrompt(
  report: CaseReport,
  options: RepairPromptOptions = {},
): RepairPromptResult {
  const lang = options.lang ?? "en";
  const t = TEXT[lang];
  const maxProblems = Math.max(1, options.maxProblems ?? 20);

  if (report.status === "pass") {
    return { prompt: "", codes: [], empty: true, omittedProblems: 0 };
  }

  // Deduplicate same code + path; completion-state diagnostics get their own
  // wording in the intro instead of posing as field errors.
  const seen = new Set<string>();
  const problems: Diagnostic[] = [];
  const codes: string[] = [];
  for (const diagnostic of report.diagnostics) {
    if (diagnostic.severity === "info") continue;
    if (!codes.includes(diagnostic.code)) codes.push(diagnostic.code);
    if (
      diagnostic.code === "LLM_OUTPUT_TRUNCATED" ||
      diagnostic.code === "LLM_OUTPUT_REFUSAL" ||
      // The dedicated truncated/refusal intro already says this.
      ((report.completionState === "truncated" || report.completionState === "refusal") &&
        (diagnostic.code === "LLM_JSON_NOT_FOUND" || diagnostic.code === "LLM_OUTPUT_EMPTY"))
    ) {
      continue;
    }
    const key = `${diagnostic.code} ${diagnostic.path ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push(diagnostic);
  }

  const intro =
    report.completionState === "truncated"
      ? t.truncated
      : report.completionState === "refusal"
        ? t.refusal
        : t.intro;

  const shown = problems.slice(0, maxProblems);
  const omittedProblems = problems.length - shown.length;

  const sections: string[] = [intro];
  if (shown.length > 0) {
    const lines = shown.map((d, i) => `${i + 1}. ${problemLine(d, lang)}`);
    if (omittedProblems > 0) lines.push(t.moreProblems(omittedProblems));
    sections.push(`${t.problems}\n${lines.join("\n")}`);
  }
  sections.push(t.rules);
  if (options.includeSchema && options.schema !== undefined) {
    sections.push(`${t.schemaHeading}\n${JSON.stringify(options.schema, null, 2)}`);
  }
  if (options.includeOutput && options.originalOutput !== undefined) {
    sections.push(`${t.outputHeading}\n${options.originalOutput}`);
  }

  let prompt = sections.join("\n\n");
  if (prompt.length > MAX_REPAIR_PROMPT_LENGTH) {
    prompt = `${prompt.slice(0, MAX_REPAIR_PROMPT_LENGTH - 1)}…`;
  }
  return { prompt, codes, empty: false, omittedProblems };
}
