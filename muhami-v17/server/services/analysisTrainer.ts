import fetch from "node-fetch";
import { nanoid } from "nanoid";
import { generateEmbeddings, NAMESPACE_STYLES, upsertVectors } from "./pinecone";

const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";

export async function learnFromReferencePair(params: {
  taskType: string;
  generatedText: string;
  referenceText: string;
  notes?: string;
}) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not configured");

  const prompt = `أنت مدرب صياغة قانونية فلسطينية.
قارن بين نص مولد ونص مرجعي حقيقي، واستخرج دروس تدريب قابلة للتطبيق فوراً.

نوع المهمة: ${params.taskType}
ملاحظات إضافية: ${params.notes || "لا يوجد"}

## النص المولد
${params.generatedText}

## النص المرجعي الحقيقي
${params.referenceText}

أعد JSON فقط:
{
  "docType": "appeal|lawsuit|response|defenses|general",
  "openingStyle": "افتتاحية أقوى مستخلصة",
  "closingStyle": "ختامية مستخلصة",
  "structure": "هيكل فقرات وعناوين",
  "keyPhrases": "عبارات قوية مفصولة بـ ||",
  "improvements": "أهم 5 تحسينات عملية",
  "antiPatterns": "أخطاء يجب تجنبها",
  "groundingRules": "قواعد إلزامية للربط بالمادة/النقض/الاقتباس"
}`;

  const response = await fetch(DEEPSEEK_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_tokens: 1400,
      stream: false,
    }),
  });
  if (!response.ok) throw new Error(`trainer llm error: ${response.status}`);
  const data: any = await response.json();
  const raw = data?.choices?.[0]?.message?.content || "{}";
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("trainer parse failed");
  const parsed = JSON.parse(jsonMatch[0]);

  const docType = String(parsed.docType || params.taskType || "general");
  const openingStyle = String(parsed.openingStyle || "");
  const closingStyle = String(parsed.closingStyle || "");
  const structure = String(parsed.structure || "");
  const keyPhrases = String(parsed.keyPhrases || "");
  const improvements = String(parsed.improvements || "");
  const antiPatterns = String(parsed.antiPatterns || "");
  const groundingRules = String(parsed.groundingRules || "");

  const styleText = [
    `نوع المهمة: ${docType}`,
    `افتتاح: ${openingStyle}`,
    `ختام: ${closingStyle}`,
    `هيكل: ${structure}`,
    `عبارات قوية: ${keyPhrases}`,
    `تحسينات: ${improvements}`,
    `أنماط ممنوعة: ${antiPatterns}`,
    `قواعد تسبيب/استشهاد: ${groundingRules}`,
  ].join(" | ");

  const [embedding] = await generateEmbeddings([styleText]);
  await upsertVectors([{
    id: `train_style_${nanoid(10)}`,
    values: embedding,
    metadata: {
      docType,
      openingStyle,
      closingStyle,
      structure,
      keyPhrases,
      sourceType: "admin-training",
      improvements,
      antiPatterns,
      groundingRules,
      text: styleText,
      category: "style",
      filename: `training-${docType}`,
    } as any,
  }], NAMESPACE_STYLES);

  return {
    docType,
    improvements,
    antiPatterns,
    groundingRules,
  };
}
