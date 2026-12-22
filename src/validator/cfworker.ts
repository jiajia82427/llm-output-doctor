import { Validator } from "@cfworker/json-schema";
import type { Diagnostic, RepairSafety } from "../core/types.js";
import { detectDialect, isRecord, lintSchema, pointer, stripUnsafePatterns, valueDepth } from "./lint.js";
import type { ValidatorEngine } from "./types.js";

/**
 * Main validation engine, chosen by the validator spike (docs/validator.md):
 * interpretive (no eval, browser/CSP safe), zero dependencies, synchronous,
 * and with no fetch mechanism — unresolved references are errors, which is
 * exactly the local-first behavior this tool promises.
 *
 * This adapter owns the public diagnostic contract: it filters applicator
 * summary errors, synthesizes expected/actual from the schema, and never
 * exposes the engine's raw error objects.
 */

const MAX_VALUE_DEPTH = 100;
const MAX_ENGINE_ERRORS = 500;

/** Applicator keywords whose summary error duplicates a child error. */
const SUMMARY_KEYWORDS = new Set(["properties", "patternProperties", "items", "prefixItems", "if", "allOf"]);

const KEYWORD_CODES: Record<string, { code: string; repairSafety: RepairSafety }> = {
  type: { code: "SCHEMA_TYPE", repairSafety: "explicit-opt-in" },
  required: { code: "SCHEMA_REQUIRED", repairSafety: "none" },
  dependentRequired: { code: "SCHEMA_REQUIRED", repairSafety: "none" },
  enum: { code: "SCHEMA_ENUM", repairSafety: "explicit-opt-in" },
  const: { code: "SCHEMA_CONST", repairSafety: "suggestion-only" },
  additionalProperties: { code: "SCHEMA_ADDITIONAL_PROPERTY", repairSafety: "explicit-opt-in" },
  minimum: { code: "SCHEMA_RANGE", repairSafety: "suggestion-only" },
  maximum: { code: "SCHEMA_RANGE", repairSafety: "suggestion-only" },
  exclusiveMinimum: { code: "SCHEMA_RANGE", repairSafety: "suggestion-only" },
  exclusiveMaximum: { code: "SCHEMA_RANGE", repairSafety: "suggestion-only" },
  multipleOf: { code: "SCHEMA_RANGE", repairSafety: "suggestion-only" },
  minLength: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  maxLength: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  minItems: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  maxItems: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  minProperties: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  maxProperties: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  minContains: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  maxContains: { code: "SCHEMA_LENGTH", repairSafety: "suggestion-only" },
  format: { code: "SCHEMA_FORMAT", repairSafety: "suggestion-only" },
  pattern: { code: "SCHEMA_PATTERN", repairSafety: "suggestion-only" },
  anyOf: { code: "SCHEMA_ANY_OF", repairSafety: "suggestion-only" },
  oneOf: { code: "SCHEMA_ONE_OF", repairSafety: "suggestion-only" },
  not: { code: "SCHEMA_NOT", repairSafety: "suggestion-only" },
  contains: { code: "SCHEMA_CONTAINS", repairSafety: "suggestion-only" },
  uniqueItems: { code: "SCHEMA_UNIQUE_ITEMS", repairSafety: "explicit-opt-in" },
  propertyNames: { code: "SCHEMA_PROPERTY_NAME", repairSafety: "suggestion-only" },
  unevaluatedProperties: { code: "SCHEMA_ADDITIONAL_PROPERTY", repairSafety: "explicit-opt-in" },
  unevaluatedItems: { code: "SCHEMA_ADDITIONAL_ITEM", repairSafety: "explicit-opt-in" },
  false: { code: "SCHEMA_REJECTED", repairSafety: "none" },
};

interface EngineError {
  instanceLocation: string;
  keyword: string;
  keywordLocation: string;
  error: string;
}

function instancePath(location: string): string {
  // Engine locations look like "#/user/age"; the public contract is "/user/age".
  if (location === "#") return "";
  return location.startsWith("#") ? location.slice(1) : location;
}

/** Resolve a keywordLocation like "#/properties/age/type" against the schema. */
function schemaAt(root: unknown, keywordLocation: string): unknown {
  if (!keywordLocation.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of keywordLocation.slice(2).split("/")) {
    let key = raw;
    try { key = decodeURIComponent(raw); } catch { /* keep raw */ }
    key = key.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
    if (current === undefined) return undefined;
  }
  return current;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function valueAt(root: unknown, path: string): unknown {
  if (path === "") return root;
  let current: unknown = root;
  for (const raw of path.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function quotedName(message: string): string | undefined {
  const match = message.match(/"((?:[^"\\]|\\.)*)"/);
  if (!match) return undefined;
  try { return JSON.parse(`"${match[1]}"`) as string; } catch { return match[1]; }
}

export class CfworkerValidator implements ValidatorEngine {
  readonly id = "cfworker-json-schema";
  readonly supportedDialects = [
    "https://json-schema.org/draft/2020-12/schema",
    "https://json-schema.org/draft/2019-09/schema",
    "http://json-schema.org/draft-07/schema#",
    "http://json-schema.org/draft-04/schema#",
  ] as const;

  lintSchema(schema: unknown): Diagnostic[] {
    return lintSchema(schema);
  }

  validate(schema: unknown, value: unknown): Diagnostic[] {
    const diagnostics = lintSchema(schema);
    if (diagnostics.some((d) => d.code === "RESOURCE_LIMIT")) return diagnostics;

    if (valueDepth(value, MAX_VALUE_DEPTH) > MAX_VALUE_DEPTH) {
      diagnostics.push({
        code: "RESOURCE_LIMIT",
        severity: "error",
        message: `Value nesting exceeds the limit of ${MAX_VALUE_DEPTH} levels; schema validation was not run.`,
        repairSafety: "none",
      });
      return diagnostics;
    }

    const stripped = stripUnsafePatterns(schema);
    diagnostics.push(...stripped.diagnostics);
    const safeSchema = stripped.schema;

    const { dialect } = detectDialect(safeSchema);
    let errors: EngineError[];
    try {
      const validator = new Validator(safeSchema as object, dialect, false);
      const result = validator.validate(value);
      errors = (result.errors ?? []) as EngineError[];
    } catch (error) {
      diagnostics.push({
        code: "SCHEMA_INVALID",
        severity: "error",
        message: `Schema could not be evaluated: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
        hint: "Check the schema for unresolvable references or invalid keyword values.",
        repairSafety: "none",
      });
      return diagnostics;
    }

    diagnostics.push(...this.toDiagnostics(safeSchema, value, errors.slice(0, MAX_ENGINE_ERRORS)));
    return diagnostics;
  }

  private toDiagnostics(schema: unknown, value: unknown, errors: EngineError[]): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    // anyOf branch errors are noise once the summary is reported.
    const anyOfLocations = errors
      .filter((e) => e.keyword === "anyOf")
      .map((e) => `${e.keywordLocation}/`);

    const hasLeafError = errors.some(
      (e) => !SUMMARY_KEYWORDS.has(e.keyword) && e.keyword !== "false" && e.keyword !== "anyOf",
    );
    const additionalPaths = new Set(
      errors
        .filter((e) => e.keyword === "additionalProperties" || e.keyword === "unevaluatedProperties")
        .map((e) => e.instanceLocation),
    );

    for (const error of errors) {
      // Drop applicator summaries only when a leaf error explains the failure;
      // a summary can be the sole signal (e.g. items:false overflow).
      if (SUMMARY_KEYWORDS.has(error.keyword) && hasLeafError) continue;
      if (anyOfLocations.some((prefix) => error.keywordLocation.startsWith(prefix))) continue;
      // The engine reports additionalProperties twice: once at the object
      // and once as a "false boolean schema" at the property. Keep the first.
      if (
        error.keyword === "false" &&
        error.keywordLocation === error.instanceLocation &&
        error.instanceLocation !== "#" &&
        additionalPaths.has(error.instanceLocation.slice(0, error.instanceLocation.lastIndexOf("/")) || "#")
      ) {
        continue;
      }

      const mapped = KEYWORD_CODES[error.keyword] ?? { code: "SCHEMA_VALIDATION", repairSafety: "suggestion-only" as RepairSafety };
      let path = instancePath(error.instanceLocation);
      const diagnostic: Diagnostic = {
        code: mapped.code,
        severity: "error",
        message: error.error,
        path,
        repairSafety: mapped.repairSafety,
      };

      if (error.keyword === "required" || error.keyword === "dependentRequired") {
        const missing = error.keyword === "required"
          ? quotedName(error.error)
          : error.error.match(/does not have "((?:[^"\\]|\\.)*)"/)?.[1];
        if (missing) {
          diagnostic.path = pointer(path, missing);
          diagnostic.message = `Missing required property ${JSON.stringify(missing)}.`;
          diagnostic.hint = "Do not invent a value; fix the prompt/schema or re-ask the model.";
        }
      }
      if (error.keyword === "additionalProperties") {
        const extra = quotedName(error.error);
        if (extra) {
          diagnostic.path = pointer(path, extra);
          diagnostic.message = `Additional property ${JSON.stringify(extra)} is not allowed.`;
        }
      }

      const constraint = schemaAt(schema, error.keywordLocation);
      if (error.keyword === "type" && (typeof constraint === "string" || Array.isArray(constraint))) {
        diagnostic.expected = Array.isArray(constraint) ? constraint.join(" | ") : constraint;
        diagnostic.actual = typeOf(valueAt(value, path));
        diagnostic.message = `Expected type ${diagnostic.expected}, got ${diagnostic.actual}.`;
      } else if (error.keyword === "enum" && Array.isArray(constraint)) {
        diagnostic.expected = constraint.map((option) => JSON.stringify(option)).join(" | ");
        diagnostic.actual = typeOf(valueAt(value, path));
        diagnostic.message = "Value is not one of the allowed enum values.";
      } else if (error.keyword === "format" && typeof constraint === "string") {
        diagnostic.expected = constraint;
      } else if (error.keyword === "pattern" && typeof constraint === "string") {
        diagnostic.expected = constraint;
      } else if (typeof constraint === "number") {
        diagnostic.expected = `${error.keyword} ${constraint}`;
      }

      diagnostics.push(diagnostic);
    }
    return diagnostics;
  }
}
