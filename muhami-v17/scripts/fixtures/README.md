## Golden Cases (Ground Truth)

Place your real benchmark judgments in:

- `scripts/fixtures/files/`

Then register each file in:

- `scripts/fixtures/reading-ground-truth.json`

Each fixture should contain:

- `verdictKeywords`: keywords that MUST appear in extracted text
- `caseNumberContains`: expected case number fragment
- `amountContains`: expected amount/currency tokens
- `mustContainAll`: required critical terms that must exist

Run:

- `pnpm eval:reading`

The latest report is written to:

- `scripts/reports/reading-last-report.json`

Use this report as a release gate: no production rollout if pass rate is below required threshold.
