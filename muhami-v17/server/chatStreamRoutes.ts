import { Router } from "express";
import {
  streamChatWithLegalAssistant,
  chatWithLegalAssistant,
  applyLibrarySourceGroundingNotice,
  computeLibraryCitationMetrics,
  retrieveContextForCaseAnalysis,
  retrieveContextForPetitionSubject,
} from "./services/deepseek";
import { getConversation, addMessage, getConversationMessages, updateConversationTitle, addChatMetric } from "./db";
import { getUserFromRequest } from "./auth";

const router = Router();

/** يطابق نمط تحليل قضية طويل/من النموذج — دون طلب صياغة صريح — لاستخدام نفس استرجاع analyzeLegalCase في البث */
function shouldPreloadCaseAnalysisContext(message: string): boolean {
  const t = (message || "").trim();
  if (/(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(t)) return false;
  if (t.length >= 650) return true;
  if (/(ملف قضية|تحليل هذه القضية|تحليل قضية|الدفوع القانونية|تفاصيل القضية|ذات الصلة|الثغرات|نقاط الضعف)/i.test(t)) return true;
  return false;
}

/** نص يشبه نموذج لائحة (عدة حقول + موضوع) — لاسترجاع draftLegalPetition في البث */
function extractPetitionPreloadParams(text: string): { type: "lawsuit" | "response"; subject: string } | null {
  const t = (text || "").trim();
  const fieldMarks = [/المدعي\s*:/i, /المدعى عليه\s*:/i, /الموضوع\s*:/i, /الوقائع\s*:/i, /الطلبات\s*:/i];
  const n = fieldMarks.filter((m) => m.test(t)).length;
  if (n < 2 || t.length < 120) return null;
  const subjectMatch = t.match(/الموضوع\s*:\s*([^\n\r]+)/i);
  const subject = (subjectMatch?.[1] || t.slice(0, 400)).trim();
  if (subject.length < 8) return null;
  const type: "lawsuit" | "response" =
    /(لائحة\s*جوابية|صياغة\s+لائحة\s+جوابية|النوع\s*:\s*لائحة\s*جوابية)/i.test(t) ? "response" : "lawsuit";
  return { type, subject };
}

router.post("/stream", async (req, res) => {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return res.status(401).json({ error: "غير مصرح" });

    const { conversationId, message, reasoningMode: reasoningModeBody } = req.body;
    if (!conversationId || !message) return res.status(400).json({ error: "معلومات ناقصة" });
    const reasoningMode = reasoningModeBody === "advanced" ? "advanced" : "standard";

    const conversation = await getConversation(Number(conversationId), Number(user.id));
    if (!conversation) return res.status(404).json({ error: "المحادثة غير موجودة" });

    // Get history first (before saving current message) for nudge resolution.
    const previousHistory = await getConversationMessages(Number(conversationId));
    const rawMessage = String(message || "").trim();
    const isNudgeOnly = /^(اجب|أجب|رد|جاوب|جاوبني|اكمل|أكمل|تابع|كمل)$/i.test(rawMessage);
    let effectiveMessage = rawMessage;
    if (isNudgeOnly) {
      const previousUser = [...previousHistory].reverse().find((m: any) => m.role === "user" && String(m.content || "").trim().length > 3);
      if (previousUser) {
        effectiveMessage = `${String(previousUser.content).trim()}\n\n[طلب متابعة من المستخدم: أجب الآن بوضوح مباشر]`;
      }
    }

    // Save user message as sent by user (audit trail)
    await addMessage(Number(conversationId), "user", rawMessage);

    // Get updated history
    const history = await getConversationMessages(Number(conversationId));
    const chatHistory = history.slice(-6).map((m: any) => ({
      role: m.role as "user" | "assistant",
      content: m.content as string,
    }));

    // SSE headers
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    
    // Send thinking indicator
    res.write(`data: ${JSON.stringify({ type: "thinking", message: "جاري البحث في المصادر القانونية..." })}

`);
    res.write(`data: ${JSON.stringify({ type: "stage", stage: "context_search_started" })}\n\n`);

    let fullResponse = "";
    const startedAt = Date.now();
    let firstChunkAt: number | null = null;
    let hadFallback = false;
    const isDrafting = /(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(String(effectiveMessage));

    let streamPreload: Awaited<ReturnType<typeof retrieveContextForCaseAnalysis>> | undefined;

    try {
      if (isDrafting) {
        const petitionParams = extractPetitionPreloadParams(effectiveMessage);
        if (petitionParams) {
          try {
            streamPreload = await retrieveContextForPetitionSubject(petitionParams);
          } catch (preloadErr: any) {
            console.warn("[Chat Stream] Petition preload skipped:", preloadErr?.message || preloadErr);
          }
        }
      } else if (shouldPreloadCaseAnalysisContext(effectiveMessage)) {
        try {
          streamPreload = await retrieveContextForCaseAnalysis(effectiveMessage);
        } catch (preloadErr: any) {
          console.warn("[Chat Stream] Case-analysis preload skipped:", preloadErr?.message || preloadErr);
        }
      }

      if (streamPreload?.length) {
        res.write(
          `data: ${JSON.stringify({
            type: "stage",
            stage: "context_preloaded",
            count: streamPreload.length,
            mode: isDrafting ? "petition" : "case_analysis",
          })}\n\n`,
        );
      }

      res.write(`data: ${JSON.stringify({ type: "stage", stage: "stable_mode" })}\n\n`);
      const { sources } = await streamChatWithLegalAssistant(
        effectiveMessage,
        chatHistory,
        (chunk: string) => {
          if (firstChunkAt === null) firstChunkAt = Date.now();
          fullResponse += chunk;
          if (fullResponse.length === chunk.length) {
            res.write(`data: ${JSON.stringify({ type: "stage", stage: "model_stream_started" })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ type: "chunk", content: chunk })}\n\n`);
        },
        { reasoningMode, preloadedContext: streamPreload }
      );
      let retrievalSources: any[] = sources || [];
      let sourceFilenames = Array.from(new Set(retrievalSources.map((s: any) => s.filename)));

      // Fallback safety: some providers may end stream with empty chunks.
      if (!fullResponse.trim()) {
        hadFallback = true;
        res.write(`data: ${JSON.stringify({ type: "stage", stage: "fallback_non_stream" })}\n\n`);
        const fallback = await chatWithLegalAssistant(
          effectiveMessage,
          chatHistory,
          streamPreload?.length ? streamPreload : undefined,
          { reasoningMode }
        );
        fullResponse = fallback.response || "";
        retrievalSources = fallback.sources || [];
        sourceFilenames = Array.from(new Set(retrievalSources.map((s: any) => s.filename)));
        if (fullResponse.trim()) {
          if (firstChunkAt === null) firstChunkAt = Date.now();
          res.write(`data: ${JSON.stringify({ type: "chunk", content: fullResponse })}\n\n`);
        }
      }

      const groundedResponse = applyLibrarySourceGroundingNotice(fullResponse, retrievalSources);
      const lib = computeLibraryCitationMetrics(groundedResponse, retrievalSources);
      if (groundedResponse.length > fullResponse.length) {
        res.write(`data: ${JSON.stringify({ type: "chunk", content: groundedResponse.slice(fullResponse.length) })}\n\n`);
        fullResponse = groundedResponse;
      }

      res.write(`data: ${JSON.stringify({ type: "sources", sources: sourceFilenames })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "stage", stage: "completed" })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);

      // Save assistant message
      await addMessage(Number(conversationId), "assistant", fullResponse, sourceFilenames as string[]);
      const hasOfficialSources = sourceFilenames.some((s: string) => /(maqam|mjr|official|الجريدة الرسمية|حكم قضائي)/i.test(String(s)));
      await addChatMetric({
        conversationId: Number(conversationId),
        route: "chat-stream",
        ttftMs: firstChunkAt ? (firstChunkAt - startedAt) : null,
        totalMs: Date.now() - startedAt,
        hadFallback,
        isDrafting,
        hasSources: sourceFilenames.length > 0,
        hasOfficialSources,
        responseChars: fullResponse.length,
        libraryFilenameCited: lib.libraryFilenameCited,
        libraryNoticeAppended: lib.libraryNoticeAppended,
      });

      // Update title if first message
      if (history.length === 0) {
        const title = message.trim().substring(0, 60).replace(/[\r\n]+/g, " ");
        await updateConversationTitle(Number(conversationId), title || "محادثة جديدة");
      }

      res.end();
    } catch (error: any) {
      console.error("[Chat Stream] Error:", error);
      const emergencyText = /^(مرحبا|مرحباً|السلام عليكم|اهلا|أهلا|hello|hi)\s*$/i.test(String(message).trim())
        ? "مرحباً بك 🌟 أنا جاهز للمساعدة القانونية. أرسل سؤالك أو ارفع ملفاً وسأبدأ التحليل فوراً."
        : "تعذر إتمام التحليل في هذه المحاولة. أعد الإرسال وسأكمل مباشرة، أو أرسل طلبك بصيغة (حلل الحكم) أو (اكتب لائحة استئناف).";
      await addChatMetric({
        conversationId: Number(conversationId),
        route: "chat-stream-error",
        ttftMs: firstChunkAt ? (firstChunkAt - startedAt) : null,
        totalMs: Date.now() - startedAt,
        hadFallback,
        isDrafting,
        hasSources: false,
        hasOfficialSources: false,
        responseChars: emergencyText.length,
        libraryFilenameCited: null,
        libraryNoticeAppended: null,
      }).catch(() => {});
      res.write(`data: ${JSON.stringify({ type: "chunk", content: emergencyText })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "sources", sources: [] })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "error", error: error.message })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
      await addMessage(Number(conversationId), "assistant", emergencyText, []);
      res.end();
    }
  } catch (error: any) {
    console.error("[Chat Stream] Request error:", error);
    if (!res.headersSent) res.status(500).json({ error: error.message || "حدث خطأ" });
  }
});

export default router;