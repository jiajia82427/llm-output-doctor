import type { Diagnostic } from "../core/types.js";

/**
 * Cross-provider JSON Schema compatibility checking.
 *
 * A schema can be valid JSON Schema and still fail — or silently lose
 * constraints — on a given provider's structured-output implementation.
 * Each profile below encodes only restrictions verified against the
 * provider's official documentation (see docs/providers.md for sources
 * and the verification date). Anything not documented is reported as
 * unverified rather than guessed.
 */

export type ProviderProfile = "openai-strict" | "anthropic-strict" | "gemini" | "mcp";

export const PROVIDER_PROFILES: ProviderProfile[] = [
  "openai-strict",
  "anthropic-strict",
  "gemini",
  "mcp",
];

export interface CompatReport {
  profile: ProviderProfile;
  /** compatible = no errors; warnings mean constraints may not be enforced. */
  status: "compatible" | "compatible-with-warnings" | "incompatible";
  diagnostics: Diagnostic[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escape(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

interface WalkState {
  diagnostics: Diagnostic[];
  optionalCount: number;
  maxDepth: number;
}

const OPENAI_FORMATS = new Set(["date-time", "time", "date", "duration", "email", "hostname", "ipv4", "ipv6", "uuid"]);
const ANTHROPIC_FORMATS = new Set([...OPENAI_FORMATS, "uri"]);
const GEMINI_FORMAT_EXAMPLES = new Set(["date-time", "date", "time"]);

/** Keywords Gemini's structured output ignores (official general rule). */
const GEMINI_IGNORED = [
  "pattern", "minLength", "maxLength", "const", "multipleOf",
  "exclusiveMinimum", "exclusiveMaximum", "uniqueItems", "contains",
  "not", "if", "then", "else", "patternProperties", "dependentRequired",
  "dependentSchemas", "minProperties", "maxProperties",
];

function diag(
  state: WalkState,
  code: string,
  severity: Diagnostic["severity"],
  path: string,
  message: string,
  hint?: string,
): void {
  state.diagnostics.push({
    code,
    severity,
    message,
    path,
    ...(hint !== undefined ? { hint } : {}),
    repairSafety: "suggestion-only",
  });
}

function checkNode(
  profile: ProviderProfile,
  schema: Record<string, unknown>,
  path: string,
  depth: number,
  state: WalkState,
  inDefs: boolean,
): void {
  state.maxDepth = Math.max(state.maxDepth, depth);
  if (depth > 100) {
    if (!state.diagnostics.some((d) => d.code === "COMPAT_LIMIT_EXCEEDED" && d.path === path)) {
      diag(state, "COMPAT_LIMIT_EXCEEDED", "error", path,
        "Schema nesting exceeds 100 levels; compatibility of deeper levels was not checked.");
    }
    return;
  }
  const has = (key: string): boolean => key in schema;
  const type = schema["type"];
  const isObjectSchema = type === "object" || isRecord(schema["properties"]);

  // --- composition -------------------------------------------------------
  if (profile === "openai-strict") {
    for (const key of ["allOf", "not", "if", "then", "else", "dependentRequired", "dependentSchemas"]) {
      if (has(key)) {
        diag(state, "COMPAT_KEYWORD_REJECTED", "error", path,
          `OpenAI strict mode rejects "${key}".`,
          key === "allOf" ? "Flatten the schema or use anyOf with self-contained branches." : undefined);
      }
    }
  }
  if (profile === "anthropic-strict") {
    for (const key of ["oneOf", "not"]) {
      if (has(key)) {
        diag(state, "COMPAT_KEYWORD_REJECTED", "error", path,
          `Anthropic strict mode rejects "${key}" with a 400 error.`,
          key === "oneOf" ? "Use anyOf instead." : undefined);
      }
    }
    if (has("anyOf") && (has("type") || has("properties") || has("items"))) {
      diag(state, "COMPAT_ANYOF_SIBLING", "error", path,
        "Anthropic rejects anyOf combined with type/properties/items in the same schema object.");
    }
  }
  if (profile === "gemini") {
    if (has("allOf")) {
      diag(state, "COMPAT_KEYWORD_IGNORED", "warning", path,
        "Gemini ignores allOf at compile time; its constraints will not be enforced.",
        "Inline the allOf branches into the schema.");
    }
    if (has("oneOf")) {
      diag(state, "COMPAT_ONEOF_AS_ANYOF", "warning", path,
        "Gemini treats oneOf as anyOf; exclusivity is not enforced.");
    }
    if ((has("anyOf") || has("oneOf")) && has("type")) {
      diag(state, "COMPAT_ANYOF_SIBLING", "warning", path,
        "Gemini ignores anyOf/oneOf placed next to a sibling type.");
    }
    for (const key of GEMINI_IGNORED) {
      if (has(key)) {
        diag(state, "COMPAT_KEYWORD_IGNORED", "warning", path,
          `Gemini structured output does not support "${key}"; it will be ignored, not enforced.`,
          "Validate this constraint client-side after generation.");
      }
    }
  }

  // --- objects -----------------------------------------------------------
  if (isObjectSchema && (profile === "openai-strict" || profile === "anthropic-strict")) {
    if (schema["additionalProperties"] !== false) {
      diag(state, "COMPAT_ADDITIONAL_PROPERTIES", "error", path,
        `${profile === "openai-strict" ? "OpenAI" : "Anthropic"} strict mode requires "additionalProperties": false on every object.`,
        "Maps/records with arbitrary keys are not supported; enumerate the properties.");
    }
  }
  if (isRecord(schema["properties"])) {
    const required = new Set(Array.isArray(schema["required"]) ? (schema["required"] as string[]) : []);
    for (const key of Object.keys(schema["properties"])) {
      if (!required.has(key)) {
        state.optionalCount++;
        if (profile === "openai-strict") {
          diag(state, "COMPAT_OPTIONAL_PROPERTY", "error", `${path}/properties/${escape(key)}`,
            `OpenAI strict mode requires every property to be listed in "required"; "${key}" is optional.`,
            `Add "${key}" to required and allow null in its type if it may be absent.`);
        }
      }
    }
  }

  // --- scalar constraints --------------------------------------------------
  if (profile === "anthropic-strict") {
    for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]) {
      if (has(key)) {
        diag(state, "COMPAT_KEYWORD_REJECTED", "error", path,
          `Anthropic strict mode rejects numerical constraint "${key}" with a 400 error.`,
          "Remove it from the schema and validate the range client-side.");
      }
    }
    if (has("maxItems")) {
      diag(state, "COMPAT_KEYWORD_REJECTED", "error", path,
        "Anthropic strict mode rejects maxItems with a 400 error.");
    }
    if (has("minItems") && schema["minItems"] !== 0 && schema["minItems"] !== 1) {
      diag(state, "COMPAT_KEYWORD_REJECTED", "error", path,
        "Anthropic strict mode only allows minItems of 0 or 1.");
    }
    for (const key of ["minLength", "maxLength"]) {
      if (has(key)) {
        diag(state, "COMPAT_KEYWORD_NOT_ENFORCED", "warning", path,
          `Anthropic accepts "${key}" but does not enforce it.`,
          "Validate string length client-side.");
      }
    }
    if (Array.isArray(schema["enum"]) &&
        (schema["enum"] as unknown[]).some((v) => typeof v === "object" && v !== null)) {
      diag(state, "COMPAT_ENUM_COMPLEX", "error", path,
        "Anthropic only supports primitive enum/const values (string, number, boolean, null).");
    }
  }

  if (typeof schema["format"] === "string") {
    const format = schema["format"];
    if (profile === "openai-strict" && !OPENAI_FORMATS.has(format)) {
      diag(state, "COMPAT_FORMAT_UNSUPPORTED", "warning", path,
        `OpenAI strict mode documents only these formats: ${[...OPENAI_FORMATS].join(", ")}. "${format}" is not among them (uri is notably absent).`);
    }
    if (profile === "anthropic-strict" && !ANTHROPIC_FORMATS.has(format)) {
      diag(state, "COMPAT_FORMAT_UNSUPPORTED", "warning", path,
        `Anthropic documents only these formats: ${[...ANTHROPIC_FORMATS].join(", ")}. "${format}" is not among them.`);
    }
    if (profile === "gemini" && !GEMINI_FORMAT_EXAMPLES.has(format)) {
      diag(state, "COMPAT_FORMAT_UNSUPPORTED", "warning", path,
        `Gemini's documentation only exemplifies date-time, date, and time formats; "${format}" support is unverified.`);
    }
  }

  if (profile === "openai-strict" && Array.isArray(schema["enum"]) && schema["enum"].length > 1000) {
    diag(state, "COMPAT_LIMIT_EXCEEDED", "error", path,
      `OpenAI strict mode allows at most 1,000 enum values per schema; this one has ${schema["enum"].length}.`);
  }

  // --- references ----------------------------------------------------------
  if (typeof schema["$ref"] === "string") {
    const ref = schema["$ref"];
    const isLocal = ref.startsWith("#");
    if (!isLocal && profile === "anthropic-strict") {
      diag(state, "COMPAT_EXTERNAL_REF", "error", path,
        "Anthropic rejects external $ref values with a 400 error.");
    }
    if (!isLocal && profile !== "mcp" && profile !== "anthropic-strict") {
      diag(state, "COMPAT_EXTERNAL_REF", "warning", path,
        `External $ref "${ref}" support is not documented for this provider; inline the referenced schema.`);
    }
    if (profile === "anthropic-strict" && inDefs && isLocal) {
      diag(state, "COMPAT_RECURSIVE_SCHEMA", "error", path,
        "Anthropic rejects recursive schemas defined through $defs/definitions.");
    }
  }

  // --- recurse into subschema positions ------------------------------------
  const recurse = (child: unknown, childPath: string, childInDefs = inDefs): void => {
    if (isRecord(child)) checkNode(profile, child, childPath, depth + 1, state, childInDefs);
  };
  if (isRecord(schema["properties"])) {
    for (const [key, child] of Object.entries(schema["properties"])) {
      recurse(child, `${path}/properties/${escape(key)}`);
    }
  }
  recurse(schema["items"], `${path}/items`);
  recurse(schema["additionalProperties"], `${path}/additionalProperties`);
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    if (Array.isArray(schema[key])) {
      (schema[key] as unknown[]).forEach((child, index) => recurse(child, `${path}/${key}/${index}`));
    }
  }
  for (const key of ["$defs", "definitions"]) {
    if (isRecord(schema[key])) {
      for (const [name, child] of Object.entries(schema[key] as Record<string, unknown>)) {
        recurse(child, `${path}/${key}/${escape(name)}`, true);
      }
    }
  }
  recurse(schema["not"], `${path}/not`);
  recurse(schema["contains"], `${path}/contains`);
  if (isRecord(schema["patternProperties"])) {
    for (const [pattern, child] of Object.entries(schema["patternProperties"])) {
      recurse(child, `${path}/patternProperties/${escape(pattern)}`);
    }
  }
}

export function checkCompat(schema: unknown, profile: ProviderProfile): CompatReport {
  const state: WalkState = { diagnostics: [], optionalCount: 0, maxDepth: 0 };

  if (!isRecord(schema)) {
    diag(state, "COMPAT_SCHEMA_NOT_OBJECT", "error", "",
      "Schema must be a JSON object to check provider compatibility.");
    return { profile, status: "incompatible", diagnostics: state.diagnostics };
  }

  if (profile === "openai-strict") {
    if ("anyOf" in schema) {
      diag(state, "COMPAT_ROOT_ANYOF", "error", "",
        "OpenAI strict mode rejects anyOf at the root; the root schema must be an object.");
    } else if (schema["type"] !== "object" && !isRecord(schema["properties"])) {
      diag(state, "COMPAT_ROOT_NOT_OBJECT", "error", "",
        "OpenAI strict mode requires the root schema to be an object.");
    }
  }
  if (profile === "mcp" && schema["type"] !== "object" && !isRecord(schema["properties"])) {
    diag(state, "COMPAT_ROOT_NOT_OBJECT", "warning", "",
      "MCP tool inputSchema describes tool arguments and is expected to be an object schema; the specification does not explicitly mandate type:object, but clients assume it.");
  }

  checkNode(profile, schema, "", 0, state, false);

  if (profile === "openai-strict" && state.maxDepth > 10) {
    diag(state, "COMPAT_LIMIT_EXCEEDED", "error", "",
      `OpenAI strict mode allows at most 10 levels of nesting; this schema reaches ${state.maxDepth}.`);
  }
  if (profile === "anthropic-strict" && state.optionalCount > 24) {
    diag(state, "COMPAT_LIMIT_EXCEEDED", "warning", "",
      `This schema has ${state.optionalCount} optional properties. Anthropic models up to 5.5 cap optional parameters at 24 per request across all strict schemas; later models lift the cap.`);
  }

  const hasError = state.diagnostics.some((d) => d.severity === "error");
  const hasWarning = state.diagnostics.some((d) => d.severity === "warning");
  return {
    profile,
    status: hasError ? "incompatible" : hasWarning ? "compatible-with-warnings" : "compatible",
    diagnostics: state.diagnostics,
  };
}

export function checkCompatAll(schema: unknown, profiles: ProviderProfile[] = PROVIDER_PROFILES): CompatReport[] {
  return profiles.map((profile) => checkCompat(schema, profile));
}
