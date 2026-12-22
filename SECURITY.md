# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's private vulnerability reporting for this repository, rather than opening a public issue. Include a minimal reproduction with secrets and personal data removed.

Security reports receive priority over feature requests.

## Security model

`llm-output-doctor` treats model outputs, JSON Schemas, JSONL logs, and configuration as untrusted input. By design it:

- makes no network requests and never fetches external `$ref` values;
- sends no telemetry and requires no API key;
- never modifies input files by default;
- bounds payload size, nesting depth, and diagnostic count;
- omits parsed values from JSON reports by default;
- fails closed on unsupported schema features instead of silently ignoring them.

Redaction is a safety net, not a guarantee: free-text secrets in model output may not be detected. Review reports before sharing them.
