export { extractJson, type ExtractionResult } from "./core/extract.js";
export { parseJson, type ParseResult } from "./core/parse.js";
export { buildReport, diagnoseCase, diagnoseCases } from "./core/diagnose.js";
export { repairSemantic, repairSyntax, type RepairLevel } from "./core/repair.js";
export {
  buildRepairPrompt,
  MAX_REPAIR_PROMPT_LENGTH,
  type RepairPromptLang,
  type RepairPromptOptions,
  type RepairPromptResult,
} from "./core/repair-prompt.js";
export type {
  CaseReport,
  CaseStatus,
  CompletionState,
  DiagnoseOptions,
  DoctorCase,
  DoctorReport,
  Diagnostic,
  RepairRecord,
  RepairSafety,
  Severity,
  SourceSpan,
} from "./core/types.js";
export { CfworkerValidator } from "./validator/cfworker.js";
export type { ValidatorEngine } from "./validator/types.js";
export { renderGithub, renderMarkdown, renderText } from "./reporters/text.js";
export { checkCompat, checkCompatAll, PROVIDER_PROFILES, type CompatReport, type ProviderProfile } from "./compat/check.js";
