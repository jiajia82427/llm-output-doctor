import type { RepairRecord } from "./types.js";

/**
 * Tiered repair.
 *
 * L0 extraction (fence/prose) lives in extract.ts and is always on.
 * L1 "syntax": deterministic text fixes that cannot change meaning —
 *   trailing commas, comments, single-quoted strings, unquoted keys,
 *   Python literals (True/False/None), NaN/Infinity -> null.
 * L2 "semantic": schema-grounded value changes, each recorded —
 *   stringified number/boolean coercion, unique enum case fix,
 *   dropping additional properties the schema forbids, removing null
 *   from optional properties, unwrapping double-encoded JSON.
 * L3 invented content (missing required values, guessed enums,
 *   closing truncated JSON) is never performed at any level.
 */
export type RepairLevel = "none" | "syntax" | "semantic";

export interface SyntaxRepairResult {
  text: string;
  repairs: RepairRecord[];
}

function record(ruleId: string, count: number, rationale: string): RepairRecord {
  return {
    ruleId,
    rationale: count > 1 ? `${rationale} (${count} occurrences)` : rationale,
    confidence: "deterministic",
    applied: true,
  };
}

/**
 * Rewrite common non-JSON syntax into strict JSON. A single scan that
 * tracks string context, so string contents are never rewritten
 * (except single-quoted strings, which are re-encoded as JSON strings).
 */
export function repairSyntax(source: string): SyntaxRepairResult {
  const counts = new Map<string, number>();
  const bump = (rule: string): void => {
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  };
  let out = "";
  let i = 0;
  // Stack of container kinds to know when an identifier is an object key.
  const stack: Array<"object" | "array"> = [];
  let expectKey = false;

  while (i < source.length) {
    const ch = source[i] as string;
    const next = source[i + 1] ?? "";

    // Comments outside strings.
    if (ch === "/" && next === "/") {
      bump("REPAIR_REMOVE_COMMENT");
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      bump("REPAIR_REMOVE_COMMENT");
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }

    // Double-quoted string: copy verbatim.
    if (ch === '"') {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === "\\") j += 2;
        else if (source[j] === '"') { j++; break; }
        else j++;
      }
      out += source.slice(i, j);
      i = j;
      expectKey = false;
      continue;
    }

    // Single-quoted string: decode then re-encode as JSON string.
    if (ch === "'") {
      bump("REPAIR_SINGLE_QUOTES");
      let j = i + 1;
      let value = "";
      while (j < source.length && source[j] !== "'") {
        if (source[j] === "\\" && j + 1 < source.length) {
          const esc = source[j + 1] as string;
          value += esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "r" ? "\r" : esc;
          j += 2;
        } else {
          value += source[j];
          j++;
        }
      }
      out += JSON.stringify(value);
      i = j + 1;
      expectKey = false;
      continue;
    }

    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "object" : "array");
      expectKey = ch === "{";
      out += ch;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === ",") {
      // Trailing comma: next non-space, non-comment char closes a container.
      let j = i + 1;
      while (j < source.length && /\s/.test(source[j] as string)) j++;
      if (source[j] === "}" || source[j] === "]") {
        bump("REPAIR_TRAILING_COMMA");
        i++;
        continue;
      }
      expectKey = stack[stack.length - 1] === "object";
      out += ch;
      i++;
      continue;
    }
    if (ch === ":") {
      expectKey = false;
      out += ch;
      i++;
      continue;
    }

    // Identifiers: unquoted keys and Python/JS literals.
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < source.length && /[A-Za-z0-9_$]/.test(source[j] as string)) j++;
      const word = source.slice(i, j);
      if (expectKey) {
        bump("REPAIR_UNQUOTED_KEY");
        out += JSON.stringify(word);
      } else if (word === "True" || word === "False" || word === "None") {
        bump("REPAIR_PYTHON_LITERAL");
        out += word === "True" ? "true" : word === "False" ? "false" : "null";
      } else if (word === "NaN" || word === "Infinity") {
        bump("REPAIR_NON_FINITE_NUMBER");
        out += "null";
      } else {
        out += word;
      }
      i = j;
      expectKey = false;
      continue;
    }

    out += ch;
    i++;
  }

  const rationales: Record<string, string> = {
    REPAIR_REMOVE_COMMENT: "Removed a comment, which JSON does not allow.",
    REPAIR_SINGLE_QUOTES: "Converted a single-quoted string to a JSON string.",
    REPAIR_TRAILING_COMMA: "Removed a trailing comma.",
    REPAIR_UNQUOTED_KEY: "Quoted an unquoted object key.",
    REPAIR_PYTHON_LITERAL: "Converted a Python literal (True/False/None) to JSON.",
    REPAIR_NON_FINITE_NUMBER: "Replaced NaN/Infinity with null; JSON has no non-finite numbers.",
  };
  const repairs = [...counts.entries()].map(([rule, count]) =>
    record(rule, count, rationales[rule] ?? rule));
  return { text: out, repairs };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pointerEscape(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * L2 semantic repair: walk value and schema together and apply only
 * changes the schema itself grounds. Anything ambiguous is left alone
 * for the validator to report.
 */
export function repairSemantic(
  value: unknown,
  schema: unknown,
  path = "",
  repairs: RepairRecord[] = [],
  depth = 0,
): unknown {
  if (!isRecord(schema) || depth > 100) return value;

  // Double-encoded JSON: schema wants object/array, value is a string of JSON.
  if (typeof value === "string" && (schema["type"] === "object" || schema["type"] === "array")) {
    try {
      const inner: unknown = JSON.parse(value);
      if (typeof inner === "object" && inner !== null) {
        repairs.push({
          ruleId: "REPAIR_UNWRAP_DOUBLE_ENCODED",
          path,
          rationale: "Value was a JSON string containing JSON; unwrapped one level.",
          confidence: "high",
          applied: true,
        });
        return repairSemantic(inner, schema, path, repairs, depth + 1);
      }
    } catch {
      return value;
    }
  }

  // Enum case fix: exactly one case-insensitive match.
  if (typeof value === "string" && Array.isArray(schema["enum"])) {
    const matches = (schema["enum"] as unknown[]).filter(
      (option) => typeof option === "string" && option.toLowerCase() === value.toLowerCase(),
    );
    if (matches.length === 1 && matches[0] !== value) {
      repairs.push({
        ruleId: "REPAIR_ENUM_CASE",
        path,
        rationale: `Enum value ${JSON.stringify(value)} uniquely matches ${JSON.stringify(matches[0])} ignoring case.`,
        confidence: "high",
        applied: true,
      });
      return matches[0];
    }
  }

  // Stringified scalar coercion when the schema demands the scalar type.
  if (typeof value === "string") {
    const type = schema["type"];
    if ((type === "number" || type === "integer") && /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(value.trim())) {
      const num = Number(value);
      if (type === "number" || Number.isInteger(num)) {
        repairs.push({
          ruleId: "REPAIR_COERCE_NUMBER",
          path,
          rationale: `Schema requires ${type}; value was the string ${JSON.stringify(value)}.`,
          confidence: "high",
          applied: true,
        });
        return num;
      }
    }
    if (type === "boolean" && (value === "true" || value === "false")) {
      repairs.push({
        ruleId: "REPAIR_COERCE_BOOLEAN",
        path,
        rationale: `Schema requires boolean; value was the string ${JSON.stringify(value)}.`,
        confidence: "high",
        applied: true,
      });
      return value === "true";
    }
  }

  if (isRecord(value)) {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(Array.isArray(schema["required"]) ? (schema["required"] as string[]) : []);
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}/${pointerEscape(key)}`;
      const childSchema = properties[key];
      if (childSchema === undefined && schema["additionalProperties"] === false) {
        repairs.push({
          ruleId: "REPAIR_DROP_ADDITIONAL_PROPERTY",
          path: childPath,
          rationale: "Schema forbids additional properties; dropped this field. Its value is lost — check the model is not putting real data here.",
          confidence: "medium",
          applied: true,
        });
        continue;
      }
      if (child === null && !required.has(key) && isRecord(childSchema) &&
          childSchema["type"] !== undefined && childSchema["type"] !== "null" &&
          !(Array.isArray(childSchema["type"]) && (childSchema["type"] as unknown[]).includes("null"))) {
        repairs.push({
          ruleId: "REPAIR_REMOVE_NULL_OPTIONAL",
          path: childPath,
          rationale: "Optional property was null and the schema does not allow null; removed it.",
          confidence: "high",
          applied: true,
        });
        continue;
      }
      result[key] = repairSemantic(child, childSchema ?? schema["additionalProperties"], childPath, repairs, depth + 1);
    }
    return result;
  }

  if (Array.isArray(value)) {
    const itemSchema = schema["items"];
    return value.map((item, index) => repairSemantic(item, itemSchema, `${path}/${index}`, repairs, depth + 1));
  }

  return value;
}
