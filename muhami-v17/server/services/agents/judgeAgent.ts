import { AdvocateDraft, InvestigatorResult, JudgeResult, JudgeResultSchema, ReviewerResult } from "./agentContracts";

type InvokeText = (prompt: string) => Promise<string>;

export async function runJudgeAgent(params: {
  investigator: InvestigatorResult;
  approvedDraft: AdvocateDraft;
  reviewer: ReviewerResult;
  userRequest: string;
  invokeText: InvokeText;
}): Promise<JudgeResult> {
  const prompt = `أنت "وكيل الصياغة النهائية (Judge)" بصياغة المحاكم الفلسطينية.
مهمتك إعادة صياغة المسودة النهائية فقط دون إدخال أي وقائع أو أرقام جديدة.

قواعد إلزامية:
1) يمنع إضافة أي مادة/حكم/رقم غير موجود في approvedDraft.
2) الصياغة تكون بلغة قانونية رصينة قابلة للإيداع.
3) إذا وجدت نقطة خطر من Reviewer أضفها كتنبيه مهني موجز في نهاية النص.

طلب المستخدم:
${params.userRequest}

حقائق Investigator:
${JSON.stringify(params.investigator)}

المسودة المعتمدة:
${JSON.stringify(params.approvedDraft)}

ملاحظات Reviewer:
${JSON.stringify(params.reviewer)}

أعد نصاً نهائياً فقط.`;

  try {
    const finalDraft = await params.invokeText(prompt);
    const riskFlags = params.reviewer.issues.filter(i => i.severity !== "low").map(i => i.message).slice(0, 5);
    return JudgeResultSchema.parse({
      finalDraft: (finalDraft || "").trim(),
      finalRiskFlags: riskFlags,
    });
  } catch {
    return JudgeResultSchema.parse({
      finalDraft: "",
      finalRiskFlags: ["judge-call-failed"],
    });
  }
}
