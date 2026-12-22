import type { Diagnostic, RepairRecord, SourceSpan } from "./types.js";

export interface ExtractionResult {
  /** Extracted JSON text, when exactly one candidate was found. */
  text?: string;
  span?: SourceSpan;
  diagnostics: Diagnostic[];
  repairs: RepairRecord[];
}

function lineColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

function span(source: string, start: number, end: number): SourceSpan {
  return { start, end, ...lineColumn(source, start) };
}

/**
 * Find the end (exclusive) of a balanced JSON object/array starting at
 * `start`, respecting strings and escapes. Returns -1 when unbalanced.
 */
function balancedEnd(source: string, start: number): number {
  const open = source[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i] as string;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

interface Candidate {
  start: number;
  end: number;
  fenced: boolean;
}

function findCandidates(source: string): Candidate[] {
  const candidates: Candidate[] = [];
  const fencePattern = /```(?:json)?[ \t]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(source)) !== null) {
    const inner = match[1] as string;
    const innerStart = match.index + match[0].indexOf(inner);
    const trimmed = inner.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const start = innerStart + inner.indexOf(trimmed);
      candidates.push({ start, end: start + trimmed.length, fenced: true });
    }
  }
  if (candidates.length > 0) return candidates;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{" || ch === "[") {
      const end = balancedEnd(source, i);
      if (end > i) {
        candidates.push({ start: i, end, fenced: false });
        i = end - 1;
      }
    }
  }
  return candidates;
}

/**
 * Extract exactly one JSON candidate from raw model output.
 * Ambiguity is reported, never guessed.
 */
export function extractJson(source: string): ExtractionResult {
  const diagnostics: Diagnostic[] = [];
  const repairs: RepairRecord[] = [];
  const trimmed = source.trim();

  if (trimmed.length === 0) {
    diagnostics.push({
      code: "LLM_OUTPUT_EMPTY",
      severity: "error",
      message: "Model output is empty.",
      hint: "Check finish/stop reason; the model may have refused or been truncated.",
      repairSafety: "none",
    });
    return { diagnostics, repairs };
  }

  const candidates = findCandidates(source);
  if (candidates.length === 0) {
    diagnostics.push({
      code: "LLM_JSON_NOT_FOUND",
      severity: "error",
      message: "No JSON object or array was found in the model output.",
      hint: "The output may be prose, a refusal, or truncated before any JSON started.",
      repairSafety: "none",
    });
    return { diagnostics, repairs };
  }
  if (candidates.length > 1) {
    diagnostics.push({
      code: "LLM_JSON_AMBIGUOUS",
      severity: "error",
      message: `Found ${candidates.length} JSON candidates; refusing to guess which one is the result.`,
      hint: "Ask the model to return exactly one JSON value, or select a candidate explicitly.",
      repairSafety: "none",
    });
    return { diagnostics, repairs };
  }

  const candidate = candidates[0] as Candidate;
  const text = source.slice(candidate.start, candidate.end);
  const isWholeInput = text === trimmed;
  if (!isWholeInput) {
    repairs.push({
      ruleId: candidate.fenced ? "REPAIR_MARKDOWN_FENCE" : "REPAIR_EXTRACT_FROM_PROSE",
      span: span(source, candidate.start, candidate.end),
      rationale: candidate.fenced
        ? "Removed Markdown code fence around the JSON value."
        : "Extracted the single JSON value from surrounding prose.",
      confidence: "deterministic",
      applied: true,
    });
    diagnostics.push({
      code: candidate.fenced ? "LLM_JSON_FENCED" : "LLM_JSON_IN_PROSE",
      severity: "warning",
      message: candidate.fenced
        ? "JSON was wrapped in a Markdown code fence."
        : "JSON was embedded in surrounding prose.",
      span: span(source, candidate.start, candidate.end),
      hint: "Use structured outputs or instruct the model to return bare JSON.",
      repairSafety: "safe",
    });
  }
  return { text, span: span(source, candidate.start, candidate.end), diagnostics, repairs };
}
