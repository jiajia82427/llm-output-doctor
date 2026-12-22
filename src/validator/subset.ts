import type { Diagnostic } from "../core/types.js";
import type { ValidatorEngine } from "./types.js";

/**
 * Temporary, explicitly-scoped JSON Schema subset validator.
 *
 * This exists so the skeleton is runnable end to end. It is NOT a full
 * JSON Schema implementation: unsupported keywords fail closed with
 * SCHEMA_UNSUPPORTED_FEATURE instead of being silently ignored.
 * The validator spike (docs/design.md, stage 0) will replace this engine
 * with a mature interpretive validator behind the same interface.
 */

const SUPPORTED = new Set([
  "$schema", "$id", "$defs", "definitions", "title", "description", "default",
  "examples", "type", "enum", "const", "properties", "required",
  "additionalProperties", "items", "prefixItems", "minItems", "maxItems",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "minProperties", "maxProperties",
  "anyOf", "oneOf", "allOf", "$ref",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function pointer(path: string, key: string): string {
  return `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

function resolveLocalRef(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
    if (current === undefined) return undefined;
  }
  return current;
}

export class SubsetValidator implements ValidatorEngine {
  readonly id = "subset-validator";
  readonly supportedDialects = ["https://json-schema.org/draft/2020-12/schema", "http://json-schema.org/draft-07/schema#"] as const;

  lintSchema(schema: unknown): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    const visit = (node: unknown, path: string): void => {
      if (!isRecord(node)) return;
      for (const [keyword, child] of Object.entries(node)) {
        if (keyword.startsWith("x-")) continue;
        if (!SUPPORTED.has(keyword)) {
          diagnostics.push({
            code: keyword === "pattern" || keyword === "format" ? "SCHEMA_FEATURE_NOT_CHECKED" : "SCHEMA_UNSUPPORTED_FEATURE",
            severity: "error",
            message: `Schema keyword "${keyword}" is not checked by this validator engine.`,
            path: pointer(path, keyword),
            hint: "Remove the keyword, or wait for the full validator engine; it will not be silently ignored.",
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
        // Recurse only into subschema positions. Property names under
        // `properties`/`$defs` are data, not keywords.
        if (keyword === "properties" || keyword === "$defs" || keyword === "definitions") {
          if (isRecord(child)) {
            for (const [name, subschema] of Object.entries(child)) {
              visit(subschema, pointer(pointer(path, keyword), name));
            }
          }
        } else if (keyword === "items" || keyword === "additionalProperties") {
          if (isRecord(child)) visit(child, pointer(path, keyword));
        } else if (keyword === "anyOf" || keyword === "oneOf" || keyword === "allOf" || keyword === "prefixItems") {
          if (Array.isArray(child)) {
            child.forEach((item, i) => visit(item, `${pointer(path, keyword)}/${i}`));
          }
        }
      }
    };
    visit(schema, "");
    return diagnostics;
  }

  validate(schema: unknown, value: unknown): Diagnostic[] {
    const diagnostics: Diagnostic[] = [...this.lintSchema(schema)];
    this.check(schema, value, "", schema, diagnostics, 0);
    return diagnostics;
  }

  private check(
    schema: unknown,
    value: unknown,
    path: string,
    root: unknown,
    diagnostics: Diagnostic[],
    depth: number,
  ): void {
    if (depth > 100 || !isRecord(schema)) return;

    if (typeof schema.$ref === "string") {
      const target = resolveLocalRef(root, schema.$ref);
      if (target === undefined) {
        diagnostics.push({
          code: "SCHEMA_INVALID",
          severity: "error",
          message: `Unresolvable local $ref ${JSON.stringify(schema.$ref)}.`,
          path,
          repairSafety: "none",
        });
      } else {
        this.check(target, value, path, root, diagnostics, depth + 1);
      }
    }

    for (const key of ["allOf", "anyOf", "oneOf"] as const) {
      const branches = schema[key];
      if (!Array.isArray(branches)) continue;
      const results = branches.map((branch) => {
        const branchDiagnostics: Diagnostic[] = [];
        this.check(branch, value, path, root, branchDiagnostics, depth + 1);
        return branchDiagnostics;
      });
      const passing = results.filter((r) => r.every((d) => d.severity !== "error")).length;
      if (key === "allOf") results.forEach((r) => diagnostics.push(...r));
      if (key === "anyOf" && passing === 0) {
        diagnostics.push({ code: "SCHEMA_ANY_OF", severity: "error", message: "Value matches none of the anyOf branches.", path, repairSafety: "suggestion-only" });
      }
      if (key === "oneOf" && passing !== 1) {
        diagnostics.push({ code: "SCHEMA_ONE_OF", severity: "error", message: `Value matches ${passing} oneOf branches; exactly one is required.`, path, repairSafety: "suggestion-only" });
      }
    }

    if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
      diagnostics.push({ code: "SCHEMA_CONST", severity: "error", message: "Value does not equal the schema const.", path, repairSafety: "suggestion-only" });
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
      diagnostics.push({
        code: "SCHEMA_ENUM",
        severity: "error",
        message: "Value is not one of the allowed enum values.",
        path,
        expected: schema.enum.map((option) => JSON.stringify(option)).join(" | "),
        actual: typeOf(value),
        repairSafety: "explicit-opt-in",
      });
    }

    const declaredTypes = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    if (declaredTypes.length > 0) {
      const actual = typeOf(value);
      const ok = declaredTypes.some((t) => t === actual || (t === "number" && actual === "integer"));
      if (!ok) {
        diagnostics.push({
          code: "SCHEMA_TYPE",
          severity: "error",
          message: `Expected type ${declaredTypes.join(" | ")}, got ${actual}.`,
          path,
          expected: declaredTypes.join(" | "),
          actual,
          repairSafety: "explicit-opt-in",
        });
        return;
      }
    }

    if (typeof value === "number") {
      const bounds: Array<[string, unknown, (v: number, b: number) => boolean]> = [
        ["minimum", schema.minimum, (v, b) => v >= b],
        ["maximum", schema.maximum, (v, b) => v <= b],
        ["exclusiveMinimum", schema.exclusiveMinimum, (v, b) => v > b],
        ["exclusiveMaximum", schema.exclusiveMaximum, (v, b) => v < b],
      ];
      for (const [name, bound, test] of bounds) {
        if (typeof bound === "number" && !test(value, bound)) {
          diagnostics.push({ code: "SCHEMA_RANGE", severity: "error", message: `Number violates ${name} ${bound}.`, path, repairSafety: "suggestion-only" });
        }
      }
    }

    if (typeof value === "string") {
      if (typeof schema.minLength === "number" && [...value].length < schema.minLength) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `String is shorter than minLength ${schema.minLength}.`, path, repairSafety: "suggestion-only" });
      }
      if (typeof schema.maxLength === "number" && [...value].length > schema.maxLength) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `String is longer than maxLength ${schema.maxLength}.`, path, repairSafety: "suggestion-only" });
      }
    }

    if (Array.isArray(value)) {
      if (typeof schema.minItems === "number" && value.length < schema.minItems) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `Array has fewer than minItems ${schema.minItems} items.`, path, repairSafety: "suggestion-only" });
      }
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `Array has more than maxItems ${schema.maxItems} items.`, path, repairSafety: "suggestion-only" });
      }
      if (Array.isArray(schema.prefixItems)) {
        schema.prefixItems.forEach((itemSchema, i) => {
          if (i < value.length) this.check(itemSchema, value[i], `${path}/${i}`, root, diagnostics, depth + 1);
        });
      }
      if (isRecord(schema.items)) {
        const start = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : 0;
        for (let i = start; i < value.length; i++) {
          this.check(schema.items, value[i], `${path}/${i}`, root, diagnostics, depth + 1);
        }
      }
    }

    if (isRecord(value)) {
      const properties = isRecord(schema.properties) ? schema.properties : {};
      if (Array.isArray(schema.required)) {
        for (const key of schema.required) {
          if (typeof key === "string" && !Object.prototype.hasOwnProperty.call(value, key)) {
            diagnostics.push({
              code: "SCHEMA_REQUIRED",
              severity: "error",
              message: `Missing required property ${JSON.stringify(key)}.`,
              path: pointer(path, key),
              hint: "Do not invent a value; fix the prompt/schema or re-ask the model.",
              repairSafety: "none",
            });
          }
        }
      }
      for (const [key, child] of Object.entries(value)) {
        if (key in properties) {
          this.check(properties[key], child, pointer(path, key), root, diagnostics, depth + 1);
        } else if (schema.additionalProperties === false) {
          diagnostics.push({
            code: "SCHEMA_ADDITIONAL_PROPERTY",
            severity: "error",
            message: `Additional property ${JSON.stringify(key)} is not allowed.`,
            path: pointer(path, key),
            repairSafety: "explicit-opt-in",
          });
        } else if (isRecord(schema.additionalProperties)) {
          this.check(schema.additionalProperties, child, pointer(path, key), root, diagnostics, depth + 1);
        }
      }
      if (typeof schema.minProperties === "number" && Object.keys(value).length < schema.minProperties) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `Object has fewer than minProperties ${schema.minProperties} properties.`, path, repairSafety: "suggestion-only" });
      }
      if (typeof schema.maxProperties === "number" && Object.keys(value).length > schema.maxProperties) {
        diagnostics.push({ code: "SCHEMA_LENGTH", severity: "error", message: `Object has more than maxProperties ${schema.maxProperties} properties.`, path, repairSafety: "suggestion-only" });
      }
    }
  }
}
