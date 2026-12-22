import type { DoctorReport } from "../core/types.js";

function escapeTerminal(text: string): string {
  // Strip ANSI/OSC and other control characters from untrusted text.
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "?");
}

export function renderText(report: DoctorReport): string {
  const lines: string[] = [];
  const { summary } = report;
  lines.push(
    `llm-output-doctor: ${summary.passed}/${summary.total} passed, ${summary.failed} failed, ${summary.inconclusive} inconclusive`,
  );
  report.cases.forEach((item, index) => {
    const label = item.id ?? `case ${index + 1}`;
    lines.push("");
    lines.push(`${item.status.toUpperCase()} ${escapeTerminal(label)}`);
    for (const repair of item.repairs) {
      lines.push(`  repair [${repair.ruleId}] ${escapeTerminal(repair.rationale)}`);
    }
    for (const diagnostic of item.diagnostics) {
      const where = diagnostic.path ? ` at ${diagnostic.path}` : "";
      const position = diagnostic.span?.line
        ? ` (line ${diagnostic.span.line}, column ${diagnostic.span.column})`
        : "";
      lines.push(
        `  ${diagnostic.severity} [${diagnostic.code}]${where}${position}: ${escapeTerminal(diagnostic.message)}`,
      );
      if (diagnostic.hint) lines.push(`    hint: ${escapeTerminal(diagnostic.hint)}`);
    }
    if (item.diagnostics.length === 0) lines.push("  no diagnostics");
  });
  return `${lines.join("\n")}\n`;
}

export function renderMarkdown(report: DoctorReport): string {
  const { summary } = report;
  const lines = [
    "# llm-output-doctor report",
    "",
    `Passed ${summary.passed}/${summary.total}; failed ${summary.failed}; inconclusive ${summary.inconclusive}.`,
    "",
  ];
  report.cases.forEach((item, index) => {
    lines.push(`## ${item.status.toUpperCase()} ${item.id ?? `case ${index + 1}`}`, "");
    if (item.diagnostics.length === 0) lines.push("No diagnostics.", "");
    for (const diagnostic of item.diagnostics) {
      const where = diagnostic.path ? ` \`${diagnostic.path}\`` : "";
      lines.push(`- **${diagnostic.severity}** \`${diagnostic.code}\`${where}: ${diagnostic.message}`);
    }
    if (item.diagnostics.length > 0) lines.push("");
  });
  return `${lines.join("\n")}\n`;
}

export function renderGithub(report: DoctorReport): string {
  const lines: string[] = [];
  for (const item of report.cases) {
    for (const diagnostic of item.diagnostics) {
      if (diagnostic.severity === "info") continue;
      const level = diagnostic.severity === "error" ? "error" : "warning";
      const message = `${diagnostic.code}${diagnostic.path ? ` at ${diagnostic.path}` : ""}: ${diagnostic.message}`
        .replace(/%/g, "%25")
        .replace(/\r/g, "%0D")
        .replace(/\n/g, "%0A")
        .slice(0, 500);
      lines.push(`::${level} title=llm-output-doctor::${message}`);
    }
  }
  if (lines.length === 0) lines.push("llm-output-doctor: all cases passed");
  return `${lines.join("\n")}\n`;
}
