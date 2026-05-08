import { AdvocateDraft, AdvocateDraftSchema, InvestigatorResult, RetrievalSource } from "./agentContracts";

type InvokeJson = (prompt: string) => Promise<unknown>;

function buildSourcesContext(sources: RetrievalSource[]): string {
  if (!sources.length) return "";
  return sources.slice(0, 10).map((s, i) => {
    return `(${i + 1}) [${s.category}] ${s.filename}\n${(s.text || "").slice(0, 900)}`;
  }).join("\n\n");
}

export async function runAdvocateAgent(params: {
  investigator: InvestigatorResult;
  clientRole: "worker_agent" | "employer_agent" | "neutral";
  retrievedSources: RetrievalSource[];
  reviewerFeedback?: string[];
  invokeJson: InvokeJson;
}): Promise<AdvocateDraft> {
  const prompt = `أنت "وكيل الاستشارة" القانوني.
ابنِ دفوعاً قانونية فقط من الحقائق الموثقة + المصادر المسترجعة.

قواعد إلزامية:
1) كل دفع يجب أن يتضمن: fact -> legalRule -> precedent -> application -> requestedRelief.
2) لكل دفع citations[] (مادة/حكم/مصدر + quoteSnippet حرفي).
3) لا تستخدم أي رقم مادة أو حكم غير موجود في المصادر.
4) صفة المستخدم: ${params.clientRole}.
5) إن وُجدت ملاحظات من Reviewer التزم بها حرفياً.

Reviewer feedback:
${(params.reviewerFeedback || []).join("\n") || "لا يوجد"}

Investigator facts:
${JSON.stringify(params.investigator)}

Retrieved legal sources:
${buildSourcesContext(params.retrievedSources)}

أعد JSON فقط:
{
  "strategySummary": "",
  "defenses": [
    {
      "title": "",
      "fact": "",
      "legalRule": "",
      "precedent": "",
      "application": "",
      "requestedRelief": "",
      "citations": [{"type":"article","reference":"","quoteSnippet":"","sourceName":""}]
    }
  ],
  "openRisks": []
}`;

  try {
    const raw = await params.invokeJson(prompt);
    const parsed = AdvocateDraftSchema.safeParse(raw);
    if (!parsed.success) {
      return AdvocateDraftSchema.parse({
        strategySummary: "",
        defenses: [],
        openRisks: ["advocate-parse-failed"],
      });
    }
    return parsed.data;
  } catch {
    return AdvocateDraftSchema.parse({
      strategySummary: "",
      defenses: [],
      openRisks: ["advocate-call-failed"],
    });
  }
}
