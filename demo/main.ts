import { buildRepairPrompt, diagnoseCase, checkCompatAll, type CompletionState, type RepairPromptLang } from "../src/index.js";
import corpus from "../examples/cases.json" with { type: "json" };

interface DemoCase {
  id: string;
  title: string;
  description: string;
  schema: unknown;
  payload: string;
  completionState?: string;
}

const cases = (corpus as { cases: DemoCase[] }).cases;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const caseSelect = $<HTMLSelectElement>("case-select");
const caseDescription = $<HTMLParagraphElement>("case-description");
const payloadInput = $<HTMLTextAreaElement>("payload");
const schemaInput = $<HTMLTextAreaElement>("schema");
const completionSelect = $<HTMLSelectElement>("completion");
const repairSelect = $<HTMLSelectElement>("repair");
const result = $<HTMLDivElement>("result");
const cliCommand = $<HTMLElement>("cli-command");

for (const item of cases) {
  const option = document.createElement("option");
  option.value = item.id;
  option.textContent = item.title;
  caseSelect.append(option);
}

function loadCase(item: DemoCase): void {
  caseDescription.textContent = item.description;
  payloadInput.value = item.payload;
  schemaInput.value = JSON.stringify(item.schema, null, 2);
  completionSelect.value = item.completionState ?? "complete";
  run();
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
}

function run(): void {
  let schema: unknown;
  try {
    schema = JSON.parse(schemaInput.value) as unknown;
  } catch (error) {
    result.innerHTML = `<div class="status fail">Schema is not valid JSON</div>
      <p class="diag"><code>${escapeHtml(error instanceof Error ? error.message : "parse error")}</code></p>`;
    return;
  }

  const report = diagnoseCase({
    payloadText: payloadInput.value,
    schema,
    completionState: completionSelect.value as CompletionState,
    provenance: { source: "browser-demo" },
  }, { repair: repairSelect.value as "none" | "syntax" | "semantic" });

  const statusLabel = { pass: "PASS", fail: "FAIL", inconclusive: "INCONCLUSIVE" }[report.status];
  const items = report.diagnostics.length === 0
    ? `<p class="diag ok">No diagnostics. The output satisfies the schema.</p>`
    : report.diagnostics.map((d) => `
        <div class="diag ${d.severity}">
          <code>${escapeHtml(d.code)}</code>
          ${d.path ? `<span class="path">at ${escapeHtml(d.path)}</span>` : ""}
          <span>${escapeHtml(d.message)}</span>
          ${d.hint ? `<div class="hint">${escapeHtml(d.hint)}</div>` : ""}
        </div>`).join("");
  const repairs = report.repairs.length === 0 ? "" : `
    <h3>Repairs applied</h3>
    ${report.repairs.map((r) => `<div class="diag info"><code>${escapeHtml(r.ruleId)}</code> <span>${escapeHtml(r.rationale)}</span></div>`).join("")}`;

  const repaired = report.repairedStatus === undefined ? "" : `
    <h3>Repaired value (${report.repairedStatus.toUpperCase()})</h3>
    <pre class="repaired">${escapeHtml(JSON.stringify(report.repairedValue, null, 2))}</pre>`;
  result.innerHTML = `<div class="status ${report.status}">${statusLabel}</div>${items}${repairs}${repaired}`;
  cliCommand.textContent = "llm-output-doctor check output.txt --schema schema.json";
}

caseSelect.addEventListener("change", () => {
  const item = cases.find((c) => c.id === caseSelect.value);
  if (item) loadCase(item);
});
for (const el of [payloadInput, schemaInput, completionSelect, repairSelect]) {
  el.addEventListener("input", run);
}

const initial = cases.find((c) => c.id === "hallucinated-field") ?? cases[0];
if (initial) {
  caseSelect.value = initial.id;
  loadCase(initial);
}

// --- Schema compat tab ---
const tabDiagnose = $<HTMLButtonElement>("tab-diagnose");
const tabCompat = $<HTMLButtonElement>("tab-compat");
const panelDiagnose = $<HTMLElement>("panel-diagnose");
const panelCompat = $<HTMLElement>("panel-compat");
const compatSchema = $<HTMLTextAreaElement>("compat-schema");
const compatResult = $<HTMLDivElement>("compat-result");

compatSchema.value = JSON.stringify({
  type: "object",
  additionalProperties: false,
  required: ["name", "age"],
  properties: {
    name: { type: "string", minLength: 1 },
    age: { type: "integer", minimum: 0 },
    nickname: { type: ["string", "null"] },
  },
}, null, 2);

function runCompat(): void {
  let schema: unknown;
  try {
    schema = JSON.parse(compatSchema.value) as unknown;
  } catch (error) {
    compatResult.innerHTML = `<div class="status fail">Schema is not valid JSON</div>
      <p class="diag"><code>${escapeHtml(error instanceof Error ? error.message : "parse error")}</code></p>`;
    return;
  }
  compatResult.innerHTML = checkCompatAll(schema).map((report) => {
    const diags = report.diagnostics.length === 0
      ? `<p class="diag ok">No issues found.</p>`
      : report.diagnostics.map((d) => `
          <div class="diag ${d.severity}">
            <code>${escapeHtml(d.code)}</code>
            ${d.path ? `<span class="path">at ${escapeHtml(d.path)}</span>` : ""}
            <span>${escapeHtml(d.message)}</span>
            ${d.hint ? `<div class="hint">${escapeHtml(d.hint)}</div>` : ""}
          </div>`).join("");
    return `<div class="provider"><h3>${escapeHtml(report.providerLabel)}
      <span class="badge ${report.status}">${report.status}</span></h3>${diags}</div>`;
  }).join("");
}

// --- Repair prompt tab ---
const tabRepairPrompt = $<HTMLButtonElement>("tab-repair-prompt");
const panelRepairPrompt = $<HTMLElement>("panel-repair-prompt");
const promptLang = $<HTMLSelectElement>("prompt-lang");
const promptOutput = $<HTMLTextAreaElement>("prompt-output");
const promptCopy = $<HTMLButtonElement>("prompt-copy");

function runRepairPrompt(): void {
  let schema: unknown;
  try {
    schema = JSON.parse(schemaInput.value) as unknown;
  } catch {
    promptOutput.value = "Schema is not valid JSON (see the Diagnose tab).";
    return;
  }
  const report = diagnoseCase({
    payloadText: payloadInput.value,
    schema,
    completionState: completionSelect.value as CompletionState,
    provenance: { source: "browser-demo" },
  });
  const result = buildRepairPrompt(report, { lang: promptLang.value as RepairPromptLang });
  promptOutput.value = result.empty
    ? "The output already passes — no retry prompt needed."
    : result.prompt;
}
promptLang.addEventListener("input", runRepairPrompt);
for (const el of [payloadInput, schemaInput, completionSelect]) {
  el.addEventListener("input", runRepairPrompt);
}
promptCopy.addEventListener("click", () => {
  void navigator.clipboard?.writeText(promptOutput.value);
  promptCopy.textContent = "Copied";
  setTimeout(() => { promptCopy.textContent = "Copy prompt"; }, 1500);
});

function showTab(which: "diagnose" | "compat" | "repair-prompt"): void {
  panelDiagnose.hidden = which !== "diagnose";
  panelCompat.hidden = which !== "compat";
  panelRepairPrompt.hidden = which !== "repair-prompt";
  tabDiagnose.classList.toggle("active", which === "diagnose");
  tabCompat.classList.toggle("active", which === "compat");
  tabRepairPrompt.classList.toggle("active", which === "repair-prompt");
  if (which === "compat") runCompat();
  if (which === "repair-prompt") runRepairPrompt();
}
tabDiagnose.addEventListener("click", () => showTab("diagnose"));
tabCompat.addEventListener("click", () => showTab("compat"));
tabRepairPrompt.addEventListener("click", () => showTab("repair-prompt"));
compatSchema.addEventListener("input", runCompat);
