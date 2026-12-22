import type { Diagnostic } from "../core/types.js";

/**
 * Fail-closed schema linting.
 *
 * The validation engine silently ignores some constructs it does not
 * implement. This layer runs first and reports anything that would not
 * actually be checked, so a "pass" never rests on an ignored keyword.
 * External references are never fetched.
 */

export type Dialect = "2020-12" | "2019-09" | "7" | "4";

const DIALECT_URIS: Record<string, Dialect> = {
  "https://json-schema.org/draft/2020-12/schema": "2020-12",
  "https://json-schema.org/draft/2019-09/schema": "2019-09",
  "http://json-schema.org/draft-07/schema#": "7",
  "http://json-schema.org/draft-07/schema": "7",
  "http://json-schema.org/draft-04/schema#": "4",
  "http://json-schema.org/draft-04/schema": "4",
};

/** Keywords the engine implements (2020-12 core + validation + applicator). */
const KNOWN_KEYWORDS = new Set([
  "$schema", "$id", "$ref", "$defs", "definitions", "$anchor", "$comment",
  "title", "description", "default", "deprecated", "readOnly", "writeOnly",
  "examples", "type", "enum", "const",
  "properties", "patternProperties", "additionalProperties", "required",
  "propertyNames", "minProperties", "maxProperties",
  "dependentRequired", "dependentSchemas", "dependencies",
  "items", "prefixItems", "contains", "minItems", "maxItems", "uniqueItems",
  "minContains", "maxContains", "unevaluatedItems", "unevaluatedProperties",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "format",
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
  "contentEncoding", "contentMediaType", "contentSchema",
]);

/** Constructs the engine does not implement; reported, never ignored. */
const UNSUPPORTED_KEYWORDS = new Set(["$dynamicRef", "$dynamicAnchor", "$vocabulary"]);

/** Formats the engine actually asserts. Others are reported as not checked. */
const ASSERTED_FORMATS = new Set([
  "date", "time", "date-time", "duration", "email", "hostname", "ipv4",
  "ipv6", "uri", "uri-reference", "uri-template", "uuid", "regex",
  "json-pointer", "relative-json-pointer",
]);

const MAP_POSITIONS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const SCHEMA_POSITIONS = new Set([
  "items", "contains", "additionalProperties", "propertyNames",
  "unevaluatedItems", "unevaluatedProperties", "not", "if", "then", "else",
  "contentSchema",
]);
const ARRAY_POSITIONS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pointer(path: string, key: string): string {
  return `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

export function detectDialect(schema: unknown): { dialect: Dialect; diagnostics: Diagnostic[] } {
  if (isRecord(schema) && typeof schema.$schema === "string") {
    const dialect = DIALECT_URIS[schema.$schema];
    if (dialect) return { dialect, diagnostics: [] };
    return {
      dialect: "2020-12",
      diagnostics: [{
        code: "SCHEMA_UNSUPPORTED_DIALECT",
        severity: "error",
        message: `Unsupported JSON Schema dialect ${JSON.stringify(schema.$schema)}; checked as 2020-12.`,
        path: "/$schema",
        hint: "Use draft 2020-12, 2019-09, draft-07, or draft-04.",
        repairSafety: "none",
      }],
    };
  }
  return { dialect: "2020-12", diagnostics: [] };
}

const MAX_SCHEMA_DEPTH = 100;

export function lintSchema(schema: unknown): Diagnostic[] {
  const diagnostics: Diagnostic[] = [...detectDialect(schema).diagnostics];
  const visit = (node: unknown, path: string, depth: number): void => {
    if (depth > MAX_SCHEMA_DEPTH) {
      diagnostics.push({
        code: "RESOURCE_LIMIT",
        severity: "error",
        message: `Schema nesting exceeds the limit of ${MAX_SCHEMA_DEPTH} levels.`,
        path,
        repairSafety: "none",
      });
      return;
    }
    if (!isRecord(node)) return;
    for (const [keyword, child] of Object.entries(node)) {
      if (keyword.startsWith("x-")) continue;
      if (UNSUPPORTED_KEYWORDS.has(keyword)) {
        diagnostics.push({
          code: "SCHEMA_UNSUPPORTED_FEATURE",
          severity: "error",
          message: `Schema keyword "${keyword}" is not supported by this validator engine and would not be checked.`,
          path: pointer(path, keyword),
          hint: "Rewrite the schema without this keyword; it will not be silently ignored.",
          repairSafety: "none",
        });
      } else if (!KNOWN_KEYWORDS.has(keyword)) {
        diagnostics.push({
          code: "SCHEMA_UNSUPPORTED_FEATURE",
          severity: "error",
          message: `Unknown schema keyword "${keyword}" would not be checked.`,
          path: pointer(path, keyword),
          hint: "Check for a typo, or prefix custom annotations with \"x-\".",
          repairSafety: "none",
        });
      }
      if (keyword === "$ref" && typeof child === "string" && !child.startsWith("#")) {
        diagnostics.push({
          code: "SCHEMA_EXTERNAL_REF",
          severity: "error",
          message: "External $ref values are never fetched automatically.",
          path: pointer(path, keyword),
          hint: "Bundle the referenced schema locally and use a document-internal $ref.",
          repairSafety: "none",
        });
      }
      if (keyword === "format" && typeof child === "string" && !ASSERTED_FORMATS.has(child)) {
        diagnostics.push({
          code: "SCHEMA_FEATURE_NOT_CHECKED",
          severity: "error",
          message: `Format "${child}" is not asserted by this validator engine.`,
          path: pointer(path, keyword),
          hint: "The value will not be checked against this format.",
          repairSafety: "none",
        });
      }
      // Recurse only into subschema positions. Property names under
      // `properties`/`$defs` are data, not keywords.
      if (MAP_POSITIONS.has(keyword)) {
        if (isRecord(child)) {
          for (const [name, subschema] of Object.entries(child)) {
            visit(subschema, pointer(pointer(path, keyword), name), depth + 1);
          }
        }
      } else if (SCHEMA_POSITIONS.has(keyword)) {
        visit(child, pointer(path, keyword), depth + 1);
      } else if (ARRAY_POSITIONS.has(keyword)) {
        if (Array.isArray(child)) {
          child.forEach((item, i) => visit(item, `${pointer(path, keyword)}/${i}`, depth + 1));
        }
      }
    }
  };
  visit(schema, "", 0);
  return diagnostics;
}

/** Iterative depth measure so deeply nested values cannot overflow the stack. */
export function valueDepth(value: unknown, limit: number): number {
  let max = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (depth > max) max = depth;
    if (max > limit) return max;
    if (Array.isArray(node)) {
      for (const item of node) stack.push([item, depth + 1]);
    } else if (isRecord(node)) {
      for (const item of Object.values(node)) stack.push([item, depth + 1]);
    }
  }
  return max;
}
