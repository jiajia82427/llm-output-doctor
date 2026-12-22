/**
 * Stable internal contracts for llm-output-doctor.
 *
 * Diagnostic codes, report fields, and exit-code meanings are public API.
 * Add new codes freely; never change the meaning of an existing code.
 */

export type Severity = "error" | "warning" | "info";

export type CompletionState =
  | "complete"
  | "truncated"
  | "refusal"
  | "streaming"
  | "unknown";

export type RepairSafety =
  | "safe"
  | "explicit-opt-in"
  | "suggestion-only"
  | "none";

export interface SourceSpan {
  /** UTF-16 code-unit offset in the original payload text. */
  start: number;
  end: number;
  line?: number;
  column?: number;
}

export interface Diagnostic {
  code: string;
  severity: Severity;
  message: string;
  /** JSON Pointer to the failing value, e.g. "/user/age". Empty string = root. */
  path?: string;
  span?: SourceSpan;
  expected?: string;
  actual?: string;
  hint?: string;
  repairSafety: RepairSafety;
}

export interface RepairRecord {
  ruleId: string;
  path?: string;
  span?: SourceSpan;
  rationale: string;
  confidence: "deterministic" | "high" | "medium" | "low";
  applied: boolean;
}

export interface DoctorCase {
  id?: string;
  payloadText?: string;
  payloadValue?: unknown;
  schema?: unknown;
  schemaDialect?: string;
  targetProfile?: string;
  completionState: CompletionState;
  provenance: {
    source: string;
    provider?: string;
    model?: string;
    toolName?: string;
  };
}

export type CaseStatus = "pass" | "fail" | "inconclusive";

export interface CaseReport {
  id?: string;
  status: CaseStatus;
  completionState: CompletionState;
  diagnostics: Diagnostic[];
  repairs: RepairRecord[];
  /** Present only when a value was extracted and parsed. Never echo raw secrets by default in renderers. */
  value?: unknown;
  /** Present when repair was requested and produced a value. */
  repairedValue?: unknown;
  /** Validation status of repairedValue; status above always describes the original output. */
  repairedStatus?: CaseStatus;
  /** Diagnostics of the repaired value, when repair was requested. */
  repairedDiagnostics?: Diagnostic[];
}

export interface DoctorReport {
  reportVersion: 1;
  tool: "llm-output-doctor";
  summary: {
    total: number;
    passed: number;
    failed: number;
    inconclusive: number;
    byCode: Record<string, number>;
  };
  cases: CaseReport[];
}

export interface DiagnoseOptions {
  /** Maximum payload size in UTF-16 code units. Default 10 MiB. */
  maxPayloadLength?: number;
  /** Maximum JSON nesting depth. Default 100. */
  maxDepth?: number;
  /** Maximum diagnostics per case. Default 200. */
  maxDiagnostics?: number;
  /**
   * Repair level: "none" (default, diagnose only), "syntax" (L1
   * deterministic text fixes), or "semantic" (L1 + L2 schema-grounded
   * value changes). Invented content is never produced at any level.
   */
  repair?: "none" | "syntax" | "semantic";
}

export const DEFAULT_LIMITS = {
  maxPayloadLength: 10 * 1024 * 1024,
  maxDepth: 100,
  maxDiagnostics: 200,
} as const;
