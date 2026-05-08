import { InvestigatorResult, InvestigatorResultSchema } from "./agentContracts";

type InvokeJson = (prompt: string) => Promise<unknown>;

function normalizeMoneyItems(data: InvestigatorResult): InvestigatorResult {
  const normalized = data.moneyItems.map((m) => {
    const cleaned = (m.value || "").replace(/[^\d.,\-]/g, "").trim();
    return { ...m, value: cleaned || m.value };
  });
  return { ...data, moneyItems: normalized };
}

export async function runInvestigatorAgent(params: {
  fullText: string;
  eofTail: string;
  invokeJson: InvokeJson;
}): Promise<InvestigatorResult> {
  const prompt = `أنت "وكيل التحقيق" القانوني. مهمتك استخراج الحقائق الصلبة فقط بدون أي استنتاج إنشائي.

قواعد إلزامية:
1) اعتمد فقط على النص المعطى.
2) كل حقل يجب أن يحتوي evidenceQuote في trace، وإلا ضع verified=false.
3) ركّز على منطوق الحكم في نهاية النص وEOF tail.
4) لا تخترع أسماء أو أرقام أو مواد.

أعد JSON فقط بهذا الشكل:
{
  "finalVerdictText": "",
  "judgmentDate": "",
  "court": "",
  "caseNumber": "",
  "partyNames": ["..."],
  "moneyItems": [{"value":"", "currency":"شيكل", "role":"awarded", "evidenceQuote":"", "verified":true}],
  "disputeIssues": ["..."],
  "confidenceScore": 0.0,
  "trace": [{"field":"finalVerdictText","value":"...","evidenceQuote":"...","sourceHint":"tail","verified":true}],
  "warnings": []
}

## النص الكامل:
${params.fullText.slice(0, 120000)}

## EOF tail (أولوية قصوى):
${params.eofTail.slice(-45000)}`;

  try {
    const raw = await params.invokeJson(prompt);
    const parsed = InvestigatorResultSchema.safeParse(raw);
    if (!parsed.success) {
      return InvestigatorResultSchema.parse({
        confidenceScore: 0,
        warnings: ["investigator-parse-failed"],
      });
    }
    return normalizeMoneyItems(parsed.data);
  } catch {
    return InvestigatorResultSchema.parse({
      confidenceScore: 0,
      warnings: ["investigator-call-failed"],
    });
  }
}
