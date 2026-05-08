import fs from "fs/promises";
import path from "path";
import { extractTextFromUploadedFile } from "../server/services/fileProcessor";

type Fixture = {
  filename: string;
  expected: {
    verdictKeywords: string[];
    caseNumberContains?: string;
    amountContains?: string[];
    mustContainAll?: string[];
  };
};

function containsAny(text: string, needles: string[]): boolean {
  const t = (text || "").toLowerCase();
  return needles.some(n => t.includes((n || "").toLowerCase()));
}

async function main() {
  const fixturesPath = path.resolve(process.cwd(), "scripts/fixtures/reading-ground-truth.json");
  const raw = await fs.readFile(fixturesPath, "utf8");
  const fixtures = JSON.parse(raw) as Fixture[];
  const minPassRate = Number(process.env.READING_EVAL_MIN_PASS_RATE || 85);
  let pass = 0;
  let total = 0;
  const details: Array<{
    filename: string;
    ok: boolean;
    verdictOk: boolean;
    caseNoOk: boolean;
    amountOk: boolean;
    allRequiredOk: boolean;
  }> = [];

  for (const fx of fixtures) {
    total += 1;
    const filePath = path.resolve(process.cwd(), "scripts/fixtures/files", fx.filename);
    let buf: Buffer;
    try {
      buf = await fs.readFile(filePath);
    } catch {
      console.log(`SKIP | ${fx.filename} | file not found in scripts/fixtures/files`);
      total -= 1;
      continue;
    }
    const text = await extractTextFromUploadedFile(buf, fx.filename);
    const verdictOk = containsAny(text, fx.expected.verdictKeywords);
    const caseNoOk = fx.expected.caseNumberContains ? text.includes(fx.expected.caseNumberContains) : true;
    const amountOk = fx.expected.amountContains?.length ? containsAny(text, fx.expected.amountContains) : true;
    const allRequiredOk = (fx.expected.mustContainAll || []).every((x) => text.includes(x));
    const ok = verdictOk && caseNoOk && amountOk && allRequiredOk;
    if (ok) pass += 1;
    console.log(`${ok ? "PASS" : "FAIL"} | ${fx.filename} | verdict=${verdictOk} case=${caseNoOk} amount=${amountOk} required=${allRequiredOk}`);
    details.push({ filename: fx.filename, ok, verdictOk, caseNoOk, amountOk, allRequiredOk });
  }

  const rate = total ? Math.round((pass / total) * 100) : 0;
  const report = {
    timestamp: new Date().toISOString(),
    total,
    pass,
    passRate: rate,
    minPassRate,
    ok: rate >= minPassRate,
    details,
  };
  const reportsDir = path.resolve(process.cwd(), "scripts/reports");
  await fs.mkdir(reportsDir, { recursive: true });
  await fs.writeFile(
    path.join(reportsDir, "reading-last-report.json"),
    JSON.stringify(report, null, 2),
    "utf8"
  );

  console.log(`\nReading Ground Truth: ${pass}/${total} (${rate}%) | required >= ${minPassRate}%`);
  console.log(`Report saved: scripts/reports/reading-last-report.json`);
  if (rate < minPassRate) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
