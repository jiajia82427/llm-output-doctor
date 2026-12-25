#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { diagnoseCases } from "./core/diagnose.js";
import { buildRepairPrompt, type RepairPromptLang } from "./core/repair-prompt.js";
import { checkCompatAll, PROVIDER_PROFILES, type ProviderProfile } from "./compat/check.js";
import type { DoctorCase } from "./core/types.js";
import { renderGithub, renderMarkdown, renderText } from "./reporters/text.js";

const VERSION = "0.2.0";

const HELP = `llm-output-doctor ${VERSION}

Diagnose LLM structured JSON outputs against JSON Schema, locally and in CI.
No model calls, no uploads, no telemetry, no API key.

Usage:
  llm-output-doctor check <input.txt|input.jsonl|-> [--schema schema.json]
                          [--format text|json|markdown|github]
                          [--input-field output]
  llm-output-doctor repair <input.txt|input.jsonl|-> [--schema schema.json]
                          [--level syntax|semantic] [--input-field output]
  llm-output-doctor compat <schema.json> [--provider openai-strict|anthropic-strict|gemini|mcp|all]
                          [--format text|json]
  llm-output-doctor repair-prompt <input.txt|input.jsonl|-> [--schema schema.json]
                          [--lang en|zh] [--input-field output] [--case N]
                          [--include-schema] [--include-output]
                          [--format text|json]

  check   Diagnose only; never modifies anything.
  repair-prompt
          Print a copyable retry prompt built from the diagnostics, for
          pasting back to the model. Never calls a model itself. Empty
          output (exit 0) when the output already passes. By default the
          prompt contains neither the schema nor the original output;
          --include-schema / --include-output embed them (the latter can
          leak whatever the model output contained — use with care).
  repair  Print repaired JSON to stdout (report summary to stderr).
          syntax   = deterministic text fixes (trailing commas, single
                     quotes, unquoted keys, comments, Python literals).
          semantic = syntax + schema-grounded changes (stringified
                     numbers, enum case, dropping forbidden fields,
                     removing null optionals, unwrapping double-encoded
                     JSON). Missing required values are never invented,
          and truncated output is never auto-closed.

Options:
  --schema <path>       JSON Schema file (2020-12 primary; draft-07 supported)
  --format <format>     text (default), json, markdown, or github
  --level <level>       Repair level for the repair command (default syntax)
  --provider <name>     Provider profile for compat (default all)
  --input-field <name>  For JSONL input, read model output from this field
  --lang <en|zh>        Prompt language for repair-prompt (default en)
  --case <N>            For JSONL input, only this case (1-based line number)
  --include-schema      Embed the schema in the repair prompt
  --include-output      Embed the original output in the repair prompt
  -h, --help            Show this help
  --version             Show version

Exit codes:
  0  all cases passed
  1  validation failed
  2  usage, configuration, or schema error
  4  I/O error
`;

interface CliOptions {
  command: "check" | "repair" | "compat" | "repair-prompt";
  lang: RepairPromptLang;
  caseNumber?: number;
  includeSchema: boolean;
  includeOutput: boolean;
  provider: ProviderProfile | "all";
  input: string;
  level: "syntax" | "semantic";
  schemaPath?: string;
  format: "text" | "json" | "markdown" | "github";
  inputField?: string;
}

function parseArgs(argv: string[]): CliOptions | "help" | "version" {
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) return "help";
  if (argv.includes("--version")) return "version";
  const [command, input, ...rest] = argv;
  if ((command !== "check" && command !== "repair" && command !== "compat" && command !== "repair-prompt") || !input) {
    throw new Error(`Unknown command. Run with --help for usage.`);
  }
  const options: CliOptions = { command, input, format: "text", level: "syntax", provider: "all", lang: "en", includeSchema: false, includeOutput: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] as string;
    const value = rest[i + 1];
    if (flag === "--schema" && value) {
      options.schemaPath = value;
      i++;
    } else if (flag === "--format" && value) {
      if (!["text", "json", "markdown", "github"].includes(value)) {
        throw new Error(`Unknown format ${JSON.stringify(value)}. Expected text, json, markdown, or github.`);
      }
      options.format = value as CliOptions["format"];
      i++;
    } else if (flag === "--level" && value) {
      if (value !== "syntax" && value !== "semantic") {
        throw new Error(`Unknown level ${JSON.stringify(value)}. Expected syntax or semantic.`);
      }
      options.level = value;
      i++;
    } else if (flag === "--provider" && value) {
      if (value !== "all" && !(PROVIDER_PROFILES as string[]).includes(value)) {
        throw new Error(`Unknown provider ${JSON.stringify(value)}. Expected ${PROVIDER_PROFILES.join(", ")}, or all.`);
      }
      options.provider = value as CliOptions["provider"];
      i++;
    } else if (flag === "--input-field" && value) {
      options.inputField = value;
      i++;
    } else if (flag === "--lang" && value) {
      if (value !== "en" && value !== "zh") {
        throw new Error(`Unknown lang ${JSON.stringify(value)}. Expected en or zh.`);
      }
      options.lang = value;
      i++;
    } else if (flag === "--case" && value) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`Invalid --case ${JSON.stringify(value)}. Expected a positive integer.`);
      }
      options.caseNumber = n;
      i++;
    } else if (flag === "--include-schema") {
      options.includeSchema = true;
    } else if (flag === "--include-output") {
      options.includeOutput = true;
    } else {
      throw new Error(`Unknown or incomplete option ${JSON.stringify(flag)}. Run with --help for usage.`);
    }
  }
  return options;
}

async function readInput(path: string): Promise<string> {
  if (path !== "-") return readFile(path, "utf8");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function casesFromInput(text: string, inputPath: string, inputField?: string): DoctorCase[] {
  const looksJsonl = inputPath.endsWith(".jsonl") || inputField !== undefined;
  if (!looksJsonl) {
    return [{ payloadText: text, completionState: "unknown", provenance: { source: inputPath } }];
  }
  const cases: DoctorCase[] = [];
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  lines.forEach((line, index) => {
    let record: unknown;
    try {
      record = JSON.parse(line) as unknown;
    } catch {
      cases.push({
        id: `line ${index + 1}`,
        payloadText: line,
        completionState: "unknown",
        provenance: { source: inputPath },
      });
      return;
    }
    const field = inputField ?? "output";
    const recordObject = typeof record === "object" && record !== null ? (record as Record<string, unknown>) : {};
    const output = recordObject[field];
    const finishReason = recordObject["finish_reason"] ?? recordObject["stop_reason"];
    cases.push({
      id: `line ${index + 1}`,
      ...(typeof output === "string"
        ? { payloadText: output }
        : output !== undefined
          ? { payloadValue: output }
          : { payloadText: line }),
      completionState:
        finishReason === "length" || finishReason === "max_tokens"
          ? "truncated"
          : finishReason === "refusal"
            ? "refusal"
            : "unknown",
      provenance: {
        source: inputPath,
        ...(typeof recordObject["model"] === "string" ? { model: recordObject["model"] } : {}),
      },
    });
  });
  return cases;
}

async function main(): Promise<number> {
  let options: CliOptions | "help" | "version";
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (options === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (options === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (options.command === "repair-prompt" && options.format !== "text" && options.format !== "json") {
    process.stderr.write(`repair-prompt supports --format text or json only.\n`);
    return 2;
  }

  let inputText: string;
  let schema: unknown;
  try {
    inputText = await readInput(options.input);
    if (options.schemaPath) {
      schema = JSON.parse(await readFile(options.schemaPath, "utf8")) as unknown;
    }
  } catch (error) {
    process.stderr.write(`I/O error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 4;
  }

  if (options.command === "compat") {
    let compatSchema: unknown;
    try {
      compatSchema = JSON.parse(inputText) as unknown;
    } catch (error) {
      process.stderr.write(`Schema is not valid JSON: ${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
    const profiles = options.provider === "all" ? PROVIDER_PROFILES : [options.provider];
    const reports = checkCompatAll(compatSchema, profiles);
    if (options.format === "json") {
      process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
    } else {
      for (const report of reports) {
        process.stdout.write(`${report.profile}: ${report.status}\n`);
        for (const d of report.diagnostics) {
          process.stdout.write(`  ${d.severity === "error" ? "ERROR" : "WARN"} ${d.code}${d.path ? ` at ${d.path}` : ""}: ${d.message}\n`);
          if (d.hint) process.stdout.write(`    hint: ${d.hint}\n`);
        }
      }
    }
    return reports.some((r) => r.status === "incompatible") ? 1 : 0;
  }

  const allCases = casesFromInput(inputText, options.input, options.inputField);
  if (options.caseNumber !== undefined && options.caseNumber > allCases.length) {
    process.stderr.write(`--case ${options.caseNumber} is out of range (${allCases.length} case(s)).\n`);
    return 2;
  }
  const selectedCases = options.caseNumber !== undefined
    ? [allCases[options.caseNumber - 1] as DoctorCase]
    : allCases;
  const cases = selectedCases.map((item) => ({
    ...item,
    ...(schema !== undefined ? { schema } : {}),
  }));
  const report = diagnoseCases(cases, options.command === "repair" ? { repair: options.level } : {});

  if (options.command === "repair-prompt") {
    const results = report.cases.map((item, index) => {
      const original = selectedCases[index] as DoctorCase;
      const result = buildRepairPrompt(item, {
        lang: options.lang,
        includeSchema: options.includeSchema,
        includeOutput: options.includeOutput,
        ...(schema !== undefined ? { schema } : {}),
        ...(original.payloadText !== undefined ? { originalOutput: original.payloadText } : {}),
      });
      return { id: item.id ?? `case ${index + 1}`, status: item.status, ...result };
    });
    if (options.format === "json") {
      process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    } else {
      const multiple = results.length > 1;
      for (const result of results) {
        if (result.empty) continue;
        if (multiple) process.stdout.write(`--- ${result.id} ---\n`);
        process.stdout.write(`${result.prompt}\n`);
        if (multiple) process.stdout.write(`\n`);
      }
    }
    return results.some((r) => !r.empty) ? 1 : 0;
  }

  if (options.command === "repair") {
    let allRepaired = true;
    for (const item of report.cases) {
      if (item.repairedStatus === "pass" && item.repairedValue !== undefined) {
        process.stdout.write(`${JSON.stringify(item.repairedValue)}\n`);
      } else {
        allRepaired = false;
        process.stderr.write(
          `${item.id ?? "case"}: could not repair to a passing value ` +
          `(original ${item.status}, repaired ${item.repairedStatus ?? "n/a"}); ` +
          `run check for diagnostics.\n`,
        );
      }
      for (const repair of item.repairs) {
        process.stderr.write(`  ${repair.ruleId}${repair.path ? ` at ${repair.path}` : ""}: ${repair.rationale}\n`);
      }
    }
    return allRepaired ? 0 : 1;
  }

  // JSON reports omit parsed values by default so reports are safe to share.
  const shareable = {
    ...report,
    cases: report.cases.map(({ value: _value, repairedValue: _repaired, ...rest }) => rest),
  };
  switch (options.format) {
    case "json":
      process.stdout.write(`${JSON.stringify(shareable, null, 2)}\n`);
      break;
    case "markdown":
      process.stdout.write(renderMarkdown(report));
      break;
    case "github":
      process.stdout.write(renderGithub(report));
      break;
    default:
      process.stdout.write(renderText(report));
  }
  return report.summary.failed + report.summary.inconclusive > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`Internal error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
  });
