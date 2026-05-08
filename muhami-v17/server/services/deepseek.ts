import fetch from "node-fetch";
import { searchLegalDocuments, DocumentMetadata, searchPrinciples, searchStyles, generateEmbeddings, upsertVectors, NAMESPACE_PRINCIPLES } from "./pinecone";
import {
  LEGAL_ASSISTANT_SYSTEM_PROMPT,
  buildStep1Prompt,
  buildStep1EofTailPrompt,
  extractEofTail,
  classifyUploadedDoc,
  buildSessionAuthorityBlock,
  buildStep2ProtocolFooter,
  buildFinalWritingProtocolFooter,
  type SessionAuthorityDoc,
} from "./promptBuilder";
import { runMultiAgentPipeline } from "./multiAgentOrchestrator";
import { AgentProgressEvent } from "./agents/agentContracts";
import { nanoid } from "nanoid";
import { searchOfficialLegalSources } from "./officialSources";

const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";
const RESPONSE_CACHE_TTL_MS = 2 * 60 * 1000;
const responseCache = new Map<string, { response: string; sources: SearchResult[]; ts: number }>();

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
type ReasoningMode = "standard" | "advanced";
const STABLE_MODE = process.env.STABLE_MODE !== "false";
/** يفعّل اختيار «متقدم» من الواجهة حتى مع STABLE_MODE (أطول مهلة/مزيد رموز). الافتراضي: معطّل. */
const ALLOW_ADVANCED_REASONING = process.env.ALLOW_ADVANCED_REASONING === "true";

function effectiveReasoningMode(requested?: ReasoningMode): ReasoningMode {
  const want: ReasoningMode = requested === "advanced" ? "advanced" : "standard";
  if (STABLE_MODE && !ALLOW_ADVANCED_REASONING) return "standard";
  return want;
}

interface SearchResult {
  text: string;
  filename: string;
  category: string;
  articleNumber?: string;
  caseType?: string;
  score: number;
  sourceUrl?: string;
}

type ClientRole = "worker_agent" | "employer_agent" | "neutral";

function detectClientRole(userRequest: string): ClientRole {
  const q = (userRequest || "").toLowerCase();
  if (/(وكيل العامل|بالوكالة عن العامل|امثل العامل|أمثل العامل|عن العامل|حقوق العامل)/i.test(q)) return "worker_agent";
  if (/(وكيل صاحب العمل|بالوكالة عن صاحب العمل|امثل صاحب العمل|أمثل صاحب العمل|عن صاحب العمل)/i.test(q)) return "employer_agent";
  return "neutral";
}

function classifyPrincipleSubject(text: string): string {
  const t = (text || "").toLowerCase();
  if (/(مخالصة|إبراء|إسقاط الحق|تنازل)/i.test(t)) return "بطلان المخالصة";
  if (/(فصل تعسفي|تعويض.*فصل|إنهاء خدمات)/i.test(t)) return "التعويض عن الفصل التعسفي";
  if (/(تقادم|سقوط الحق|مدة التقادم)/i.test(t)) return "تقادم الحقوق العمالية";
  if (/(عبء الإثبات|البينة الأولية|نقل عبء الإثبات)/i.test(t)) return "انتقال عبء الإثبات";
  if (/(وزن البينة|فساد الاستدلال|قصور التسبيب)/i.test(t)) return "وزن البينة والتسبيب";
  return "مبدأ قانوني عام";
}

function detectDraftRequestType(userRequest: string): "appeal" | "response" | "lawsuit" | "general" {
  if (/(استئناف)/i.test(userRequest)) return "appeal";
  if (/(جوابية|رد على لائحة)/i.test(userRequest)) return "response";
  if (/(لائحة دعوى|اكتب.*دعوى)/i.test(userRequest)) return "lawsuit";
  return "general";
}

function detectFileTaskIntent(userRequest: string): "drafting" | "analysis" {
  const q = (userRequest || "").trim();
  const strongDrafting =
    /(اكتب|صياغة|حرر|أنشئ|أعد|جهز)\s+.*(استئناف|لائحة|مذكرة|عريضة|طلب)|(^|\s)(لائحة استئناف|لائحة جوابية|لائحة دعوى)(\s|$)/i.test(q);
  const analysisLike =
    /(حلل|تحليل|استخرج|لخص|قيّم|افحص|راجع الحكم|نقاط القوة|نقاط الضعف|دفوع|ما رأيك)/i.test(q);
  if (strongDrafting) return "drafting";
  if (analysisLike) return "analysis";
  // Default for file workflows: analysis first, never implicit drafting.
  return "analysis";
}

function buildFastGreetingReply(): string {
  return "مرحباً بك 🌟\nأنا جاهز لمساعدتك قانونياً. أرسل سؤالك أو ارفع ملف القضية، وأنا أقدّم لك تحليلاً دقيقاً مدعوماً بالنصوص القانونية وقرارات النقض.";
}

function buildDirectAnalysisResponse(
  fileData: Awaited<ReturnType<typeof step1_ReadFile>>,
  analysis: Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>> | null,
  principlesContext: string,
  clientRole: ClientRole
): string {
  return `
تحليل القضية (وضع تحليلي محايد ثم تموضع استراتيجي) — صفة المستخدم: ${clientRole}

أولاً: خلاصة الملف
- المحكمة: ${fileData.courtName || "غير محدد"}
- رقم القضية: ${fileData.caseNumber || "غير محدد"}
- تاريخ الحكم: ${fileData.dateOfJudgment || "غير محدد"}
- منطوق الحكم: ${fileData.verdict || "غير واضح"}

ثانياً: الطلبات مقابل النتيجة
${analysis?.gapAnalysis || "لم تتوفر فجوة واضحة في المعالجة الحالية."}

ثالثاً: أقوى الدفوع القانونية
${analysis?.strongDefenses || "لم تُستخرج دفوع قوية بشكل كافٍ؛ يلزم تعزيز البينات أو السوابق."}

رابعاً: مهاجمة تسبيب الحكم
${analysis?.attackOnCourtReasoning || "لا يوجد تسبيب مفصل كافٍ للهجوم في هذه المرحلة."}

خامساً: أخطاء قانونية وبيّنات أغفلتها المحكمة
${analysis?.legalErrors || "لا يوجد رصد كافٍ."}
${analysis?.missingEvidence || ""}

سادساً: مبادئ النقض المنطبقة (من المكتبة المتراكمة)
${principlesContext || "لا توجد مبادئ مسترجعة لهذه الواقعة حالياً."}

سابعاً: التوصية العملية
${analysis?.recommendedStrategy || "قبل الصياغة، أعد تدقيق الطلبات والبينات الحاسمة وحدد هدفك: استئناف/جوابية/دعوى."}
`.trim();
}

function isSimpleLegalQuery(query: string): boolean {
  const q = (query || "").trim();
  if (!q) return true;
  if (q.length < 90 && !/(استئناف|لائحة|مرافعة|تحليل|دفوع|قرار نقض|صياغة)/i.test(q)) return true;
  return false;
}

function getResponseCacheKey(userMessage: string, contextText: string): string {
  const keyBase = `${userMessage.trim().toLowerCase()}::${contextText.slice(0, 1800).toLowerCase()}`;
  return keyBase;
}

function buildPrinciplesLexicon(
  principles: Array<{ principle: string; legalTerms: string; subject: string; rulingNumber: string; rulingYear: string }>
): string {
  const terms = new Set<string>();
  for (const p of principles) {
    const raw = `${p.legalTerms || ""}||${p.subject || ""}`;
    raw.split("||").map(s => s.trim()).filter(Boolean).forEach(t => terms.add(t));
    const snippet = (p.principle || "").split(/[،.]/).map(s => s.trim()).filter(Boolean).slice(0, 2);
    snippet.forEach(s => terms.add(s));
  }
  const arr = Array.from(terms).slice(0, 14);
  if (!arr.length) return "";
  return arr.map((t, i) => `${i + 1}) ${t}`).join("\n");
}

function buildHardDraftingSystemInstruction(
  docType: string,
  requestType: "appeal" | "response" | "lawsuit" | "general",
  clientRole: ClientRole,
  principles: Array<{ principle: string; legalTerms: string; subject: string; rulingNumber: string; rulingYear: string }>
): string {
  const lexicon = buildPrinciplesLexicon(principles);
  return `
تعليمات إلزامية صارمة للكتابة الاحترافية (Hard Enforcement Mode):
1) اكتب بصياغة محامٍ ممارس أمام المحاكم الفلسطينية وليس بأسلوب أكاديمي/تعليمي.
2) التزم حرفياً بهيكل النموذج المرفوع لنوع الوثيقة: ${docType} (${requestType}).
3) استخدم مصطلحات النقض العملية داخل السياق: "والقول بخلاف ذلك لا يستقيم"، "مردود عليه"، "خالف وزن البينة"، "قصور في التسبيب"، "فساد الاستدلال".
4) كل دفع يجب أن يتضمن:
   - واقعة/اقتباس من الملف،
   - مادة قانونية مرقمة (خصوصاً البينات/الأصول عند الانطباق)،
   - سابقة نقض بصيغة: "وعملاً بما استقرت عليه محكمة النقض في الحكم رقم ...".
5) ممنوع توليد نص عام إنشائي. المطلوب مذكرة/لائحة عملية قابلة للتقديم.
5bis) إذا وُجد في السياق نموذج من مكتبة النظام: التزم عناوينه وتسلسل فقراته؛ واذكر صراحة مرة على الأقل اسم ملف نموذج أو قانون أو نقض من السياق اعتمدت عليه.
6) clientRole الحالي: ${clientRole}.
${lexicon ? `\nقاموس مصطلحات مستخلصة من قرارات النقض المرفوعة (استخدمها عند الانطباق):\n${lexicon}` : ""}
`.trim();
}

function extractLegalRefs(text: string): { articles: string[]; rulings: string[] } {
  const t = text || "";
  const articleMatches = Array.from(t.matchAll(/(?:المادة|مادة)\s*\(?\s*(\d+)\s*\)?/gi)).map(m => m[1]);
  const rulingMatches = Array.from(t.matchAll(/(?:قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,4}\/\d{1,4}|\d{1,6})/gi)).map(m => m[1]);
  return {
    articles: Array.from(new Set(articleMatches)),
    rulings: Array.from(new Set(rulingMatches)),
  };
}

function buildCitationViolations(responseText: string, contextText: string): string[] {
  const violations: string[] = [];
  const resp = responseText || "";
  const ctx = contextText || "";
  if (!resp.trim() || !ctx.trim()) return violations;

  const rulingRefs = Array.from(resp.matchAll(/(?:قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,6}\/\d{1,6}|\d{1,6})/gi)).map(m => m[1]);
  for (const rr of Array.from(new Set(rulingRefs))) {
    if (!ctx.includes(rr)) violations.push(`رقم قرار غير موثق في السياق: ${rr}`);
  }

  const articleRefs = Array.from(resp.matchAll(/(?:المادة|مادة)\s*\(?\s*(\d+)\s*\)?/gi)).map(m => m[1]);
  for (const ar of Array.from(new Set(articleRefs))) {
    if (!new RegExp(`(?:المادة|مادة)\\s*\\(?\\s*${ar}\\s*\\)?`, "i").test(ctx)) {
      violations.push(`رقم مادة غير موثق في السياق: ${ar}`);
    }
  }

  const officialCitations = /(?:maqam\.najah\.edu|mjr\.ogb\.gov\.ps|الرابط الرسمي)/i.test(resp);
  if (officialCitations && !/[\"“”«»].+?[\"“”«»]/.test(resp)) {
    violations.push("استشهاد رسمي بدون اقتباس حرفي بين علامات تنصيص.");
  }

  return violations;
}

async function enforceCitationAccuracy(
  responseText: string,
  contextText: string,
  userRequest: string,
  apiKey: string
): Promise<string> {
  const violations = buildCitationViolations(responseText, contextText);
  if (!violations.length) return responseText;

  const prompt = `راجع النص التالي مراجعة تحقق نهائي إلزامية.
المخالفات المكتشفة:
${violations.map(v => `- ${v}`).join("\n")}

قواعد الإصلاح:
1) احذف أي رقم قرار/مادة غير موجود في السياق.
2) عند الاستشهاد بمصدر رسمي: أضف اقتباساً حرفياً بين علامتي تنصيص + الرابط الرسمي.
3) لا تضف أي معلومة من خارج السياق.
4) حافظ على قوة الصياغة القانونية.

## طلب المستخدم
${userRequest}

## السياق الموثق
${contextText}

## النص الحالي
${responseText}`;

  try {
    const res = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        max_tokens: 2600,
        stream: false,
      }),
    });
    if (!res.ok) return responseText;
    const data: any = await res.json();
    const revised = data.choices?.[0]?.message?.content;
    return revised && revised.trim() ? revised : responseText;
  } catch {
    return responseText;
  }
}

async function enforceGroundedDrafting(
  draftText: string,
  legalContext: string,
  principlesContext: string,
  userRequest: string,
  apiKey: string
): Promise<string> {
  const refs = extractLegalRefs(draftText);
  const hasMinGrounding = refs.articles.length > 0 || refs.rulings.length > 0;
  if (hasMinGrounding) return draftText;

  const prompt = `راجع النص التالي مراجعة قانونية إلزامية:
- أضف استشهادات قانونية رقمية (مواد) من السياق فقط.
- أضف استشهاد مبدأ/قرار نقض من السياق فقط.
- لا تغيّر الوقائع.
- لا تضف أي رقم غير موجود في السياق.

## طلب المستخدم
${userRequest}

## السياق القانوني
${legalContext}

## سياق المبادئ
${principlesContext}

## النص المطلوب تحسينه
${draftText}`;

  try {
    const res = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.1,
        max_tokens: 2200,
        stream: false,
      }),
    });
    if (!res.ok) return draftText;
    const data: any = await res.json();
    const revised = data.choices?.[0]?.message?.content;
    return (revised && revised.trim()) ? revised : draftText;
  } catch {
    return draftText;
  }
}

const LIBRARY_FILENAME_NOTICE = `
---
**تنبيه جودة:** لم يُرصد في هذا الرد ذكراً صريحاً لاسم أحد ملفات المكتبة المسترجعة كمرجع. يُنصح بإعادة الصياغة مع الإشارة إلى ملف المصدر (نموذج، قانون، أو حكم) عند كل استشهاد، وفق بروتوكول الالتزام بمكتبة النظام.`.trim();

/** إزالة تنبيه المكتبة الملحق لقياس ما إذا كان النموذج ذكر ملفاً قبل الإلحاق */
export function stripLibraryGroundingNotice(response: string): string {
  const t = response || "";
  const marker = "\n\n---\n**تنبيه جودة:**";
  const i = t.indexOf(marker);
  if (i === -1) return t;
  return t.slice(0, i).trimEnd();
}

function normalizeForFilenameMatch(s: string): string {
  return (s || "")
    .replace(/[\u064A\u0649]/g, "ي")
    .replace(/[\u0623\u0625\u0622]/g, "ا")
    .toLowerCase();
}

/** هل يذكر النص اسم ملف (أو جزءاً مميزاً منه) من مصادر المكتبة؟ */
export function responseMentionsAnyLibrarySource(response: string, sources: SearchResult[]): boolean {
  if (!sources?.length) return true;
  const r = normalizeForFilenameMatch(response);
  for (const s of sources) {
    const raw = (s.filename || "").replace(/\.(pdf|docx?)$/i, "").trim();
    if (raw.length < 4) continue;
    const n = normalizeForFilenameMatch(raw);
    if (n.length >= 5 && r.includes(n)) return true;
    const parts = n.split(/[\s_/\\()[\]،,]+/).filter(p => p.length >= 4);
    if (parts.length >= 2) {
      const hit = parts.filter(p => r.includes(p));
      if (hit.length >= 2) return true;
    } else if (parts.length === 1 && r.includes(parts[0])) {
      return true;
    }
  }
  return false;
}

/** إلحاق تنبيه جودة فقط — لا يوقف الإخراج */
export function applyLibrarySourceGroundingNotice(response: string, sources: SearchResult[]): string {
  const text = (response || "").trim();
  if (!text || !sources?.length) return response || "";
  if (text.length < 100) return response;
  if (/\*\*تنبيه جودة:\*\*\s*لم يُرصد/.test(text)) return response;
  if (responseMentionsAnyLibrarySource(text, sources)) return response;
  return `${text}\n\n${LIBRARY_FILENAME_NOTICE}`;
}

/** لمقاييس chat_metrics بعد اكتمال الرد */
export function computeLibraryCitationMetrics(
  response: string,
  sources: SearchResult[],
): { libraryFilenameCited: boolean | null; libraryNoticeAppended: boolean | null } {
  const src = sources || [];
  if (!src.length) return { libraryFilenameCited: null, libraryNoticeAppended: null };
  const body = stripLibraryGroundingNotice(response || "");
  if (body.length < 100) return { libraryFilenameCited: null, libraryNoticeAppended: null };
  return {
    libraryFilenameCited: responseMentionsAnyLibrarySource(body, src),
    libraryNoticeAppended: /\*\*تنبيه جودة:\*\*\s*لم يُرصد/.test(response || ""),
  };
}

function buildLibraryManifestSystemMessage(results: SearchResult[]): string {
  if (!results?.length) return "";
  const lines: string[] = [];
  lines.push("## قائمة مصادر مكتبة النظام المرفقة في هذه الجلسة (التزام تنفيذي)");
  lines.push("يجب أن يظهر في إجابتك — حيث ينطبق الموضوع — استناد صريح إلى واحد أو أكثر من هذه الملفات (ذكر اسم الملف + اقتباس أو رقم مادة/قرار من مقطعه). لا تتجاهل نموذجاً أو قانوناً أو حكماً ورد مقطعه أدناه في السياق إذا كان له صلة بالسؤال.");
  const cap = 18;
  let n = 0;
  for (const r of results) {
    if (n >= cap) break;
    const cat = (r.category || "").toLowerCase();
    const label =
      cat === "templates" || cat === "template" ? "نموذج"
      : cat === "laws" || cat === "law" ? "قانون"
      : cat === "rulings" || cat === "ruling" ? "حكم/نقض"
      : cat === "books" || cat === "book" ? "كتاب"
      : "مصدر";
    const name = (r.filename || "ملف").replace(/\.(pdf|docx?)$/i, "");
    lines.push(`- [${label}] ${name}`);
    n++;
  }
  lines.push("إن لم يكن أي مقطع من المكتبة منطبقاً، اذكر ذلك صراحة بدلاً من الاستشهاد العام بدون مصدر.");
  return lines.join("\n");
}

function buildContext(results: SearchResult[]): string {
  if (!results.length) return "";

  const templates = results.filter(r => r.category === 'templates' || r.category === 'template');
  const rulings = results.filter(r =>
    r.category === 'rulings' || r.category === 'ruling' ||
    r.filename?.includes('نقض') || r.filename?.includes('حكم') || r.filename?.includes('قرار')
  );
  const laws = results.filter(r =>
    (r.category === 'laws' || r.category === 'law' || r.category === 'books') &&
    !rulings.includes(r)
  );
  const others = results.filter(r => !templates.includes(r) && !rulings.includes(r) && !laws.includes(r));

  const contextParts: string[] = [];
  contextParts.push("╔══════════════════════════════════════════════════════╗");
  contextParts.push("║          السياق القانوني المرجعي للإجابة            ║");
  contextParts.push("╚══════════════════════════════════════════════════════╝");
  contextParts.push("⚠️ تعليمات إلزامية: استخدم فقط ما يلي من مصادر. لا تخترع مواد أو أرقام قرارات غير موجودة هنا.");
  contextParts.push("");

  // 1️⃣ قرارات النقض - الأهم للاستشهاد
  if (rulings.length > 0) {
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    contextParts.push("📜 قرارات محكمة النقض الفلسطينية");
    contextParts.push("التعليمات: اذكر رقم كل قرار واقتبس منه نصاً حرفياً في كل دفع مناسب");
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    rulings.forEach((r, i) => {
      const name = r.filename?.replace('.pdf', '').replace('.docx', '') || `قرار ${i + 1}`;
      contextParts.push(`\n▶ ${name}:`);
      if (r.sourceUrl) contextParts.push(`الرابط الرسمي: ${r.sourceUrl}\nتعليمات إلزامية: لا تذكر هذا المرجع إلا مع اقتباس حرفي منه.`);
      contextParts.push(r.text.trim());
    });
    contextParts.push("");
  }

  // 2️⃣ القوانين والنصوص التشريعية
  if (laws.length > 0) {
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    contextParts.push("⚖️ النصوص القانونية والتشريعية");
    contextParts.push("التعليمات: استشهد بأرقام المواد الواردة هنا بالضبط. لا تضف مواد من خارج هذا السياق.");
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    laws.forEach((r, i) => {
      const ref = r.articleNumber ? `المادة (${r.articleNumber}) — ` : '';
      const name = r.filename?.replace('.pdf', '').replace('.docx', '') || `مصدر ${i + 1}`;
      contextParts.push(`\n▶ ${ref}${name}:`);
      if (r.sourceUrl) contextParts.push(`الرابط الرسمي: ${r.sourceUrl}\nتعليمات إلزامية: الاستشهاد يكون بنص حرفي + رابط.`);
      contextParts.push(r.text.trim());
    });
    contextParts.push("");
  }

  // 3️⃣ النماذج القانونية — هيكل وصياغة ملزمة عند الصياغة
  if (templates.length > 0) {
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    contextParts.push("📋 نماذج من مكتبة النظام (هيكل وأسلوب ملزمان عند طلب لائحة/استئناف/طلب)");
    contextParts.push("التعليمات: التزم ترتيب الأقسام والعناوين والصياغة القانونية كما في النموذج؛ استبدل الأسماء والأرقام والوقائع فقط ببيانات القضية الحالية من الملف المرفوع. لا تُهمل هذا القسم إذا كان طلب المستخدم يتضمن كتابة وثيقة.");
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    templates.forEach((r, i) => {
      const name = r.filename?.replace('.pdf', '').replace('.docx', '') || `نموذج ${i + 1}`;
      contextParts.push(`\n▶ ${name}:`);
      contextParts.push(r.text.trim());
    });
    contextParts.push("");
  }

  // 4️⃣ مصادر أخرى
  if (others.length > 0) {
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    contextParts.push("📚 مصادر تكميلية");
    contextParts.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    others.forEach((r, i) => {
      const name = r.filename?.replace('.pdf', '').replace('.docx', '') || `مصدر ${i + 1}`;
      contextParts.push(`\n▶ ${name}:`);
      contextParts.push(r.text.trim());
    });
  }

  contextParts.push("\n╔══════════════════════════════════════════════════════╗");
  contextParts.push("║  نهاية السياق — ابدأ الآن بالإجابة بناءً على ما سبق ║");
  contextParts.push("╚══════════════════════════════════════════════════════╝\n");

  return contextParts.join("\n");
}

/**
 * تحديد القانون المنطبق على القضية بدقة
 * يُستخدم لفلترة نتائج Pinecone ومنع خلط القوانين
 */
function detectApplicableLaw(query: string): {
  caseType: "criminal" | "civil" | "administrative";
  lawKeywords: string[];
  excludeKeywords: string[];
} {
  if (/(عمالي|عمل|أجر|راتب|فصل تعسفي|عامل|صاحب عمل|عمالية|مكافأة نهاية|بدل إشعار|ساعات إضافية|إجازة سنوية|عقد عمل|قانون العمل)/i.test(query)) {
    return {
      caseType: "civil",
      lawKeywords: ["قانون العمل", "عمل", "عامل", "أجر", "مكافأة", "إشعار", "فصل"],
      excludeKeywords: ["أحوال شخصية", "زواج", "طلاق", "نفقة", "ميراث", "جزائي", "عقوبات"],
    };
  }
  if (/(أحوال شخصية|زواج|طلاق|نفقة|حضانة|ميراث|تركة|وصية|مهر)/i.test(query)) {
    return {
      caseType: "civil",
      lawKeywords: ["أحوال شخصية", "زواج", "طلاق", "نفقة", "حضانة", "ميراث"],
      excludeKeywords: ["عمل", "عامل", "تجاري", "شركة", "جزائي"],
    };
  }
  if (/(جزائي|جنائي|جريمة|عقوبة|حبس|سرقة|اختلاس|اعتداء|جنحة|جناية|تهمة|قانون العقوبات)/i.test(query)) {
    return {
      caseType: "criminal",
      lawKeywords: ["جزائي", "عقوبات", "جريمة", "عقوبة", "حبس"],
      excludeKeywords: ["مدني", "عمل", "أحوال شخصية", "تجاري"],
    };
  }
  if (/(تجاري|شركة|شريك|ديون تجارية|سند|كفالة|إفلاس|تصفية)/i.test(query)) {
    return {
      caseType: "civil",
      lawKeywords: ["تجاري", "شركات", "ديون", "كفالة"],
      excludeKeywords: ["أحوال شخصية", "جزائي", "عمل"],
    };
  }
  if (/(عقار|أرض|قطعة|ملكية|إيجار|تسجيل|طابو|مشاع|حيازة)/i.test(query)) {
    return {
      caseType: "civil",
      lawKeywords: ["عقار", "أرض", "ملكية", "إيجار", "تسجيل"],
      excludeKeywords: ["أحوال شخصية", "جزائي", "عمل"],
    };
  }
  if (/(إداري|حكومي|وزارة|موظف حكومي|قرار إداري)/i.test(query)) {
    return {
      caseType: "administrative",
      lawKeywords: ["إداري", "حكومي", "وزارة"],
      excludeKeywords: ["مدني", "جزائي"],
    };
  }
  return { caseType: "civil", lawKeywords: [], excludeKeywords: [] };
}

/**
 * فلترة نتائج Pinecone - يتخلص من النتائج غير المنطبقة على القضية
 */
function filterIrrelevantResults(
  results: SearchResult[],
  lawInfo: ReturnType<typeof detectApplicableLaw>
): SearchResult[] {
  if (lawInfo.excludeKeywords.length === 0) return results;
  return results.filter(r => {
    const text = r.text.toLowerCase();
    const filename = (r.filename || "").toLowerCase();
    if (r.category === "templates" || r.category === "template") return true;
    if (r.category === "rulings" || r.category === "ruling") return true;
    const hasExcluded = lawInfo.excludeKeywords.some(k => text.includes(k) || filename.includes(k));
    const hasRelevant = lawInfo.lawKeywords.length === 0 ||
      lawInfo.lawKeywords.some(k => text.includes(k) || filename.includes(k));
    if (hasExcluded && !hasRelevant) return false;
    return true;
  });
}

export async function searchLegalContext(
  query: string,
  category?: "laws" | "templates" | "rulings" | "books",
  caseType?: "criminal" | "civil" | "administrative"
): Promise<SearchResult[]> {
  try {
  const greetings = ["مرحبا", "أهلا", "السلام", "هاي", "صباح", "مساء", "كيف حالك", "شكرا"];
  const isGreeting = greetings.some(g => query.includes(g));
  if (isGreeting && query.length < 30) return [];

  // ===== الخطوة الأولى: تحديد نوع القضية بدقة مع معلومات الفلترة =====
  const lawInfo = detectApplicableLaw(query);
  let detectedCaseType = caseType || lawInfo.caseType;
  const isArticleLookup = /(?:ما|ماذا)\s*(?:تنص|نص)\s*(?:عليه|على)?\s*(?:المادة|مادة)\s*\d+|(?:المادة|مادة)\s*\d+/i.test(query);

  if (isSimpleLegalQuery(query) && !category) {
    const quick = await searchLegalDocuments(query, {
      topK: 6,
      caseType: isArticleLookup ? undefined : detectedCaseType,
      minScore: isArticleLookup ? 0.16 : 0.24,
      includeRulings: true,
      namespace: "",
    });
    return quick.map(r => ({
      text: r.metadata.text,
      filename: r.metadata.filename,
      category: r.metadata.category,
      articleNumber: r.metadata.articleNumber,
      caseType: r.metadata.caseType,
      score: r.score || 0,
    }));
  }

  // ===== الخطوة الثانية: بناء استعلامات متعددة =====
  // بدل بحث واحد عام، نبحث بعدة استعلامات موازية لنجد كل ما يتعلق بالقضية
  const multiQueries = buildMultiQueries(query, detectedCaseType).slice(0, 4);

  // ===== الخطوة الثالثة: تنفيذ البحث الموازي =====
  const searchPromises = multiQueries.map(q =>
    searchLegalDocuments(q, {
      topK: 4,
      caseType: isArticleLookup ? undefined : detectedCaseType,
      minScore: isArticleLookup ? 0.16 : 0.22,
      includeRulings: true,
      namespace: '',
    })
  );

  // أيضاً نبحث دائماً عن النماذج بشكل مستقل
  const templateSearch = searchLegalDocuments(query, {
    topK: 3,
    category: "templates",
    minScore: 0.20,
    includeRulings: false,
    namespace: '',
  });

  // نبحث دائماً عن قرارات النقض بشكل مستقل
  const rulingsSearch = searchLegalDocuments(query, {
    topK: 4,
    minScore: 0.20,
    includeRulings: true,
    namespace: '',
  });

  const lawsSearch = isArticleLookup
    ? searchLegalDocuments(query, {
      topK: 6,
      category: "laws",
      minScore: 0.14,
      includeRulings: false,
      namespace: "",
    })
    : Promise.resolve([]);

  const booksSearch = isArticleLookup
    ? searchLegalDocuments(query, {
      topK: 6,
      category: "books",
      minScore: 0.14,
      includeRulings: false,
      namespace: "",
    })
    : Promise.resolve([]);

  const officialSearch = /(نقض|حكم|قرارات|محكمة|قانون|تشريع|مادة|المجلة|الجريدة الرسمية)/i.test(query)
    ? searchOfficialLegalSources(query).catch(() => [])
    : Promise.resolve([]);
  const [allSearchResults, officialResultsRaw] = await Promise.all([
    Promise.all([...searchPromises, templateSearch, rulingsSearch, lawsSearch, booksSearch]),
    officialSearch,
  ]);

  // ===== الخطوة الرابعة: دمج النتائج وإزالة التكرار =====
  const seen = new Set<string>();
  const merged: typeof allSearchResults[0] = [];

  // أولوية: قرارات النقض أولاً، ثم القوانين، ثم النماذج، ثم الباقي
  const allFlat = allSearchResults.flat();
  const officialResults = (officialResultsRaw || []).map(o => ({
    text: o.text,
    filename: o.filename,
    category: o.category,
    score: o.score,
    sourceUrl: o.sourceUrl,
  } as SearchResult));

  // فرز: الأعلى score أولاً
  allFlat.sort((a, b) => (b.score || 0) - (a.score || 0));

  for (const r of allFlat) {
    const key = r.metadata?.filename + r.metadata?.text?.slice(0, 80);
    if (!seen.has(key) && r.metadata?.text) {
      seen.add(key);
      merged.push(r);
    }
  }

  // حد أقصى 10 نتائج مدمجة
  const finalResults = merged.slice(0, 10);

  // ===== الخطوة الخامسة: فلترة النتائج غير المنطبقة على نوع القضية =====
  const filteredResults = filterIrrelevantResults(
    finalResults.map(r => ({
      text: r.metadata.text,
      filename: r.metadata.filename,
      category: r.metadata.category,
      articleNumber: r.metadata.articleNumber,
      caseType: r.metadata.caseType,
      score: r.score || 0,
    })),
    lawInfo
  );
  const combined = [...officialResults, ...filteredResults];
  const seenCombined = new Set<string>();
  const finalCombined: SearchResult[] = [];
  for (const r of combined) {
    const k = `${r.filename}:${(r.text || "").slice(0, 90)}`;
    if (!seenCombined.has(k)) {
      seenCombined.add(k);
      finalCombined.push(r);
    }
  }

  console.log(`[MultiSearch] Query types: ${multiQueries.length} | Total found: ${allFlat.length} | After dedup: ${finalResults.length} | After filter: ${filteredResults.length} | Official: ${officialResults.length}`);

  return finalCombined.slice(0, 12);
  } catch (err: any) {
    console.error("[MultiSearch] searchLegalContext failed (continuing with no knowledge-base matches):", err?.message || err);
    return [];
  }
}

/**
 * بناء استعلامات متعددة بناءً على موضوع القضية
 * هذا يحل مشكلة خلط القضايا — كل استعلام يستهدف جانباً محدداً
 */
function buildMultiQueries(query: string, caseType?: string): string[] {
  const queries = [query]; // الاستعلام الأصلي دائماً أول

  // استعلامات عمالية
  if (caseType === "civil" || /(عمل|عامل|فصل|أجر|راتب)/i.test(query)) {
    if (/(فصل تعسفي|فصل من العمل)/i.test(query)) {
      queries.push("فصل تعسفي قانون العمل مكافأة نهاية الخدمة");
      queries.push("بدل الفصل التعسفي حقوق العامل");
    }
    if (/(مكافأة|نهاية الخدمة)/i.test(query)) {
      queries.push("مكافأة نهاية الخدمة حساب قانون العمل");
    }
    if (/(إشعار|إخطار)/i.test(query)) {
      queries.push("بدل الإشعار قانون العمل الفلسطيني");
    }
    if (/(راتب|أجر|ساعات إضافية)/i.test(query)) {
      queries.push("الأجر ساعات العمل الإضافية قانون العمل");
    }
  }

  // استعلامات مدنية عقارية
  if (/(عقار|أرض|بيع|شراء|إيجار|ملكية)/i.test(query)) {
    queries.push("عقد البيع الملكية قانون أصول المحاكمات");
    queries.push("دعوى منع المطالبة حق الملكية");
  }

  // استعلامات تجارية
  if (/(شركة|تجارية|ديون|سند|كفالة)/i.test(query)) {
    queries.push("القانون التجاري الشركات الديون التجارية");
  }

  // استعلامات استئناف دائماً
  if (/(استئناف|طعن|نقض)/i.test(query)) {
    queries.push("أسباب الاستئناف أخطأت محكمة الدرجة الأولى");
    queries.push("قرار نقض فلسطيني " + (caseType === "criminal" ? "جزائي" : "مدني"));
  }

  // استعلامات لائحة جوابية
  if (/(لائحة جوابية|رد|دفوع شكلية)/i.test(query)) {
    queries.push("دفوع شكلية عدم القبول مردود");
    queries.push("الدفع بعدم الاختصاص عدم القبول");
  }

  return [...new Set(queries)]; // إزالة المكرر
}

// Extract meaningful legal keywords from query
function extractLegalKeywords(query: string): string[] {
  const stopWords = new Set(["في", "من", "إلى", "على", "عن", "مع", "هل", "ما", "هو", "هي", "التي", "الذي", "هذا", "ذلك"]);
  return query.split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w))
    .slice(0, 5);
}

/**
 * Chat with DeepSeek using RAG (non-streaming)
 */
export async function chatWithLegalAssistant(
  userMessage: string,
  conversationHistory: ChatMessage[] = [],
  searchContext?: SearchResult[],
  options?: { reasoningMode?: ReasoningMode }
): Promise<{ response: string; sources: SearchResult[] }> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY is not configured");
  }
  const quickGreeting = /^(مرحبا|مرحباً|السلام عليكم|اهلا|أهلا|hello|hi)\s*$/i.test((userMessage || "").trim());
  if (quickGreeting) {
    return { response: buildFastGreetingReply(), sources: [] };
  }

  const isDrafting = /(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(userMessage);
  const reasoningMode = effectiveReasoningMode(options?.reasoningMode);
  const clientRole = detectClientRole(userMessage);

  // Search for relevant context if not provided
  let context = searchContext || await searchLegalContext(userMessage);
  const docType = detectRequestedDocType(userMessage);
  const requestType = detectDraftRequestType(userMessage);
  let styleCtx = "";
  let principlesCtx = "";
  let templateInjection = "";
  let hardDraftingSystem = "";

  if (isDrafting) {
    const [templateCtx, sp, principlesRaw] = await Promise.all([
      searchLegalContext(userMessage, "templates" as any),
      buildStyleAndPrinciplesContext(userMessage, docType, userMessage.substring(0, 300)),
      searchPrinciples(userMessage, 8),
    ]);
    styleCtx = sp.styleContext;
    principlesCtx = sp.principlesContext;
    templateInjection = injectTemplateAsSystemInstruction(templateCtx, requestType);
    hardDraftingSystem = buildHardDraftingSystemInstruction(docType, requestType, clientRole, principlesRaw);

    const seen = new Set<string>();
    const merged: SearchResult[] = [];
    // نفس أولوية البث: السياق المُمرَّر أو المسترجَع مسبقاً أولاً ثم تعزيز النماذج من الرسالة
    for (const r of [...context, ...templateCtx]) {
      const key = `${r.filename || ""}:${(r.text || "").slice(0, 60)}`;
      if (!seen.has(key)) { seen.add(key); merged.push(r); }
    }
    context = merged.slice(0, 12);
  }

  const isTemplateRowChat = (r: SearchResult) => r.category === "templates" || r.category === "template";
  const contextForBuild =
    isDrafting && templateInjection ? context.filter(r => !isTemplateRowChat(r)) : context;
  const contextText = buildContext(contextForBuild);
  const libraryManifestChat = context.length ? buildLibraryManifestSystemMessage(context) : "";
  const cacheKey = getResponseCacheKey(userMessage, contextText);
  const cached = responseCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < RESPONSE_CACHE_TTL_MS && !isDrafting) {
    return {
      response: applyLibrarySourceGroundingNotice(cached.response, cached.sources),
      sources: cached.sources,
    };
  }

  // Build user message with context
  let userContent = userMessage;
  const allContext = [contextText, principlesCtx, styleCtx].filter(Boolean).join("\n\n");
  if (allContext) userContent = `${allContext}\n---\n${userMessage}`;

  // Build messages array - keep only last 6 messages for speed
  const messages: ChatMessage[] = [
    { role: "system", content: LEGAL_ASSISTANT_SYSTEM_PROMPT },
    ...(libraryManifestChat ? [{ role: "system" as const, content: libraryManifestChat }] : []),
    ...(templateInjection ? [{ role: "system" as const, content: templateInjection }] : []),
    ...(hardDraftingSystem ? [{ role: "system" as const, content: hardDraftingSystem }] : []),
    ...conversationHistory.slice(-8),
    { role: "user", content: userContent },
  ];

  const maxRetries = 3;
  const timeout = 45000;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      const response = await fetch(DEEPSEEK_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages,
          temperature: reasoningMode === "advanced" ? 0.35 : 0.5,
          max_tokens: reasoningMode === "advanced" ? 3200 : 2000,
          stream: false,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`DeepSeek API error: ${response.status} - ${errorText}`);
      }

      const data: any = await response.json();
      let assistantResponse = data.choices[0]?.message?.content || "عذراً، حدث خطأ. حاول مرة أخرى 🙏";
      if (isDrafting) {
        assistantResponse = await enforceGroundedDrafting(
          assistantResponse,
          contextText,
          principlesCtx,
          userMessage,
          apiKey
        );
      }
      assistantResponse = await enforceCitationAccuracy(
        assistantResponse,
        allContext || contextText,
        userMessage,
        apiKey
      );
      assistantResponse = applyLibrarySourceGroundingNotice(assistantResponse, context);

      if (!isDrafting && assistantResponse.trim()) {
        responseCache.set(cacheKey, { response: assistantResponse, sources: context, ts: Date.now() });
        if (responseCache.size > 200) {
          const now = Date.now();
          for (const [k, v] of responseCache.entries()) {
            if (now - v.ts > RESPONSE_CACHE_TTL_MS) responseCache.delete(k);
          }
        }
      }

      return {
        response: assistantResponse,
        sources: context,
      };
    } catch (error: any) {
      console.error(`[DeepSeek] Error (attempt ${attempt}/${maxRetries}):`, error.message);
      if (attempt === maxRetries) {
        throw new Error(`فشل في الاتصال بالمساعد القانوني: ${error.message}`);
      }
      const waitTime = Math.pow(2, attempt) * 1000;
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
  }

  throw new Error("فشل في الاتصال بالمساعد القانوني بعد 3 محاولات");
}

/**
 * Stream chat response from DeepSeek - يبحث بنفسه عن المصادر
 */
export async function streamChatWithLegalAssistant(
  userMessage: string,
  conversationHistory: ChatMessage[] = [],
  onChunk: (chunk: string) => void,
  options?: { reasoningMode?: ReasoningMode; preloadedContext?: SearchResult[] }
): Promise<{ sources: SearchResult[] }> {
  const reasoningMode = effectiveReasoningMode(options?.reasoningMode);
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY is not configured");
  }
  const quickGreeting = /^(مرحبا|مرحباً|السلام عليكم|اهلا|أهلا|hello|hi)\s*$/i.test((userMessage || "").trim());
  if (quickGreeting) {
    onChunk(buildFastGreetingReply());
    return { sources: [] };
  }

  // Search for relevant context - prioritize based on request type
  console.log("[DeepSeek] Searching for legal context...");

  const isGreeting = /^(مرحبا|السلام|شكرا|هلا|أهلا|hello|hi|كيفك|كيف حالك)/i.test(userMessage.trim());
  const isDrafting = /(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(userMessage);
  const isAnalysis = /(حلل|تحليل|دفوع|دفع|وقائع|قضية)/i.test(userMessage);
  const clientRole = detectClientRole(userMessage);

  let context: SearchResult[] = [];
  let templateInjection = "";
  let hardDraftingSystem = "";

  if (!isGreeting) {
    if (isDrafting) {
      // عند طلب الصياغة: ابحث عن النماذج أولاً + قرارات النقض
      const [templateCtx, rulingsCtx, generalCtx] = await Promise.all([
        searchLegalContext(userMessage, "templates" as any),
        searchLegalContext(userMessage, "rulings" as any),
        searchLegalContext(userMessage),
      ]);
      const seen = new Set<string>();
      const pushUnique = (rows: SearchResult[]) => {
        for (const r of rows) {
          const key = r.filename + r.text.slice(0, 50);
          if (!seen.has(key)) { seen.add(key); context.push(r); }
        }
      };
      pushUnique(options?.preloadedContext || []);
      pushUnique(templateCtx);
      pushUnique(rulingsCtx);
      pushUnique(generalCtx);
      context = context.slice(0, 12);
      const docType = detectRequestedDocType(userMessage);
      const requestType = detectDraftRequestType(userMessage);
      const principlesRaw = await searchPrinciples(userMessage, 8);
      templateInjection = injectTemplateAsSystemInstruction(templateCtx, requestType);
      hardDraftingSystem = buildHardDraftingSystemInstruction(docType, requestType, clientRole, principlesRaw);
    } else if (options?.preloadedContext && options.preloadedContext.length > 0) {
      context = options.preloadedContext.slice();
    } else {
      context = await searchLegalContext(userMessage);
    }
  }

  console.log(`[DeepSeek] Found ${context.length} legal sources`);
  const isTemplateRowSt = (r: SearchResult) => r.category === "templates" || r.category === "template";
  const contextForBuildSt =
    isDrafting && templateInjection ? context.filter(r => !isTemplateRowSt(r)) : context;
  const contextText = buildContext(contextForBuildSt);
  const libraryManifestStream = context.length ? buildLibraryManifestSystemMessage(context) : "";

  // جلب الأسلوب والمبادئ من الطبقتين الجديدتين — للطلبات الكتابية
  let styleCtx = "";
  let principlesCtx = "";
  if (isDrafting && !isGreeting) {
    const docType = detectRequestedDocType(userMessage);
    const sp = await buildStyleAndPrinciplesContext(userMessage, docType, userMessage.substring(0, 200));
    styleCtx = sp.styleContext;
    principlesCtx = sp.principlesContext;
  }

  // Build user message with context
  let userContent = userMessage;
  const allContext = [contextText, principlesCtx, styleCtx].filter(Boolean).join("\n\n");
  if (allContext) {
    userContent = `${allContext}\n---\n${userMessage}`;
  }

  const maxTokens = isGreeting ? 150 : reasoningMode === "advanced" ? 9000 : isDrafting ? 8000 : isAnalysis ? 5000 : 3000;
  const timeout = isGreeting ? 15000 : reasoningMode === "advanced" ? 120000 : 90000;

  // Build messages array
  const messages: ChatMessage[] = [
    { role: "system", content: LEGAL_ASSISTANT_SYSTEM_PROMPT },
    ...(libraryManifestStream ? [{ role: "system" as const, content: libraryManifestStream }] : []),
    ...(templateInjection ? [{ role: "system" as const, content: templateInjection }] : []),
    ...(hardDraftingSystem ? [{ role: "system" as const, content: hardDraftingSystem }] : []),
    ...conversationHistory.slice(-8),
    { role: "user", content: userContent },
  ];

  const maxRetries = 3;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[DeepSeek] Stream attempt ${attempt}/${maxRetries} | tokens: ${maxTokens}`);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      const response = await fetch(DEEPSEEK_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages,
          temperature: isDrafting ? 0.3 : 0.4,
          max_tokens: maxTokens,
          stream: true,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`DeepSeek API error: ${response.status} - ${errorText}`);
      }

      if (!response.body) {
        throw new Error("Response body is null");
      }

      const reader = response.body;
      let buffer = "";

      for await (const chunk of reader) {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine || trimmedLine === "data: [DONE]") continue;

          if (trimmedLine.startsWith("data: ")) {
            try {
              const jsonStr = trimmedLine.slice(6);
              const data = JSON.parse(jsonStr);
              const content = data.choices?.[0]?.delta?.content;
              if (content) {
                onChunk(content);
              }
            } catch (e) {
              // Skip unparseable chunks
            }
          }
        }
      }

      return { sources: context };
    } catch (error: any) {
      console.error(`[DeepSeek] Stream error (attempt ${attempt}/${maxRetries}):`, error.message);
      if (attempt === maxRetries) {
        throw new Error(`فشل في الاتصال بالمساعد القانوني: ${error.message}`);
      }
      const waitTime = Math.pow(2, attempt) * 1000;
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
  }

  throw new Error("فشل في الاتصال بالمساعد القانوني بعد 3 محاولات");
}

/**
 * استرجاع موجّه لتحليل القضايا (سياق عام + اجتهادات) — يُستخدم في analyzeLegalCase وبث الدردشة.
 */
export async function retrieveContextForCaseAnalysis(caseText: string): Promise<SearchResult[]> {
  const caseTypeHint = /(عمالي|فصل|أجر|عامل)/i.test(caseText) ? "civil" :
                       /(جزائي|جريمة|اتهام)/i.test(caseText) ? "criminal" : undefined;
  const searchQuery = `تحليل قضية ${caseText.substring(0, 300)}`;
  const [generalResults, rulingsResults] = await Promise.all([
    searchLegalContext(searchQuery, undefined, caseTypeHint as any),
    searchLegalContext("قرار نقض " + caseText.substring(0, 200), "rulings" as any, caseTypeHint as any),
  ]);
  const seen = new Set<string>();
  const allResults: SearchResult[] = [];
  for (const r of [...rulingsResults, ...generalResults]) {
    const key = r.filename + r.text.slice(0, 50);
    if (!seen.has(key)) { seen.add(key); allResults.push(r); }
  }
  return allResults;
}

/**
 * Analyze a legal case
 */
export async function analyzeLegalCase(
  caseText: string,
  options?: { reasoningMode?: ReasoningMode }
): Promise<{ response: string; sources: SearchResult[] }> {

  const allResults = await retrieveContextForCaseAnalysis(caseText);

  const analysisUserMessage = `## القضية المطلوب تحليلها:
${caseText}

## المطلوب:
قدم تحليلاً قانونياً شاملاً ومفصلاً يشمل:

**📋 أولاً - الوقائع والأطراف:**
استخرج من النص: الأطراف، المحكمة، رقم القضية، التواريخ، المبالغ، موضوع النزاع

**⚖️ ثانياً - التكييف القانوني:**
نوع القضية، القانون المنطبق، المواد القانونية من السياق المرفق فقط

**🏛️ ثالثاً - قرارات النقض ذات الصلة:**
اذكر كل قرار من السياق المرفق مع رقمه واقتبس منه النص الذي يخدم القضية مباشرة

**🛡️ رابعاً - الدفوع المقترحة:**
لكل دفع: تقرير حازم + مادة قانونية من السياق + قرار نقض داعم من السياق

**⚠️ خامساً - نقاط الضعف والثغرات:**
تحليل نقاط ضعف موقف الطرفين

**💡 سادساً - التوصيات العملية:**
خطوات محددة للمضي قدماً`;

  const result = await chatWithLegalAssistant(analysisUserMessage, [], allResults, options);
  return { response: result.response, sources: result.sources };
}

/**
 * استرجاع نماذج + قوانين + نقض مرتبط بموضوع اللائحة — يُستخدم في draftLegalPetition وبث الصياغة المنظمة.
 */
export async function retrieveContextForPetitionSubject(petitionDetails: {
  type: "lawsuit" | "response";
  subject: string;
}): Promise<SearchResult[]> {
  const petitionType = petitionDetails.type === "lawsuit" ? "لائحة دعوى" : "لائحة جوابية";
  const subj = (petitionDetails.subject || "").trim().slice(0, 500);
  if (subj.length < 4) return [];
  const searchQuery = `${petitionType} ${subj}`;
  const [templateResults, lawResults, rulingsResults] = await Promise.all([
    searchLegalContext(searchQuery, "templates" as any),
    searchLegalContext(subj),
    searchLegalContext("قرار نقض " + subj),
  ]);
  const seen = new Set<string>();
  const allResults: SearchResult[] = [];
  for (const r of [...templateResults, ...rulingsResults, ...lawResults]) {
    const key = r.filename + r.text.slice(0, 50);
    if (!seen.has(key)) { seen.add(key); allResults.push(r); }
  }
  return allResults;
}

/**
 * Draft a legal petition using templates from Pinecone
 */
export async function draftLegalPetition(
  petitionDetails: {
    type: "lawsuit" | "response";
    plaintiff: string;
    defendant: string;
    subject: string;
    facts: string;
    requests: string;
  },
  options?: { reasoningMode?: ReasoningMode }
): Promise<{ response: string; sources: SearchResult[] }> {
  const petitionType = petitionDetails.type === "lawsuit" ? "لائحة دعوى" : "لائحة جوابية";

  const allResults = await retrieveContextForPetitionSubject({
    type: petitionDetails.type,
    subject: petitionDetails.subject,
  });

  const draftUserMessage = `## بيانات الصياغة المطلوبة:
النوع: ${petitionType}
المدعي: ${petitionDetails.plaintiff}
المدعى عليه: ${petitionDetails.defendant}
الموضوع: ${petitionDetails.subject}
الوقائع: ${petitionDetails.facts}
الطلبات: ${petitionDetails.requests}

## تعليمات الصياغة الإلزامية:
1. اتبع هيكل النموذج الفلسطيني الموجود في السياق أعلاه حرفياً
2. استبدل بيانات النموذج ببيانات القضية أعلاه
3. في كل دفع: اذكر المادة القانونية من السياق + قرار نقض من السياق
4. لا تخترع أي رقم مادة أو قرار غير موجود في السياق
5. اكتب بالهيكل الفلسطيني الكامل من البداية للنهاية`;

  const result = await chatWithLegalAssistant(draftUserMessage, [], allResults, options);
  return { response: result.response, sources: result.sources };
}

/**
 * التعديل 3 - Pre-Processing Step
 * يستخرج الوقائع المنظمة من ملفات القضية قبل الكتابة
 * هذا يضمن أن الاستئناف أو اللائحة تعكس وقائع الملف بدقة
 */
const STEP1_MAX_SINGLE_INPUT_CHARS = 95_000;
const STEP1_CHUNK_OVERLAP = 2_000;
const CHUNK_MIN = 12_000;
const CHUNK_MAX = 54_000;
const DEEP_END_RESCAN_FRACTION = 0.08;
const DEEP_END_RESCAN_MAX_ROUNDS = 2;

function computeDynamicChunkSize(totalLen: number): { chunkSize: number; overlap: number } {
  if (totalLen <= STEP1_MAX_SINGLE_INPUT_CHARS) {
    return { chunkSize: totalLen, overlap: STEP1_CHUNK_OVERLAP };
  }
  const numChunks = Math.max(1, Math.ceil(totalLen / CHUNK_MAX));
  let chunkSize = Math.ceil(totalLen / numChunks);
  chunkSize = Math.min(CHUNK_MAX, Math.max(CHUNK_MIN, chunkSize));
  const overlap = Math.min(4_000, Math.max(1_500, Math.floor(chunkSize * 0.055)));
  return { chunkSize, overlap };
}

type Step1Partial = Record<string, string | undefined>;

type MemoryBridge = {
  introClaims: string;
  closingSignals: string;
  hasConsistencyRisk: boolean;
};

type EvidenceSpan = {
  label: string;
  quote: string;
};

function normalizeToText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(v => normalizeToText(v)).filter(Boolean).join("\n");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function splitTextIntoOverlappingChunks(text: string, chunkSize: number, overlap: number): string[] {
  if (text.length <= chunkSize) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);
    if (end < text.length) {
      const paragraphBreak = text.lastIndexOf("\n\n", end);
      if (paragraphBreak > start + Math.floor(chunkSize * 0.45)) {
        end = paragraphBreak;
      }
    }
    chunks.push(text.slice(start, end));
    if (end >= text.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

function extractTrueEofChunk(text: string, fraction: number = DEEP_END_RESCAN_FRACTION, maxChars: number = 70_000): string {
  const t = (text || "").trim();
  if (!t) return "";
  const from = Math.max(0, t.length - Math.max(1500, Math.floor(t.length * fraction)));
  let tail = t.slice(from);
  if (tail.length > maxChars) tail = tail.slice(-maxChars);
  return tail;
}

function detectDocFocus(filename: string, text: string): "appeal" | "judgment" | "general" {
  const hay = `${filename}\n${text.slice(0, 2200)}`.toLowerCase();
  if (/(استئناف|لائحة استئناف|أسباب الاستئناف)/i.test(hay)) return "appeal";
  if (/(حكم|قرار|محكمة|منطوق|حكماً|تقرر)/i.test(hay)) return "judgment";
  return "general";
}

function detectTerminusPatterns(text: string): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  const labels: string[] = [];
  if (/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})|(\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})/.test(t)) labels.push("dates");
  if (/(القاضي|الكاتب|أمين السر|المحامي|التوقيع|رئيس الهيئة|عضو الهيئة|ختم)/i.test(t)) labels.push("signatures");
  if (/(\d[\d,\.]*)\s*(شيكل|دينار|دولار|₪|\$|JD)/i.test(t)) labels.push("final-amounts");
  if (/(صدر|تلي|أفهم|قرر|تبلغ|تدقيقا|وجاهياً|حضورياً|غيابياً|قابل للطعن|قابل للاستئناف)/i.test(t)) labels.push("procedural-ending");
  return labels;
}

function buildMemoryBridge(fullText: string, extractedClaims: string, extractedVerdict: string): MemoryBridge {
  const intro = fullText.slice(0, Math.min(45_000, fullText.length));
  const closing = extractTrueEofChunk(fullText, 0.05, 32_000);
  const introClaims = (extractedClaims || "").trim() || (/(طلبات|يلتمس|لائحة الدعوى|التمس)/i.test(intro) ? "claims-detected-in-intro" : "");
  const terminus = detectTerminusPatterns(closing);
  const closingSignals = terminus.join(", ");
  const hasConsistencyRisk = Boolean(introClaims && extractedVerdict && /(رفض|رد)/.test(extractedVerdict) && !/(رفض|رد)/.test(introClaims));
  return { introClaims, closingSignals, hasConsistencyRisk };
}

function buildEvidenceSpan(fullText: string, label: string, needle: string, size: number = 180): EvidenceSpan | null {
  const n = (needle || "").trim();
  if (!n || n.length < 4) return null;
  const idx = fullText.indexOf(n.slice(0, Math.min(36, n.length)));
  if (idx < 0) return null;
  const from = Math.max(0, idx - size);
  const to = Math.min(fullText.length, idx + Math.min(n.length, 80) + size);
  return { label, quote: fullText.slice(from, to).trim() };
}

function computeReadingConfidence(data: {
  verdict: string;
  claimsInPetition: string;
  caseNumber: string;
  courtName: string;
  dateOfJudgment: string;
  evidenceList: string;
  witnessStatements: string;
  amounts: string;
}): number {
  let score = 0;
  if ((data.verdict || "").trim().length > 40) score += 0.34;
  if ((data.claimsInPetition || "").trim().length > 30) score += 0.18;
  if ((data.caseNumber || "").trim()) score += 0.10;
  if ((data.courtName || "").trim()) score += 0.10;
  if ((data.dateOfJudgment || "").trim()) score += 0.08;
  if ((data.evidenceList || "").trim().length > 20) score += 0.10;
  if ((data.witnessStatements || "").trim().length > 20) score += 0.10;
  if ((data.amounts || "").trim().length > 8) score += 0.10;
  return Math.max(0, Math.min(1, Number(score.toFixed(2))));
}

function shouldTriggerReverseScan(merged: Step1Partial, fullText: string): boolean {
  const verdict = normalizeToText(merged.verdict).trim();
  const claims = normalizeToText(merged.claimsInPetition).trim();
  const tail = extractTrueEofChunk(fullText, 0.05, 40_000);
  const terminus = detectTerminusPatterns(tail);
  const weakVerdict = !verdict || verdict.length < 40;
  const weakClaims = !claims || claims.length < 40;
  const noTerminus = terminus.length === 0;
  return weakVerdict || weakClaims || noTerminus;
}

function extractDeterministicVerdict(fullText: string): string {
  const t = (fullText || "").trim();
  if (!t) return "";

  const markerIdx = t.lastIndexOf("===منطوق الحكم===");
  if (markerIdx >= 0) {
    const markerTail = t.slice(markerIdx).trim();
    if (markerTail.length > 40) return markerTail.slice(0, 7000);
  }

  const tail = extractTrueEofChunk(t, 0.40, 130_000);
  const lines = tail.split("\n").map(s => s.trim()).filter(Boolean);
  const startPattern = /(لذلك|لهذه الأسباب|فلهذه الأسباب|باسم الشعب العربي الفلسطيني|وعليه|تقرر|قررت المحكمة|حكمت|صدر|القرار النهائي|منطوق|إلزام|حكماً|وجاهياً|حضورياً|رد الدعوى|قبول الاستئناف|رد الاستئناف)/i;
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (startPattern.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) return "";
  return lines.slice(start).join("\n").slice(0, 7000).trim();
}

function extractVerdictByParagraphHeuristics(fullText: string): string {
  const t = (fullText || "").trim();
  if (!t) return "";
  const tail = extractTrueEofChunk(t, 0.45, 150_000);
  const paragraphs = tail.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const verdictLike = paragraphs.filter(p =>
    /(لذلك|لهذه الأسباب|فلهذه الأسباب|وعليه|تقرر|قررت المحكمة|حكمت المحكمة|القرار النهائي|رد الدعوى|قبول الاستئناف|رد الاستئناف|إلزام)/i.test(p)
  );
  if (!verdictLike.length) return "";
  // Prefer the last strong closing paragraph; legal verdict often appears at the end.
  return verdictLike[verdictLike.length - 1].slice(0, 9000).trim();
}

function extractDeterministicClaims(fullText: string): string {
  const t = (fullText || "").trim();
  if (!t) return "";
  const markerIdx = t.indexOf("===لائحة الدعوى===");
  if (markerIdx >= 0) {
    const after = t.slice(markerIdx + "===لائحة الدعوى===".length);
    const nextMarker = after.search(/===/);
    const section = (nextMarker >= 0 ? after.slice(0, nextMarker) : after).trim();
    if (section.length > 25) return section.slice(0, 7000);
  }
  const intro = t.slice(0, Math.min(45_000, t.length));
  const claimLines = intro.split("\n").map(s => s.trim()).filter(Boolean).filter(l =>
    /(يلتمس|يطلب|طلبات|لائحة الدعوى|المطالبة|الزام|إلزام|بدل|مكافأة)/i.test(l)
  );
  return claimLines.slice(0, 30).join("\n").slice(0, 7000).trim();
}

function extractDeterministicAmounts(fullText: string): string {
  const t = (fullText || "").trim();
  if (!t) return "";
  const tail = extractTrueEofChunk(t, 0.30, 120_000);
  const matches = Array.from(tail.matchAll(/(\d[\d,\.]*)\s*(شيكل|دينار|دولار|₪|\$|JD)/gi))
    .map(m => `${m[1]} ${m[2]}`)
    .slice(-40);
  const uniq = Array.from(new Set(matches));
  return uniq.join(" | ").slice(0, 4000).trim();
}

function extractDeterministicCaseMeta(fullText: string): { caseNumber: string; dateOfJudgment: string } {
  const t = (fullText || "").trim();
  if (!t) return { caseNumber: "", dateOfJudgment: "" };
  const tail = extractTrueEofChunk(t, 0.45, 160_000);

  const casePatterns = [
    /(?:الدعوى|القضية)\s*(?:رقم)?\s*[:\-]?\s*([0-9\u0660-\u0669]{1,6}\s*\/\s*[0-9\u0660-\u0669]{2,4})/i,
    /رقم\s*[:\-]?\s*([0-9\u0660-\u0669]{1,6}\s*\/\s*[0-9\u0660-\u0669]{2,4})/i,
  ];
  let caseNumber = "";
  for (const p of casePatterns) {
    const m = tail.match(p);
    if (m?.[1]) {
      caseNumber = m[1].replace(/\s+/g, "");
      break;
    }
  }

  const datePatterns = [
    /(?:بتاريخ|تاريخ)\s*[:\-]?\s*([0-9]{4}[\/\-][0-9]{1,2}[\/\-][0-9]{1,2})/i,
    /(?:بتاريخ|تاريخ)\s*[:\-]?\s*([0-9]{1,2}[\/\-][0-9]{1,2}[\/\-][0-9]{4})/i,
    /([0-9]{4}[\/\-][0-9]{1,2}[\/\-][0-9]{1,2})/,
  ];
  let dateOfJudgment = "";
  for (const p of datePatterns) {
    const m = tail.match(p);
    if (m?.[1]) {
      dateOfJudgment = m[1].trim();
      break;
    }
  }
  return { caseNumber, dateOfJudgment };
}

function extractDeterministicVerdictBlock(fullText: string): string {
  const t = (fullText || "").trim();
  if (!t) return "";
  const tail = extractTrueEofChunk(t, 0.50, 180_000);
  const paragraphs = tail
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .slice(-80);

  const startPattern = /(لذلك|لهذه الأسباب|فلهذه الأسباب|وعليه|تقرر المحكمة|تقرر|قررت المحكمة|حكمت المحكمة|منطوق الحكم|القرار النهائي|باسم الشعب)/i;
  const endSignal = /(صدر|وتلي|أفهم|القاضي|الكاتب|أمين السر|ختم|تاريخ|قابل للطعن|قابل للاستئناف)/i;

  let best = "";
  let bestScore = -1;
  for (let i = 0; i < paragraphs.length; i++) {
    if (!startPattern.test(paragraphs[i])) continue;
    const window = paragraphs.slice(i, Math.min(paragraphs.length, i + 4)).join("\n\n").slice(0, 9000);
    let score = window.length;
    if (endSignal.test(window)) score += 2000;
    if (/(\d[\d,\.]*)\s*(شيكل|دينار|دولار|₪|\$|JD)/i.test(window)) score += 1200;
    if (/رد الدعوى|قبول الاستئناف|رد الاستئناف|إلزام/i.test(window)) score += 1500;
    if (score > bestScore) {
      bestScore = score;
      best = window;
    }
  }
  return best.trim();
}

function pickBestVerdict(candidates: string[]): string {
  const verdicts = candidates.map(v => v.trim()).filter(Boolean);
  if (!verdicts.length) return "";
  const verdictPattern =
    /(لذلك|وعليه|تقرر المحكمة|حكمت المحكمة|تأسيساً على ما تقدم|تقرر\b|حكماً|وجاهياً|إلزام|صدر|وتلي|منطوق|القرار النهائي)/i;
  return verdicts
    .map(v => ({ v, score: (verdictPattern.test(v) ? 1_000_000 : 0) + v.length }))
    .sort((a, b) => b.score - a.score)[0].v;
}

function firstNonEmptyField(partials: Step1Partial[], field: string): string {
  for (const p of partials) {
    const value = normalizeToText(p[field]).trim();
    if (value) return value;
  }
  return "";
}

function mergeDistinctField(partials: Step1Partial[], field: string): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const p of partials) {
    const value = normalizeToText(p[field]).trim();
    if (value && !seen.has(value)) {
      seen.add(value);
      merged.push(value);
    }
  }
  return merged.join("\n\n");
}

function mergeStep1Partials(partials: Step1Partial[]): Step1Partial {
  return {
    verdict: pickBestVerdict(partials.map(p => p.verdict || "")),
    courtJudgmentReasons: mergeDistinctField(partials, "courtJudgmentReasons"),
    courtSalaryAdopted: firstNonEmptyField(partials, "courtSalaryAdopted"),
    dateOfJudgment: firstNonEmptyField(partials, "dateOfJudgment"),
    courtName: firstNonEmptyField(partials, "courtName"),
    caseNumber: firstNonEmptyField(partials, "caseNumber"),
    caseType: firstNonEmptyField(partials, "caseType"),
    parties: mergeDistinctField(partials, "parties"),
    amounts: mergeDistinctField(partials, "amounts"),
    claimsInPetition: mergeDistinctField(partials, "claimsInPetition"),
    witnessStatements: mergeDistinctField(partials, "witnessStatements"),
    witnesses: mergeDistinctField(partials, "witnesses"),
    evidenceList: mergeDistinctField(partials, "evidenceList"),
    rawFacts: mergeDistinctField(partials, "rawFacts"),
  };
}

async function callDeepSeekStep1Json(prompt: string, apiKey: string): Promise<Step1Partial | null> {
  try {
    const response = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        max_tokens: 8192,
      }),
    });
    const data = await response.json() as any;
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]) as Step1Partial;
  } catch {
    return null;
  }
}

function buildSearchTermFromCase(fileData: {
  rawFacts: string;
  verdict: string;
  claimsInPetition: string;
  courtJudgmentReasons: string;
  parties: string;
  caseType: string;
  caseNumber: string;
  courtName: string;
}, userRequest: string): string {
  return [
    normalizeToText(userRequest).trim(),
    normalizeToText(fileData.rawFacts).trim(),
    normalizeToText(fileData.verdict).trim(),
    normalizeToText(fileData.claimsInPetition).trim(),
    normalizeToText(fileData.courtJudgmentReasons).trim(),
    normalizeToText(fileData.parties).trim(),
    normalizeToText(fileData.caseType).trim(),
    normalizeToText(fileData.caseNumber).trim(),
    normalizeToText(fileData.courtName).trim(),
  ].filter(Boolean).join("\n\n");
}

/**
 * الخطوة 1 من 3: القراءة الذكية للملف
 * يذهب مباشرة لمنطوق الحكم أولاً ثم يبني البيانات بالتسلسل
 * مستوحى من منهجية Harvey AI و NotebookLM
 */
async function step1_ReadFile(
  files: Array<{ filename: string; text: string }>
): Promise<{
  verdict: string;
  courtJudgmentReasons: string;
  caseNumber: string;
  courtName: string;
  parties: string;
  amounts: string;
  witnesses: string;
  claimsInPetition: string;
  rawFacts: string;
  caseType: string;
  dateOfJudgment: string;
  evidenceList: string;
  courtSalaryAdopted: string;
  witnessStatements: string;
  extractionConfidence: number;
  evidenceSpans: EvidenceSpan[];
}> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY not configured");

  // دمج كل الملفات مع كامل النص — بدون تقطيع
  const filesText = files.map(f =>
    `╔═══════════════════════════════╗\n║ ملف: ${f.filename} ║\n╚═══════════════════════════════╝\n${f.text}`
  ).join("\n\n");

  try {
    let merged: Step1Partial | null = null;
    const docFocus = files.some(f => detectDocFocus(f.filename, f.text) === "appeal")
      ? "appeal"
      : files.some(f => detectDocFocus(f.filename, f.text) === "judgment")
        ? "judgment"
        : "general";

    if (filesText.length <= STEP1_MAX_SINGLE_INPUT_CHARS) {
      const focusHeader =
        docFocus === "appeal"
          ? "تركيز الوثيقة: لائحة استئناف. أعطِ أولوية للطلبات الختامية بدقة.\n\n"
          : docFocus === "judgment"
            ? "تركيز الوثيقة: حكم/قرار قضائي. أعطِ أولوية للمنطوق النهائي وأسباب الحكم.\n\n"
            : "تركيز الوثيقة: عام. استخرج الطلبات والمنطوق معاً بدون فقدان.\n\n";
      merged = await callDeepSeekStep1Json(buildStep1Prompt(focusHeader + filesText), apiKey);
    } else {
      const { chunkSize, overlap } = computeDynamicChunkSize(filesText.length);
      const chunks = splitTextIntoOverlappingChunks(filesText, chunkSize, overlap);
      console.log(`[Step1] Dynamic chunking: ${chunks.length} chunks (size~${chunkSize}, overlap ${overlap})`);
      const partialsRaw = await Promise.all(
        chunks.map((chunk, i) => {
          const chunkHeader = `هذا هو الجزء ${i + 1} من ${chunks.length} من ملف القضية الكامل.\nإذا كانت معلومة غير موجودة في هذا الجزء اترك الحقل فارغاً "" ولا تخترع.\n\n`;
          return callDeepSeekStep1Json(buildStep1Prompt(chunkHeader + chunk), apiKey);
        })
      );
      const partials: Step1Partial[] = partialsRaw.filter((p): p is Step1Partial => Boolean(p));
      merged = partials.length ? mergeStep1Partials(partials) : null;
    }

    if (merged) {
      let verdictAcc = normalizeToText(merged.verdict);
      let reasonsAcc = normalizeToText(merged.courtJudgmentReasons);
      const eofTails = [extractEofTail(filesText, 0.35), extractEofTail(filesText, 0.18)];
      for (const tail of eofTails) {
        if (tail.length < 80) continue;
        const eofPart = await callDeepSeekStep1Json(buildStep1EofTailPrompt(tail), apiKey);
        if (!eofPart) continue;
        const vEof = normalizeToText(eofPart.verdict).trim();
        if (vEof) verdictAcc = pickBestVerdict([verdictAcc, vEof].filter(Boolean));
        const rEof = normalizeToText(eofPart.courtJudgmentReasons).trim();
        if (rEof && !reasonsAcc.includes(rEof.slice(0, Math.min(48, rEof.length)))) {
          reasonsAcc = reasonsAcc ? `${reasonsAcc}\n\n${rEof}` : rEof;
        }
      }

      // Deep-End reverse scan: retry focused tail scan if extraction still weak.
      for (let round = 1; round <= DEEP_END_RESCAN_MAX_ROUNDS; round++) {
        if (!shouldTriggerReverseScan(merged, filesText)) break;
        const reverseTail = extractTrueEofChunk(filesText, DEEP_END_RESCAN_FRACTION * round, 70_000);
        const reversePrompt = [
          "إعادة مسح عكسي إلزامي (Deep-End Processing).",
          "هذا الجزء يمثل النهاية الحقيقية للملف (EOF).",
          "استخرج بدقة المنطوق النهائي/الطلبات الختامية وأسباب الحكم دون أي افتراض بالنقص.",
          "",
          reverseTail
        ].join("\n");
        const reversePart = await callDeepSeekStep1Json(buildStep1EofTailPrompt(reversePrompt), apiKey);
        if (!reversePart) continue;
        const rv = normalizeToText(reversePart.verdict).trim();
        if (rv) verdictAcc = pickBestVerdict([verdictAcc, rv].filter(Boolean));
        const rr = normalizeToText(reversePart.courtJudgmentReasons).trim();
        if (rr && !reasonsAcc.includes(rr.slice(0, Math.min(48, rr.length)))) {
          reasonsAcc = reasonsAcc ? `${reasonsAcc}\n\n${rr}` : rr;
        }
        const rc = normalizeToText(reversePart.claimsInPetition).trim();
        if (rc && !normalizeToText(merged.claimsInPetition).includes(rc.slice(0, Math.min(40, rc.length)))) {
          merged.claimsInPetition = normalizeToText(merged.claimsInPetition).trim()
            ? `${normalizeToText(merged.claimsInPetition).trim()}\n\n${rc}`
            : rc;
        }
      }
      merged = { ...merged, verdict: verdictAcc, courtJudgmentReasons: reasonsAcc };

      const deterministicVerdict = extractDeterministicVerdict(filesText);
      if (deterministicVerdict) {
        merged.verdict = pickBestVerdict([normalizeToText(merged.verdict), deterministicVerdict].filter(Boolean));
      }
      const deterministicVerdictBlock = extractDeterministicVerdictBlock(filesText);
      if (deterministicVerdictBlock) {
        merged.verdict = pickBestVerdict([normalizeToText(merged.verdict), deterministicVerdictBlock].filter(Boolean));
      }
      if (!normalizeToText(merged.verdict).trim() || normalizeToText(merged.verdict).trim().length < 45) {
        const paragraphFallbackVerdict = extractVerdictByParagraphHeuristics(filesText);
        if (paragraphFallbackVerdict) {
          merged.verdict = pickBestVerdict([normalizeToText(merged.verdict), paragraphFallbackVerdict].filter(Boolean));
        }
      }
      if (!normalizeToText(merged.verdict).trim() || normalizeToText(merged.verdict).trim().length < 45) {
        const strongestTail = extractTrueEofChunk(filesText, 0.35, 120_000);
        const forcedPrompt = [
          "استخراج إلزامي للمنطوق من خاتمة الحكم.",
          "هذا النص من نهاية الملف الحقيقي. ابحث عن القرار النهائي نصاً.",
          "إن وجدت أكثر من صيغة، اختر المنطوق القضائي التنفيذي (قبول/رد/إلزام).",
          "",
          strongestTail
        ].join("\n");
        const forced = await callDeepSeekStep1Json(buildStep1EofTailPrompt(forcedPrompt), apiKey);
        const forcedVerdict = normalizeToText(forced?.verdict).trim();
        if (forcedVerdict) {
          merged.verdict = pickBestVerdict([normalizeToText(merged.verdict), forcedVerdict].filter(Boolean));
        }
      }
      if (!normalizeToText(merged.claimsInPetition).trim()) {
        const deterministicClaims = extractDeterministicClaims(filesText);
        if (deterministicClaims) merged.claimsInPetition = deterministicClaims;
      }
      if (!normalizeToText(merged.amounts).trim() || normalizeToText(merged.amounts).trim().length < 6) {
        const deterministicAmounts = extractDeterministicAmounts(filesText);
        if (deterministicAmounts) merged.amounts = deterministicAmounts;
      }
      const deterministicMeta = extractDeterministicCaseMeta(filesText);
      if (!normalizeToText(merged.caseNumber).trim() && deterministicMeta.caseNumber) {
        merged.caseNumber = deterministicMeta.caseNumber;
      }
      if (!normalizeToText(merged.dateOfJudgment).trim() && deterministicMeta.dateOfJudgment) {
        merged.dateOfJudgment = deterministicMeta.dateOfJudgment;
      }

      const memoryBridge = buildMemoryBridge(
        filesText,
        normalizeToText(merged.claimsInPetition),
        normalizeToText(merged.verdict)
      );
      const evidenceSpans: EvidenceSpan[] = [];
      const vSpan = buildEvidenceSpan(filesText, "verdict", normalizeToText(merged.verdict));
      const cSpan = buildEvidenceSpan(filesText, "claims", normalizeToText(merged.claimsInPetition));
      const numSpan = buildEvidenceSpan(filesText, "caseNumber", normalizeToText(merged.caseNumber));
      const dSpan = buildEvidenceSpan(filesText, "judgmentDate", normalizeToText(merged.dateOfJudgment));
      const eSpan = buildEvidenceSpan(filesText, "evidence", normalizeToText(merged.evidenceList));
      for (const s of [vSpan, cSpan, numSpan, dSpan, eSpan]) if (s) evidenceSpans.push(s);
      const extractionConfidence = computeReadingConfidence({
        verdict: normalizeToText(merged.verdict),
        claimsInPetition: normalizeToText(merged.claimsInPetition),
        caseNumber: normalizeToText(merged.caseNumber),
        courtName: normalizeToText(merged.courtName),
        dateOfJudgment: normalizeToText(merged.dateOfJudgment),
        evidenceList: normalizeToText(merged.evidenceList),
        witnessStatements: normalizeToText(merged.witnessStatements),
        amounts: normalizeToText(merged.amounts),
      });

      console.log("[Step1] ✅ Done. Verdict:", merged.verdict ? "FOUND ✓" : "NOT FOUND ✗",
        "| Salary adopted:", merged.courtSalaryAdopted || "unknown",
        "| Closing signals:", memoryBridge.closingSignals || "none",
        "| Confidence:", extractionConfidence);
      return {
        verdict: normalizeToText(merged.verdict),
        courtJudgmentReasons: normalizeToText(merged.courtJudgmentReasons),
        courtSalaryAdopted: normalizeToText(merged.courtSalaryAdopted),
        caseNumber: normalizeToText(merged.caseNumber),
        courtName: normalizeToText(merged.courtName),
        parties: normalizeToText(merged.parties),
        amounts: normalizeToText(merged.amounts),
        witnesses: normalizeToText(merged.witnesses),
        witnessStatements: normalizeToText(merged.witnessStatements),
        claimsInPetition: normalizeToText(merged.claimsInPetition),
        rawFacts: [
          normalizeToText(merged.rawFacts),
          memoryBridge.introClaims ? `\n[MemoryMap:introClaims]\n${memoryBridge.introClaims}` : "",
          memoryBridge.closingSignals ? `\n[MemoryMap:closingSignals]\n${memoryBridge.closingSignals}` : "",
          memoryBridge.hasConsistencyRisk ? "\n[MemoryMap:consistencyRisk]\npossible-claim-verdict-mismatch" : "",
        ].join("").trim(),
        caseType: normalizeToText(merged.caseType),
        dateOfJudgment: normalizeToText(merged.dateOfJudgment),
        evidenceList: normalizeToText(merged.evidenceList),
        extractionConfidence,
        evidenceSpans,
      };
    }
  } catch (err) {
    console.error("[Step1] Error:", err);
  }

  return {
    verdict: "", courtJudgmentReasons: "", courtSalaryAdopted: "",
    caseNumber: "", courtName: "", parties: "", amounts: "",
    witnesses: "", witnessStatements: "", claimsInPetition: "",
    rawFacts: files.map(f => f.text).join("\n\n"),
    caseType: "", dateOfJudgment: "", evidenceList: "",
    extractionConfidence: 0,
    evidenceSpans: [],
  };
}

/**
 * الخطوة 2 من 3: Gap Analysis الكامل + تقييم الدفوع بمنهجية NotebookLM
 * يهاجم تسبيب الحكم — يربط شهادات الشهود بأخطاء المحكمة
 * يصنف كل دفع: قوي / متوسط / ضعيف مع السبب القانوني
 */
async function step2_AnalyzeAndEvaluate(
  fileData: Awaited<ReturnType<typeof step1_ReadFile>>,
  legalContext: string,
  sessionAuthorityBlock: string = "",
  clientRole: ClientRole = "neutral"
): Promise<{
  gapAnalysis: string;
  neutralAssessment: string;
  strategicPositioning: string;
  salaryContradiction: string;
  strongDefenses: string;
  mediumDefenses: string;
  weakDefenses: string;
  legalErrors: string;
  missingEvidence: string;
  recommendedStrategy: string;
  attackOnCourtReasoning: string;
}> {
  const prompt = `أنت محامٍ فلسطيني استئنافي خبير بخبرة 20 سنة متخصص في نقض الأحكام.

${sessionAuthorityBlock ? sessionAuthorityBlock + "\n\n" : ""}
## صفة المستخدم (clientRole): ${clientRole}
## ملف القضية الكامل:
- المحكمة: ${fileData.courtName} | رقم: ${fileData.caseNumber} | تاريخ: ${fileData.dateOfJudgment}
- الأطراف: ${fileData.parties}
- نوع القضية: ${fileData.caseType}

### ما طلبه المدعي:
${fileData.claimsInPetition}

### منطوق الحكم (ما قررته المحكمة):
"${fileData.verdict}"

### أسباب الحكم وتسبيب المحكمة:
${fileData.courtJudgmentReasons}

### الراتب الذي اعتمدته المحكمة:
${fileData.courtSalaryAdopted}

### شهادات الشهود بالنص الحرفي:
${fileData.witnessStatements}

### البينات المقدمة:
${fileData.evidenceList}

### وقائع القضية:
${fileData.rawFacts}

## السياق القانوني من قاعدة البيانات:
${legalContext}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
## المطلوب: بروتوكول التحليل الثنائي (مرحلتان)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

**المرحلة الأولى (Neutral Pass) — تحليل محايد إلزامي:**
- استخرج نقاط القوة والضعف للطرفين كما هي من الأوراق فقط
- لا تموضع ولا انحياز في هذه المرحلة

**المرحلة الثانية (Strategic Pass) — التموضع حسب clientRole:**
- إذا كان clientRole = worker_agent: ابنِ الدفوع لصالح العامل وهاجم دفوع صاحب العمل
- إذا كان clientRole = employer_agent: ابنِ الدفوع لصالح صاحب العمل وهاجم دفوع العامل
- إذا كان clientRole = neutral: اعرض مسارين متوازنين
- استخدم مبادئ النقض المتراكمة المرتبطة بالقضية كدفوع قوية بصيغة "وعملاً بما استقرت عليه محكمة النقض..."

**المحور الأول — مهاجمة تسبيب الحكم مباشرة:**
لا تلخص — هاجم. لكل سبب من أسباب الحكم:
- ماذا قالت المحكمة؟ (اقتبس جملة حرفية من التسبيب)
- لماذا هذا الكلام خاطئ قانوناً؟
- ما البينة الموجودة في الملف التي تفند هذا الكلام؟

**المحور الثاني — تناقض الراتب (إذا وجد):**
هل اعتمدت المحكمة راتباً مختلفاً عما شهد به الشهود؟
- اذكر الراتب الذي اعتمدته المحكمة
- اذكر الراتب الذي شهد به كل شاهد بالاسم والجملة الحرفية
- هذا هو الدفع الأقوى — خطأ في وزن البينة

**المحور الثالث — Gap Analysis (الفجوة):**
ضع جدولاً مقارناً:
- كل مطالبة من لائحة الدعوى
- ما حكمت به المحكمة فيها
- لماذا رُدّت؟ وهل كان هناك بينة تثبتها أُغفلت؟

**المحور الرابع — تصنيف الدفوع بدقة:**

دفوع قوية — تستند لنص آمر لا سلطة تقديرية:
لكل دفع: الخطأ القانوني + جملة حرفية من الشاهد + المادة من السياق
ويجب ربط كل دفع (قدر الإمكان) بمادة من قانون البينات أو أصول المحاكمات الفلسطيني
ويجب تقديم **3 دفوع قوية على الأقل** إذا كانت الوقائع تسمح بذلك، مرتبة من الأقوى للأضعف

دفوع متوسطة — فساد استدلال أو قصور تسبيب:
لكل دفع: أين التناقض؟ ما الذي أغفلته المحكمة؟

دفوع ضعيفة — جدل موضوعي في السلطة التقديرية:
اذكرها كتحذير للمحامي — لا تستخدمها في الاستئناف

**المحور الخامس — الاستراتيجية الموصى بها:**
ما هو أول سبب يجب البدء به؟ ما الطلب المناسب؟ ما البينات الإضافية اللازمة؟

${buildStep2ProtocolFooter()}

أجب بـ JSON فقط — لا تضع أي نص خارج الـ JSON:
{
  "attackOnCourtReasoning": "مهاجمة تسبيب الحكم سطراً بسطر — لكل جملة من الحكم: لماذا هي خاطئة؟",
  "neutralAssessment": "ملخص المرحلة الأولى المحايدة: نقاط القوة والضعف للطرفين",
  "strategicPositioning": "ملخص المرحلة الثانية حسب clientRole مع خطة الدفوع",
  "salaryContradiction": "تناقض الراتب: المحكمة اعتمدت X شيكل، الشاهد فلان قال Y شيكل بنص حرفي",
  "gapAnalysis": "الفجوة بين كل مطالبة وما حُكم به — مع سبب الرد وهل كانت هناك بينة أُغفلت",
  "strongDefenses": "الدفوع القوية مرقمة — لكل دفع: الخطأ + جملة حرفية من الشاهد + المادة",
  "mediumDefenses": "الدفوع المتوسطة — فساد استدلال أو قصور تسبيب",
  "weakDefenses": "الدفوع الضعيفة — تجنبها لأنها جدل موضوعي",
  "legalErrors": "الأخطاء القانونية المحددة في الحكم",
  "missingEvidence": "البينات التي أغفلتها المحكمة رغم وجودها في الملف",
  "recommendedStrategy": "الاستراتيجية الكاملة الموصى بها للاستئناف"
}`;

  try {
    const response = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: 3600,
      }),
    });
    const data = await response.json() as any;
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      const p = JSON.parse(match[0]);
      console.log("[Step2] ✅ Analysis done. Strong defenses:", p.strongDefenses ? "FOUND ✓" : "NONE ✗");
      return {
        attackOnCourtReasoning: p.attackOnCourtReasoning || "",
        neutralAssessment: p.neutralAssessment || "",
        strategicPositioning: p.strategicPositioning || "",
        salaryContradiction: p.salaryContradiction || "",
        gapAnalysis: p.gapAnalysis || "",
        strongDefenses: p.strongDefenses || "",
        mediumDefenses: p.mediumDefenses || "",
        weakDefenses: p.weakDefenses || "",
        legalErrors: p.legalErrors || "",
        missingEvidence: p.missingEvidence || "",
        recommendedStrategy: p.recommendedStrategy || "",
      };
    }
  } catch (err) {
    console.error("[Step2] Error:", err);
  }

  return {
    attackOnCourtReasoning: "", neutralAssessment: "", strategicPositioning: "", salaryContradiction: "", gapAnalysis: "",
    strongDefenses: "", mediumDefenses: "", weakDefenses: "",
    legalErrors: "", missingEvidence: "", recommendedStrategy: "",
  };
}

function evaluateDefenseQuality(analysis: Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>>): {
  ok: boolean;
  issues: string[];
} {
  const issues: string[] = [];
  const strong = normalizeToText(analysis.strongDefenses);
  const legalErrors = normalizeToText(analysis.legalErrors);
  const attack = normalizeToText(analysis.attackOnCourtReasoning);

  const strongItemsCount = (strong.match(/(^|\n)\s*(\d+[\)\.\-]|[-•])/g) || []).length;
  if (strongItemsCount < 3) issues.push("عدد الدفوع القوية أقل من 3.");
  if (!/(المادة|مادة)\s*\(?\s*\d+\s*\)?/i.test(strong)) issues.push("الدفوع القوية بلا مواد قانونية مرقمة.");
  if (!/(قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,6}\/\d{1,6}|\d{1,6})/i.test(strong)) issues.push("لا يوجد استشهاد بحكم/قرار نقض مرقم في الدفوع القوية.");
  if (!/[\"“”«»].+?[\"“”«»]/.test(strong)) issues.push("لا توجد اقتباسات حرفية كافية داخل الدفوع القوية.");
  if (attack.trim().length < 120) issues.push("مهاجمة تسبيب الحكم ضعيفة أو قصيرة جداً.");
  if (legalErrors.trim().length < 80) issues.push("استخراج الأخطاء القانونية غير كافٍ.");

  return { ok: issues.length === 0, issues };
}

async function enforceDefenseQualityGate(
  fileData: Awaited<ReturnType<typeof step1_ReadFile>>,
  legalContext: string,
  sessionAuthorityBlock: string,
  clientRole: ClientRole,
  analysis: Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>>
): Promise<Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>>> {
  const quality = evaluateDefenseQuality(analysis);
  if (quality.ok) return analysis;

  const prompt = `أنت Reviewer قانوني صارم.
المخرجات الحالية مرفوضة بسبب:
${quality.issues.map(i => `- ${i}`).join("\n")}

أعد توليد JSON جديد بنفس الحقول المطلوبة، مع الالتزام الصارم:
1) 3 دفوع قوية على الأقل.
2) كل دفع قوي يجب أن يتضمن: واقعة/اقتباس حرفي + مادة قانونية مرقمة + قرار نقض مرقم.
3) مهاجمة تسبيب الحكم تكون مباشرة وقوية لا تقل عن 3 نقاط.
4) لا تضف معلومات خارج الملف أو السياق.

## صفة المستخدم
${clientRole}

## مرجعية الجلسة
${sessionAuthorityBlock}

## ملف القضية
- المحكمة: ${fileData.courtName}
- رقم القضية: ${fileData.caseNumber}
- التاريخ: ${fileData.dateOfJudgment}
- منطوق الحكم: ${fileData.verdict}
- الطلبات: ${fileData.claimsInPetition}
- الشهادات: ${fileData.witnessStatements}
- البينات: ${fileData.evidenceList}
- الوقائع: ${fileData.rawFacts}

## السياق القانوني
${legalContext}

## JSON المطلوب
{
  "attackOnCourtReasoning": "",
  "neutralAssessment": "",
  "strategicPositioning": "",
  "salaryContradiction": "",
  "gapAnalysis": "",
  "strongDefenses": "",
  "mediumDefenses": "",
  "weakDefenses": "",
  "legalErrors": "",
  "missingEvidence": "",
  "recommendedStrategy": ""
}`;

  try {
    const response = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.1,
        max_tokens: 3600,
      }),
    });
    const data = await response.json() as any;
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return analysis;
    const p = JSON.parse(match[0]);
    const revised = {
      attackOnCourtReasoning: p.attackOnCourtReasoning || "",
      neutralAssessment: p.neutralAssessment || "",
      strategicPositioning: p.strategicPositioning || "",
      salaryContradiction: p.salaryContradiction || "",
      gapAnalysis: p.gapAnalysis || "",
      strongDefenses: p.strongDefenses || "",
      mediumDefenses: p.mediumDefenses || "",
      weakDefenses: p.weakDefenses || "",
      legalErrors: p.legalErrors || "",
      missingEvidence: p.missingEvidence || "",
      recommendedStrategy: p.recommendedStrategy || "",
    };
    return evaluateDefenseQuality(revised).ok ? revised : analysis;
  } catch {
    return analysis;
  }
}

function buildDefenseGateBlockResponse(
  analysis: Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>>,
  issues: string[],
  fileData: Awaited<ReturnType<typeof step1_ReadFile>>
): string {
  const previewStrong = normalizeToText(analysis.strongDefenses).slice(0, 1200);
  return [
    "تم إيقاف الإخراج النهائي لأن جودة الدفوع لم تحقق معيار Stable Mode.",
    "",
    "أسباب الرفض:",
    ...issues.map(i => `- ${i}`),
    "",
    "ملخص قراءة الملف (للتحقق السريع):",
    `- المحكمة: ${fileData.courtName || "غير واضح"}`,
    `- رقم القضية: ${fileData.caseNumber || "غير واضح"}`,
    `- تاريخ الحكم: ${fileData.dateOfJudgment || "غير واضح"}`,
    `- المبالغ: ${fileData.amounts || "غير واضحة"}`,
    "",
    "مسودة الدفوع الحالية (مقتطف):",
    previewStrong || "لا يوجد.",
    "",
    "الرجاء إعادة المحاولة بعد تحسين المدخلات (وضوح النص/الصفحات الأخيرة/المنطوق)، وسيتم التوليد مجدداً بمعيار الدفوع القوية.",
  ].join("\n");
}

/**
 * دالة extractCaseFactsFromFiles المحسّنة — تستدعي Step1 فقط
 * للتوافق مع الكود القديم
 */
export async function extractCaseFactsFromFiles(
  files: Array<{ filename: string; text: string }>,
  userRequest: string
): Promise<{
  structuredFacts: string;
  caseType: string;
  parties: string;
  caseNumber: string;
  courtName: string;
  amounts: string;
  verdict: string;
  witnesses: string;
}> {
  const step1 = await step1_ReadFile(files);
  return {
    structuredFacts: step1.rawFacts,
    caseType: step1.caseType,
    parties: step1.parties,
    caseNumber: step1.caseNumber,
    courtName: step1.courtName,
    amounts: step1.amounts,
    verdict: step1.verdict,
    witnesses: step1.witnesses,
  };
}

/**
 * التعديل 4 - استخلاص المبادئ القانونية من قرارات النقض
 * بدل إرسال نص القرار الكامل، نستخلص المبدأ القانوني أولاً
 */
export function extractRulingPrinciple(rulingText: string, rulingFilename: string): string {
  // استخرج رقم القرار
  const numMatch = rulingFilename.match(/(\d+)/) || rulingText.match(/(?:رقم|رقـم)\s*[:\-]?\s*(\d{4}\/\d+|\d+\/\d{4}|\d+)/i);
  const rulingNum = numMatch ? numMatch[1] : "غير محدد";

  // استخرج السنة
  const yearMatch = rulingText.match(/(?:لسنة|سنة)\s*(\d{4})/i) || rulingFilename.match(/(\d{4})/);
  const year = yearMatch ? yearMatch[1] : "";

  // استخرج المنطوق
  const verdictMatch = rulingText.match(/(?:لـذلك|لذلك|تقرر محكمة|قررت المحكمة)[:\s]+([^.]{20,300})/i);
  const verdict = verdictMatch ? verdictMatch[1].trim() : "";

  // استخرج المبدأ - ابحث عن الجمل القانونية المهمة
  const principlePatterns = [
    /(?:وحيث|ولما كان|إذ إن|حيث إن)\s+([^.]{50,400}\.)/gi,
    /(?:أكدت المحكمة|قضت المحكمة|ذهبت المحكمة)\s+(?:بأن|إلى أن)\s+([^.]{30,300}\.)/gi,
    /(?:المبدأ|القاعدة|الأصل)\s+(?:القانوني|العام)\s*[:\-]\s*([^.]{30,300}\.)/gi,
  ];

  const principles: string[] = [];
  for (const pattern of principlePatterns) {
    const matches = Array.from(rulingText.matchAll(pattern));
    for (const m of matches.slice(0, 2)) {
      if (m[1] && m[1].trim().length > 40) {
        principles.push(m[1].trim());
      }
    }
    if (principles.length >= 2) break;
  }

  // بناء ملخص القرار
  const parts = [
    `▶ قرار النقض رقم ${rulingNum}${year ? " لسنة " + year : ""}:`,
    principles.length > 0 ? `المبدأ القانوني: ${principles[0]}` : "",
    verdict ? `المنطوق: ${verdict}` : "",
    `نص القرار:\n${rulingText.substring(0, 800)}`,
  ].filter(Boolean);

  return parts.join("\n");
}

/**
 * Template Injection - استخراج هيكل النموذج بدقة
 * يفصل النموذج عن باقي السياق ويضعه كتعليمات إلزامية منفصلة
 */
function injectTemplateAsSystemInstruction(
  templateResults: SearchResult[],
  requestType: "appeal" | "response" | "lawsuit" | "general"
): string {
  if (templateResults.length === 0) return "";

  // اختر أفضل نموذج حسب نوع الطلب
  let bestTemplate = templateResults[0];

  if (requestType === "appeal") {
    bestTemplate = templateResults.find(r =>
      /(استئناف)/i.test(r.filename || "") ||
      /(استئناف)/i.test(r.text.substring(0, 200))
    ) || templateResults[0];
  } else if (requestType === "response") {
    bestTemplate = templateResults.find(r =>
      /(جوابية)/i.test(r.filename || "") ||
      /(جوابية)/i.test(r.text.substring(0, 200))
    ) || templateResults[0];
  } else if (requestType === "lawsuit") {
    bestTemplate = templateResults.find(r =>
      /(دعوى|لائحة)/i.test(r.filename || "") ||
      /(دعوى)/i.test(r.text.substring(0, 200))
    ) || templateResults[0];
  }

  // استخرج هيكل النموذج - الأجزاء الثابتة فقط
  const templateText = bestTemplate.text;

  return `
╔══════════════════════════════════════════════════════════════╗
║          🔴 نموذج إلزامي - يجب الالتزام بهيكله حرفياً       ║
╚══════════════════════════════════════════════════════════════╝

المصدر: ${bestTemplate.filename || "نموذج قانوني فلسطيني"}

⚠️ تعليمات Template Injection الإلزامية:
1. يجب أن يبدأ ردك بنفس الجملة الافتتاحية الموجودة في النموذج
2. يجب أن تتبع نفس تسلسل الأقسام والعناوين الموجودة في النموذج
3. يجب أن تنتهي بنفس صيغة الطلب والتوقيع الموجودة في النموذج
4. كل جملة ثابتة في النموذج تبقى كما هي - فقط البيانات المتغيرة تُستبدل
5. لا تضف أقساماً أو عناوين غير موجودة في النموذج
6. الأسلوب والصياغة القانونية يجب أن تطابق النموذج حرفياً

النموذج الكامل للاتباع:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${templateText}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

🔴 تذكير: النموذج أعلاه هو القالب الإلزامي. استبدل فقط:
- أسماء الأطراف ببيانات القضية الحالية
- أرقام القضايا والتواريخ ببيانات القضية الحالية
- الوقائع والأسباب بوقائع القضية الحالية
- أبقِ كل الجمل القانونية الثابتة كما هي تماماً
`;
}

/**
 * التعرف الذكي على نوع الوثيقة المطلوبة من طلب المستخدم
 */
function detectRequestedDocType(userRequest: string): string {
  const req = userRequest;
  if (/(استئناف)/i.test(req)) return "استئناف";
  if (/(مرافعة|مرافعات)/i.test(req)) return "مرافعة";
  if (/(جوابية|رد على لائحة|لائحة جوابية)/i.test(req)) return "لائحة جوابية";
  if (/(لائحة دعوى|دعوى|اكتب.*دعوى)/i.test(req)) return "لائحة دعوى";
  if (/(عقد إيجار|إيجار)/i.test(req)) return "عقد إيجار";
  if (/(عقد بيع|بيع سيارة|بيع عقار|بيع)/i.test(req)) return "عقد بيع";
  if (/(وكالة|توكيل)/i.test(req)) return "وكالة قانونية";
  if (/(إنذار|إشعار قانوني)/i.test(req)) return "إنذار قانوني";
  if (/(شكوى|استدعاء جزائي)/i.test(req)) return "شكوى جزائية";
  if (/(طلب تأجيل|طلب ضم|طلب خبرة|طلب|عريضة)/i.test(req)) return "طلب قضائي";
  if (/(صلح|تسوية|اتفاقية)/i.test(req)) return "اتفاقية صلح";
  if (/(تحليل|حلل|دفوع|استخرج)/i.test(req)) return "تحليل قانوني";
  return "وثيقة قانونية";
}

/**
 * بناء سياق الأسلوب والمبادئ من الطبقتين الجديدتين
 * هذا هو قلب نظام التعلم التراكمي
 */
async function buildStyleAndPrinciplesContext(
  userRequest: string,
  docType: string,
  caseQuery: string,
  options?: { includeStyles?: boolean; includePrinciples?: boolean }
): Promise<{ styleContext: string; principlesContext: string }> {
  const includeStyles = options?.includeStyles ?? true;
  const includePrinciples = options?.includePrinciples ?? true;

  // البحث المتوازي في الطبقتين
  const [styles, principles] = await Promise.all([
    includeStyles ? searchStyles(docType + " " + userRequest, 3) : Promise.resolve([]),
    includePrinciples ? searchPrinciples(caseQuery, 6) : Promise.resolve([]),
  ]);

  // بناء سياق الأسلوب
  let styleContext = "";
  if (styles.length > 0) {
    styleContext = `
╔══════════════════════════════════════════════════════╗
║         أسلوب الكتابة المستخلص من نماذجك            ║
╚══════════════════════════════════════════════════════╝
${styles.map((s, i) => `
【نموذج ${i + 1}】 نوع: ${s.docType}
▸ افتتاح: ${s.openingStyle}
▸ ختام: ${s.closingStyle}
▸ هيكل: ${s.structure}
▸ عبارات مميزة: ${s.keyPhrases}
`).join("\n")}
⚠️ التزم بهذا الأسلوب والهيكل في كتابتك — هذا أسلوب المحامين الفلسطينيين الحقيقي.`.trim();
  }

  // بناء سياق المبادئ
  let principlesContext = "";
  if (principles.length > 0) {
    principlesContext = `
╔══════════════════════════════════════════════════════╗
║      مبادئ قرارات النقض المستخلصة والمتراكمة         ║
╚══════════════════════════════════════════════════════╝
${principles.map((p, i) => `
【مبدأ ${i + 1}】 ${p.caseType} | الموضوع: ${p.subject || "عام"} | القرار: ${p.rulingNumber}/${p.rulingYear}
▸ المبدأ: ${p.principle}
▸ المواد: ${p.articles}
▸ مصطلحات: ${p.legalTerms || "—"}
`).join("\n")}
استخدم هذه المبادئ مباشرةً في الدفوع — اذكر رقم القرار مع كل مبدأ بصيغة:
"وعملاً بما استقرت عليه محكمة النقض في الحكم رقم [X/Y]...".`.trim();
  }

  console.log(`[StylePrinciples] Styles: ${styles.length} | Principles: ${principles.length}`);
  return { styleContext, principlesContext };
}

async function extractAndStoreUploadedJudgmentPrinciples(
  files: Array<{ filename: string; text: string }>
): Promise<void> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) return;

  const candidates = files.filter(f => {
    const kind = classifyUploadedDoc(f.filename, f.text);
    return kind === "cassation" || kind === "court_judgment_or_case";
  });
  if (!candidates.length) return;

  await Promise.all(candidates.map(async (f) => {
    try {
      const tail = extractEofTail(f.text, 0.2, 28_000);
      const prompt = `استخرج من الحكم التالي JSON فقط:
{
  "principle": "المبدأ القانوني Ratio Decidendi في سطرين",
  "subject": "موضوع المبدأ (مثل بطلان المخالصة/الفصل التعسفي/تقادم/عبء الإثبات)",
  "legalTerms": "مصطلحات قضائية/نقضية مميزة مفصولة بـ ||",
  "caseType": "عمالي/مدني/جزائي/إداري/تجاري",
  "articles": "المواد القانونية المذكورة",
  "rulingNumber": "رقم الحكم/النقض",
  "rulingYear": "السنة",
  "finalVerdict": "منطوق الحكم المختصر",
  "finalAmounts": "الأرقام النهائية من الخاتمة"
}

النص:
${f.text.slice(0, 7000)}

ذيل الحكم (لمنطوق الصفحة الأخيرة):
${tail}`;

      const response = await fetch(DEEPSEEK_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
          max_tokens: 1200,
        }),
      });
      const data = await response.json() as any;
      const raw = data?.choices?.[0]?.message?.content || "{}";
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return;
      const parsed = JSON.parse(jsonMatch[0]);
      const principle = normalizeToText(parsed.principle).trim();
      if (principle.length < 20) return;

      const subject = normalizeToText(parsed.subject).trim() || classifyPrincipleSubject(principle);
      const principleText = `المبدأ: ${principle} | الموضوع: ${subject} | المصطلحات: ${normalizeToText(parsed.legalTerms)} | النوع: ${normalizeToText(parsed.caseType)} | المواد: ${normalizeToText(parsed.articles)} | القرار: ${normalizeToText(parsed.rulingNumber)}/${normalizeToText(parsed.rulingYear)} | المنطوق: ${normalizeToText(parsed.finalVerdict)} | الأرقام النهائية: ${normalizeToText(parsed.finalAmounts)}`;
      const embeddings = await generateEmbeddings([principleText]);

      await upsertVectors([{
        id: `session_principle_${nanoid(10)}`,
        values: embeddings[0],
        metadata: {
          filename: f.filename,
          category: "principle",
          sourceType: "session-upload",
          principle,
          subject,
          legalTerms: normalizeToText(parsed.legalTerms),
          caseType: normalizeToText(parsed.caseType),
          articles: normalizeToText(parsed.articles),
          rulingNumber: normalizeToText(parsed.rulingNumber),
          rulingYear: normalizeToText(parsed.rulingYear),
          finalVerdict: normalizeToText(parsed.finalVerdict),
          finalAmounts: normalizeToText(parsed.finalAmounts),
          text: principleText,
        } as any,
      }], NAMESPACE_PRINCIPLES);
    } catch (err) {
      console.error("[Principles] session principle extraction failed:", err);
    }
  }));
}

/**
 * الدالة الرئيسية لتحليل الملفات مع Pre-Processing كامل + Template Injection
 */
export async function analyzeFilesWithPreProcessing(
  files: Array<{ filename: string; text: string }>,
  userRequest: string,
  conversationHistory: ChatMessage[] = [],
  options?: { onProgress?: (event: AgentProgressEvent) => void; reasoningMode?: ReasoningMode }
): Promise<{
  response: string;
  sources: SearchResult[];
  metrics?: {
    reviewRounds: number;
    rejectionCount: number;
    groundingViolations: number;
    finalRiskFlags: number;
    readingGateBlocked?: boolean;
    defenseGateBlocked?: boolean;
    readingGateReason?: string;
    defenseGateReason?: string;
  };
}> {
  const reasoningMode = effectiveReasoningMode(options?.reasoningMode);

  console.log("[V15] 🚀 Starting 3-Step Harvey Methodology for", files.length, "files");
  const clientRole = detectClientRole(userRequest);

  // Knowledge feedback loop: learn from uploaded cassation/final judgments.
  extractAndStoreUploadedJudgmentPrinciples(files).catch(err =>
    console.error("[Principles] background learning loop failed:", err)
  );

  const authorityDocs: SessionAuthorityDoc[] = files.map(f => ({
    filename: f.filename,
    kind: classifyUploadedDoc(f.filename, f.text),
    excerpt: f.text.slice(0, 3600),
  }));
  const sessionAuthorityBlock = buildSessionAuthorityBlock(authorityDocs);

  // ══════════════════════════════════════════════
  // الخطوة 0: التعرف على نوع الوثيقة المطلوبة
  // ══════════════════════════════════════════════
  const docType = detectRequestedDocType(userRequest);
  console.log("[V15] Document type detected:", docType);

  // ══════════════════════════════════════════════
  // الخطوة 1: القراءة الذكية للملف
  // يذهب مباشرة لمنطوق الحكم أولاً
  // ══════════════════════════════════════════════
  console.log("[Step1] Reading files intelligently...");
  const fileData = await step1_ReadFile(files);
  console.log("[Step1] ✅ Done. Verdict:", fileData.verdict ? "FOUND" : "NOT FOUND", "| Case type:", fileData.caseType);
  const readReport = `
تقرير القراءة الأولية (Read Report):
- درجة الثقة: ${fileData.extractionConfidence}
- المحكمة: ${fileData.courtName || "غير واضح"}
- رقم القضية: ${fileData.caseNumber || "غير واضح"}
- تاريخ الحكم: ${fileData.dateOfJudgment || "غير واضح"}
- المنطوق: ${fileData.verdict ? "تم استخراجه" : "غير واضح"}
- المبالغ: ${fileData.amounts || "غير واضحة"}
`.trim();
  const MIN_READING_CONFIDENCE = 0.82;
  if (fileData.extractionConfidence < MIN_READING_CONFIDENCE || !fileData.verdict.trim()) {
    const evidencePreview = (fileData.evidenceSpans || []).slice(0, 3).map((s, i) => `${i + 1}) ${s.label}: "${s.quote.slice(0, 220)}"`).join("\n");
    const blocked = [
      "تعذر إكمال التحليل القانوني لأن دقة قراءة الملف غير كافية حالياً.",
      `درجة الثقة الحالية: ${fileData.extractionConfidence} (المطلوب ≥ ${MIN_READING_CONFIDENCE})`,
      "",
      "نتيجة القراءة الأولية:",
      `- المحكمة: ${fileData.courtName || "غير واضح"}`,
      `- رقم القضية: ${fileData.caseNumber || "غير واضح"}`,
      `- تاريخ الحكم: ${fileData.dateOfJudgment || "غير واضح"}`,
      `- منطوق الحكم: ${fileData.verdict ? "مستخرج جزئياً" : "غير واضح"}`,
      "",
      "شواهد القراءة (مقتطفات):",
      evidencePreview || "- لا توجد مقتطفات موثوقة كافية.",
      "",
      "يرجى إعادة رفع نسخة أوضح (PDF نصي أو OCR أدق) أو تزويدي بصورة الصفحة الأخيرة للمنطوق لإتمام التحليل بدقة.",
    ].join("\n");
    return {
      response: blocked,
      sources: [],
      metrics: {
        reviewRounds: 0,
        rejectionCount: 0,
        groundingViolations: 0,
        finalRiskFlags: 0,
        readingGateBlocked: true,
        defenseGateBlocked: false,
        readingGateReason: fileData.verdict.trim() ? "low_reading_confidence" : "missing_verdict",
      },
    };
  }

  // تحديد نوع الطلب — لا صياغة ضمنية من مجرد رفع حكم
  const taskIntent = detectFileTaskIntent(userRequest);
  const isDraftingAppeal = taskIntent === "drafting" && /(استئناف)/i.test(userRequest);
  const isDraftingResponse = taskIntent === "drafting" && /(جوابية|رد على لائحة)/i.test(userRequest);
  const isDraftingLawsuit = taskIntent === "drafting" && /(لائحة دعوى|اكتب.*دعوى)/i.test(userRequest);
  const isDrafting = taskIntent === "drafting";
  const isAnalysis = !isDrafting;

  const requestType: "appeal" | "response" | "lawsuit" | "general" =
    isDraftingAppeal ? "appeal" :
    isDraftingResponse ? "response" :
    isDraftingLawsuit ? "lawsuit" : "general";

  const caseTypeForSearch = (fileData.caseType || "").includes("جزائي") ? "criminal" : "civil";

  // ══════════════════════════════════════════════
  // البحث في Pinecone + الطبقتين الجديدتين — كل شيء موازٍ
  // ══════════════════════════════════════════════
  console.log("[Search] Searching Pinecone + Principles + Styles...");
  const searchTerm = buildSearchTermFromCase(fileData, userRequest);
  const templateQuery = `${searchTerm} ${userRequest} نموذج لائحة صياغة`.trim();
  const [templateRows, rulingsResults, lawResults, styleAndPrinciples] = await Promise.all([
    searchLegalDocuments(templateQuery, {
      topK: 8,
      category: "templates",
      minScore: 0.17,
      includeRulings: false,
      namespace: "",
    }),
    searchLegalContext(
      (isDraftingAppeal ? "استئناف " : isDraftingResponse ? "جوابية " : "") + searchTerm,
      undefined,
      caseTypeForSearch as any
    ),
    searchLegalContext(searchTerm, undefined, caseTypeForSearch as any),
    buildStyleAndPrinciplesContext(userRequest, docType, searchTerm, {
      includeStyles: isDrafting,
      includePrinciples: true,
    }),
  ]);

  const templateResults: SearchResult[] = templateRows.map(r => ({
    text: r.metadata.text,
    filename: r.metadata.filename,
    category: r.metadata.category,
    articleNumber: r.metadata.articleNumber,
    caseType: r.metadata.caseType,
    score: r.score || 0,
  }));

  const { styleContext, principlesContext } = styleAndPrinciples;

  // دمج وتنظيم نتائج البحث
  const seen = new Set<string>();
  const allResults: SearchResult[] = [];
  const enrichedResults: SearchResult[] = [];

  for (const r of templateResults) {
    const key = (r.filename || "") + (r.text?.slice(0, 50) ?? "");
    if (!seen.has(key)) { seen.add(key); allResults.push(r); enrichedResults.push(r); }
  }
  for (const r of [...rulingsResults, ...lawResults]) {
    const key = (r.filename || "") + (r.text?.slice(0, 50) ?? "");
    if (!seen.has(key)) {
      seen.add(key); allResults.push(r);
      const isRuling = r.category === "rulings" || r.filename?.includes("نقض") || r.filename?.includes("قرار");
      enrichedResults.push(isRuling ? { ...r, text: extractRulingPrinciple(r.text, r.filename || "") } : r);
    }
  }

  const isTemplateRow = (r: SearchResult) => r.category === "templates" || r.category === "template";
  const legalContextText = buildContext(
    isDrafting ? enrichedResults.filter(r => !isTemplateRow(r)) : enrichedResults,
  );
  console.log("[Search] ✅ Found", allResults.length, "sources");

  // Multi-Agent path is experimental: keep it disabled by default until quality is proven.
  // Enable only with explicit env toggle.
  const enableMultiAgentExperiment = process.env.ENABLE_MULTI_AGENT_EXPERIMENT === "true";
  const isHeavyFileFlow =
    enableMultiAgentExperiment &&
    files.length > 0 &&
    (isAnalysis || isDrafting) &&
    (reasoningMode === "advanced");
  if (isHeavyFileFlow) {
    try {
      const fullText = files.map(f => `\n[ملف: ${f.filename}]\n${f.text}`).join("\n\n");
      const orchestrated = await runMultiAgentPipeline({
        fullText,
        eofTail: extractEofTail(fullText, 0.35, 120_000),
        userRequest,
        clientRole,
        retrieveLegalSources: async (query: string) => {
          const [rulings, laws] = await Promise.all([
            searchLegalContext(query, "rulings" as any, caseTypeForSearch as any),
            searchLegalContext(query, undefined, caseTypeForSearch as any),
          ]);
          const merged = [...rulings, ...laws];
          const dedup = new Map<string, SearchResult>();
          for (const s of merged) {
            const k = `${s.filename}:${(s.text || "").slice(0, 90)}`;
            if (!dedup.has(k)) dedup.set(k, s);
          }
          return Array.from(dedup.values()).slice(0, 12);
        },
        onProgress: options?.onProgress,
      });
      const responseWithRisk = orchestrated.finalRiskFlags.length
        ? `${orchestrated.response}\n\nتنبيهات تدقيقية داخلية:\n- ${orchestrated.finalRiskFlags.join("\n- ")}`
        : orchestrated.response;
      // Safety net: if experimental output is weak/too short, fallback to classic proven path.
      if (!responseWithRisk || responseWithRisk.trim().length < 220) {
        throw new Error("multi-agent output below quality threshold");
      }
      return {
        response: responseWithRisk || "تعذر إنتاج صياغة نهائية دقيقة في مسار الوكلاء المتعددين.",
        sources: allResults,
        metrics: {
          reviewRounds: orchestrated.reviewRounds,
          rejectionCount: orchestrated.rejectionCount,
          groundingViolations: orchestrated.groundingViolations,
          finalRiskFlags: orchestrated.finalRiskFlags.length,
        },
      };
    } catch (err) {
      console.error("[MultiAgent] failed, fallback to classic pipeline:", err);
    }
  }

  // ══════════════════════════════════════════════
  // الخطوة 2: التحليل والتقييم — Gap Analysis
  // فقط للاستئناف والتحليل، ليس للطلبات البسيطة
  // ══════════════════════════════════════════════
  let analysis: Awaited<ReturnType<typeof step2_AnalyzeAndEvaluate>> | null = null;
  let defenseGateIssues: string[] = [];
  if (isDraftingAppeal || isAnalysis) {
    console.log("[Step2] Running Gap Analysis and defense evaluation...");
    analysis = await step2_AnalyzeAndEvaluate(fileData, legalContextText, sessionAuthorityBlock, clientRole);
    analysis = await enforceDefenseQualityGate(fileData, legalContextText, sessionAuthorityBlock, clientRole, analysis);
    const gateEval = evaluateDefenseQuality(analysis);
    defenseGateIssues = gateEval.issues;
    console.log("[Step2] ✅ Done. Strong defenses:", analysis.strongDefenses ? "FOUND" : "NONE");
  }

  // ══════════════════════════════════════════════
  // الخطوة 3: الكتابة — بناءً على مخرجات الخطوتين
  // ══════════════════════════════════════════════
  console.log("[Step3] Building final prompt for writing...");

  // Template Injection كـ system message منفصلة
  const templateInjection = isDrafting
    ? injectTemplateAsSystemInstruction(templateResults, requestType)
    : "";

  const libraryManifest = buildLibraryManifestSystemMessage(allResults);
  const systemMessages: ChatMessage[] = [
    { role: "system", content: LEGAL_ASSISTANT_SYSTEM_PROMPT },
    ...(libraryManifest ? [{ role: "system" as const, content: libraryManifest }] : []),
    ...(templateInjection ? [{ role: "system" as const, content: templateInjection }] : []),
  ];

  // بناء ملف القضية الكامل من مخرجات الخطوة 1
  const caseFile = `
╔══════════════════════════════════════════════════════╗
║              ملف القضية المستخرج بدقة               ║
╚══════════════════════════════════════════════════════╝

▸ المحكمة: ${fileData.courtName || "[غير محدد]"}
▸ رقم القضية: ${fileData.caseNumber || "[غير محدد]"}
▸ تاريخ الحكم: ${fileData.dateOfJudgment || "[غير محدد]"}
▸ نوع القضية: ${fileData.caseType || "[غير محدد]"}
▸ الأطراف: ${fileData.parties || "[غير محدد]"}
▸ المبالغ: ${fileData.amounts || "غير محدد"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📋 ما طلبه المدعي في لائحة الدعوى:
${fileData.claimsInPetition || "[غير محدد]"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚖️ منطوق الحكم المستأنف (النص الحرفي):
"${fileData.verdict || "تعذر استخراج منطوق واضح آلياً — تمت مراجعة نهاية الملف تقنياً (EOF) ويحتاج تدقيقاً بشرياً سريعاً"}"

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📜 أسباب الحكم وتسبيب المحكمة:
${fileData.courtJudgmentReasons || "[غير محدد]"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
💰 الراتب الذي اعتمدته المحكمة:
${fileData.courtSalaryAdopted || "[غير محدد]"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
👥 شهادات الشهود (نص حرفي):
${fileData.witnessStatements || fileData.witnesses || "لا شهود مذكورون"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📁 البينات والمستندات:
${fileData.evidenceList || "لا بينات محددة"}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📖 وقائع القضية التفصيلية:
${fileData.rawFacts}`.trim();

  // بناء تقرير التحليل من مخرجات الخطوة 2
  const analysisReport = analysis ? `
╔══════════════════════════════════════════════════════╗
║        تقرير التحليل الاستئنافي المعمّق              ║
╚══════════════════════════════════════════════════════╝

⚔️ مهاجمة تسبيب الحكم مباشرة:
${analysis.attackOnCourtReasoning}

🧭 المرحلة الأولى (تحليل محايد):
${analysis.neutralAssessment}

🎯 المرحلة الثانية (تموضع استراتيجي حسب صفة المستخدم):
${analysis.strategicPositioning}

💰 تناقض الراتب بين المحكمة والشهود:
${analysis.salaryContradiction}

🔍 Gap Analysis — الفجوة بين الطلبات والحكم:
${analysis.gapAnalysis}

💪 الدفوع القوية (ابدأ بها):
${analysis.strongDefenses}

⚡ الدفوع المتوسطة:
${analysis.mediumDefenses}

⚠️ الدفوع الضعيفة (تجنبها):
${analysis.weakDefenses}

❌ الأخطاء القانونية في الحكم:
${analysis.legalErrors}

🔦 البينات التي أغفلتها المحكمة:
${analysis.missingEvidence}

🎯 الاستراتيجية الموصى بها:
${analysis.recommendedStrategy}`.trim() : "";

  // Speed path: when user asked analysis, return analysis directly (no long drafting pass).
  if (isAnalysis && !isDrafting) {
    if (defenseGateIssues.length) {
      return {
        response: buildDefenseGateBlockResponse(analysis!, defenseGateIssues, fileData),
        sources: allResults,
        metrics: {
          reviewRounds: 0,
          rejectionCount: 0,
          groundingViolations: 0,
          finalRiskFlags: 0,
          readingGateBlocked: false,
          defenseGateBlocked: true,
          defenseGateReason: defenseGateIssues[0] || "defense_quality_gate_failed",
        },
      };
    }
    const response = `${readReport}\n\n${buildDirectAnalysisResponse(fileData, analysis, principlesContext, clientRole)}`;
    return { response, sources: allResults };
  }

  // بناء الـ prompt النهائي للكتابة
  const finalPrompt = `${sessionAuthorityBlock ? sessionAuthorityBlock + "\n\n" : ""}${legalContextText ? legalContextText + "\n\n" : ""}${principlesContext ? principlesContext + "\n\n" : ""}${styleContext ? styleContext + "\n\n" : ""}

${caseFile}

${readReport}

${analysisReport ? analysisReport + "\n\n" : ""}

## طلب المستخدم:
${userRequest}

## نوع الوثيقة المطلوبة: ${docType}

## تعليمات الكتابة الإلزامية — أسلوب المحامي الفلسطيني الاحترافي:
${isDraftingAppeal ? `
اكتب الاستئناف كاملاً بأسلوب الفقرة المتصلة الرصينة — لا رؤوس أقلام.

قواعد إلزامية لكل سبب:
1. ابدأ بـ: "أخطأت محكمة الدرجة الأولى مع الاحترام في..."
2. اقتبس جملة حرفية من تسبيب الحكم ثم فندها: "إذ قالت المحكمة في حكمها: '...' غير أن هذا القول مردود عليه لأن..."
3. اربط بشهادة الشاهد بالنص الحرفي: "حيث صرّح الشاهد [الاسم] أمام المحكمة بأن '...'"
4. استند للمادة القانونية من السياق بنصها الحرفي
5. استشهد بقرار نقض من السياق برقمه الكامل
6. اختم بـ: "وبالتالي يكون الحكم المستأنف قد جاء مخالفاً لصحيح القانون وواجب الفسخ"
7. ضمن كل سبب صيغة سابقة ملزمة عند توفرها:
   "وعملاً بما استقرت عليه محكمة النقض في الحكم رقم (...) الذي تم تحليله سابقاً..."
8. اربط كل سبب بمادة قانونية رقمية من قانون البينات أو أصول المحاكمات الفلسطيني متى كانت منطبقة

ابدأ بالدفوع القوية من تقرير التحليل — تجنب الضعيفة.
اقتبس منطوق الحكم المستأنف بالنص الحرفي في المقدمة.
اكتب بالكامل — لا اختصار ولا نقاط معلقة.
` : isDraftingResponse ? `
اكتب اللائحة الجوابية بأسلوب الفقرة المتصلة.
لكل دفع: واقعة من الملف + مادة قانونية من السياق + قرار نقض.
ابدأ بالدفوع الشكلية ثم الموضوعية. اكتب بالكامل.
` : isDraftingLawsuit ? `
اكتب لائحة الدعوى الكاملة بالأسلوب الفلسطيني.
استند للوقائع المستخرجة والمواد القانونية من السياق.
` : isAnalysis ? `
قدم تقريراً تحليلياً قانونياً شاملاً مستنداً لتقرير التحليل أعلاه.
صنّف الدفوع: قوية → متوسطة → ضعيفة مع سبب التصنيف.
اربط كل دفع بشهادة شاهد حرفية وبأخطاء المحكمة.
` : `
نفذ الطلب بالاستناد للوقائع والمصادر القانونية أعلاه.
`}
- لا تخترع أي رقم مادة أو قرار غير موجود في السياق
- لا تكتب [يُستكمل] — استخدم البيانات المستخرجة من الملف
- اكتب بأسلوب محامٍ فلسطيني متمرس لا بأسلوب تقرير إداري
- أدرج الدفع بالمبدأ القضائي المتراكم فور ثبوت انطباقه على النزاع

${buildFinalWritingProtocolFooter()}`;

  if (isDrafting && defenseGateIssues.length) {
    return {
      response: buildDefenseGateBlockResponse(analysis!, defenseGateIssues, fileData),
      sources: allResults,
      metrics: {
        reviewRounds: 0,
        rejectionCount: 0,
        groundingViolations: 0,
        finalRiskFlags: 0,
        readingGateBlocked: false,
        defenseGateBlocked: true,
        defenseGateReason: defenseGateIssues[0] || "defense_quality_gate_failed",
      },
    };
  }

  // إرسال لـ DeepSeek
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY not configured");

  const messages: ChatMessage[] = [
    ...systemMessages,
    ...conversationHistory.slice(-4),
    { role: "user", content: finalPrompt },
  ];

  const maxRetries = 3;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[Step3] Writing attempt ${attempt}/${maxRetries}...`);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 150000);

      const response = await fetch(DEEPSEEK_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages,
          temperature: isDrafting ? 0.25 : 0.3,
          max_tokens: 8000,
          stream: false,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`DeepSeek API error: ${response.status} - ${errorText}`);
      }

      const data: any = await response.json();
      let assistantResponse = data.choices[0]?.message?.content || "عذراً، حدث خطأ. حاول مرة أخرى 🙏";
      assistantResponse = await enforceCitationAccuracy(
        assistantResponse,
        [legalContextText, principlesContext, styleContext].filter(Boolean).join("\n\n"),
        userRequest,
        apiKey
      );
      assistantResponse = applyLibrarySourceGroundingNotice(assistantResponse, allResults);
      console.log("[Step3] ✅ Writing complete:", assistantResponse.length, "chars");

      return { response: assistantResponse, sources: allResults };
    } catch (error: any) {
      console.error(`[Step3] Error (attempt ${attempt}/${maxRetries}):`, error.message);
      if (attempt === maxRetries) throw new Error(`فشل في كتابة المستند: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
    }
  }

  throw new Error("فشل في المعالجة بعد 3 محاولات");
}
