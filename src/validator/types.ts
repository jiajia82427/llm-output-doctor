import type { Diagnostic } from "../core/types.js";

/**
 * Replaceable validator boundary.
 *
 * The product must never expose a third-party validator's raw error objects
 * as its public API, and must never silently ignore schema features it does
 * not check. Engines report unsupported features as diagnostics.
 */
export interface ValidatorEngine {
  readonly id: string;
  readonly supportedDialects: readonly string[];
  validate(schema: unknown, value: unknown): Diagnostic[];
  /** Diagnostics about the schema itself (invalid, unsupported, unknown keywords). */
  lintSchema(schema: unknown): Diagnostic[];
}
