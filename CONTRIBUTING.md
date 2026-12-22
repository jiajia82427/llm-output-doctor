# Contributing

Thanks for helping make `llm-output-doctor` more trustworthy.

## Most valuable contribution: a redacted failing sample

Open a "Failure sample" issue with:

- Raw model output, with secrets and personal data removed
- The JSON Schema, if relevant
- The diagnosis you expected
- Whether a repair is safe, unsafe, or impossible
- Provider/model and finish/stop reason, if known

Every new failure mode or repair rule needs a fixture and a test.

## Development

```bash
npm install
npm test
```

## Scope

Please read the non-goals in [docs/design.md](docs/design.md) before proposing large features. This project does not call models, evaluate factual correctness, host a service, or become a prompt-management/evaluation platform. Features may be declined to protect scope and maintainer time.

## Pull requests

- Keep changes focused; explain the failure mode or contract affected.
- Add or update tests for behavior changes.
- Diagnostic codes, JSON report fields, CLI flags, and exit codes are public API: add, do not repurpose.
- Never add telemetry, network calls, or silent data modification.
- Update both READMEs when user-facing behavior changes.

This project is maintained in spare time. Security reports get priority; see [SECURITY.md](SECURITY.md).
