import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { z } from "zod";
import {
  createConversation, getUserConversations, getConversation,
  updateConversationTitle, deleteConversation, addMessage,
  getConversationMessages, getLegalDocuments, deleteLegalDocument, addChatMetric,
} from "./db";
import { chatWithLegalAssistant } from "./services/deepseek";
import { deleteVectorsByFilename } from "./services/pinecone";

const optionalReasoningMode = z.enum(["standard", "advanced"]).optional();

export const appRouter = router({

  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user ? {
      id: ctx.user.id,
      email: ctx.user.email,
      name: ctx.user.name,
      role: ctx.user.role,
    } : null),
    logout: publicProcedure.mutation(({ ctx }) => {
      ctx.res.clearCookie("muhami-session", { path: "/" });
      return { success: true };
    }),
  }),

  conversations: router({
    list: publicProcedure.query(async ({ ctx }) => {
      if (!ctx.user) return [];
      return getUserConversations(Number(ctx.user.id));
    }),

    create: protectedProcedure
      .input(z.object({ title: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        const id = await createConversation(Number(ctx.user.id), input.title);
        return { id };
      }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const conversation = await getConversation(input.id, Number(ctx.user.id));
        if (!conversation) throw new Error("المحادثة غير موجودة");
        const msgs = await getConversationMessages(input.id);
        return { conversation, messages: msgs };
      }),

    updateTitle: protectedProcedure
      .input(z.object({ id: z.number(), title: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await updateConversationTitle(input.id, input.title);
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const success = await deleteConversation(input.id, Number(ctx.user.id));
        if (!success) throw new Error("فشل حذف المحادثة");
        return { success: true };
      }),
  }),

  chat: router({
    send: protectedProcedure
      .input(z.object({
        conversationId: z.number(),
        message: z.string(),
        reasoningMode: optionalReasoningMode,
      }))
      .mutation(async ({ ctx, input }) => {
        const conversation = await getConversation(input.conversationId, Number(ctx.user.id));
        if (!conversation) throw new Error("المحادثة غير موجودة");

        await addMessage(input.conversationId, "user", input.message);

        const history = await getConversationMessages(input.conversationId);
        const chatHistory = history.slice(-10).map((m: any) => ({
          role: m.role as "user" | "assistant",
          content: m.content as string,
        }));

        const startedAt = Date.now();
        const result = await chatWithLegalAssistant(input.message, chatHistory, undefined, {
          reasoningMode: input.reasoningMode || "standard",
        });
        const { computeLibraryCitationMetrics } = await import("./services/deepseek");
        const lib = computeLibraryCitationMetrics(result.response, result.sources || []);

        await addMessage(input.conversationId, "assistant", result.response, result.sources.map((s: any) => s.filename));

        await addChatMetric({
          conversationId: input.conversationId,
          route: "chat-send",
          totalMs: Date.now() - startedAt,
          isDrafting: /(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(input.message),
          hasSources: (result.sources || []).length > 0,
          hasOfficialSources: (result.sources || []).some((s: any) => /(maqam|mjr|official|الجريدة الرسمية|حكم قضائي)/i.test(String(s?.filename || ""))),
          responseChars: (result.response || "").length,
          libraryFilenameCited: lib.libraryFilenameCited,
          libraryNoticeAppended: lib.libraryNoticeAppended,
        }).catch(() => {});

        if (history.length === 0) {
          await updateConversationTitle(input.conversationId, input.message.substring(0, 50));
        }

        return { response: result.response, sources: result.sources };
      }),

    analyzeCase: protectedProcedure
      .input(z.object({
        conversationId: z.number(),
        caseText: z.string(),
        reasoningMode: optionalReasoningMode,
      }))
      .mutation(async ({ ctx, input }) => {
        const conversation = await getConversation(input.conversationId, Number(ctx.user.id));
        if (!conversation) throw new Error("المحادثة غير موجودة");

        await addMessage(input.conversationId, "user", input.caseText);
        const startedAt = Date.now();
        const { analyzeLegalCase, computeLibraryCitationMetrics } = await import("./services/deepseek");
        const result = await analyzeLegalCase(input.caseText, {
          reasoningMode: input.reasoningMode || "standard",
        });
        const lib = computeLibraryCitationMetrics(result.response, result.sources || []);
        await addMessage(input.conversationId, "assistant", result.response, result.sources.map((s: any) => s.filename));

        await addChatMetric({
          conversationId: input.conversationId,
          route: "chat-analyze-case",
          totalMs: Date.now() - startedAt,
          isDrafting: false,
          hasSources: (result.sources || []).length > 0,
          hasOfficialSources: (result.sources || []).some((s: any) => /(maqam|mjr|official|الجريدة الرسمية|حكم قضائي)/i.test(String(s?.filename || ""))),
          responseChars: (result.response || "").length,
          libraryFilenameCited: lib.libraryFilenameCited,
          libraryNoticeAppended: lib.libraryNoticeAppended,
        }).catch(() => {});

        return { response: result.response, sources: result.sources };
      }),

    analyzeFile: protectedProcedure
      .input(z.object({
        conversationId: z.number(),
        files: z.array(z.object({ fileContent: z.string(), filename: z.string() })),
        userMessage: z.string(),
        reasoningMode: optionalReasoningMode,
      }))
      .mutation(async ({ ctx, input }) => {
        const conversation = await getConversation(input.conversationId, Number(ctx.user.id));
        if (!conversation) throw new Error("المحادثة غير موجودة");

        const { extractTextFromUploadedFile } = await import("./services/fileProcessor");
        const { analyzeFilesWithPreProcessing } = await import("./services/deepseek");

        // استخراج النص من كل ملف
        const extractedTexts = await Promise.all(
          input.files.map(async (file) => {
            try {
              const buffer = Buffer.from(file.fileContent, "base64");
              const text = await extractTextFromUploadedFile(buffer, file.filename);
              return {
                filename: file.filename,
                text: text.trim().length >= 10 ? text : "الملف فارغ أو لا يمكن قراءته",
              };
            } catch (e: any) {
              return { filename: file.filename, text: `فشل القراءة: ${e.message}` };
            }
          })
        );

        // حفظ رسالة المستخدم مع أسماء الملفات
        const filesList = input.files.map(f => f.filename).join("، ");
        await addMessage(
          input.conversationId,
          "user",
          `📎 ${input.files.length} ملف: ${filesList}\n\n${input.userMessage}`
        );

        // تاريخ المحادثة
        const history = await getConversationMessages(input.conversationId);
        const chatHistory = history.slice(-6).map((m: any) => ({
          role: m.role as "user" | "assistant",
          content: m.content as string,
        }));

        // التحليل مع Pre-Processing الكامل
        const startedAt = Date.now();
        const result = await analyzeFilesWithPreProcessing(
          extractedTexts,
          input.userMessage,
          chatHistory,
          { reasoningMode: input.reasoningMode || "standard" }
        );
        const { computeLibraryCitationMetrics } = await import("./services/deepseek");
        const lib = computeLibraryCitationMetrics(result.response, result.sources || []);
        await addChatMetric({
          conversationId: input.conversationId,
          route: "file-analysis",
          totalMs: Date.now() - startedAt,
          isDrafting: /(اكتب|صياغة|صيغة|لائحة|مذكرة|طلب|عريضة|نموذج|استئناف|جوابية|مرافعة)/i.test(input.userMessage),
          hasSources: (result.sources || []).length > 0,
          hasOfficialSources: (result.sources || []).some((s: any) => /(maqam|mjr|official|الجريدة الرسمية|حكم قضائي)/i.test(String(s?.filename || ""))),
          readingGateBlocked: Boolean(result.metrics?.readingGateBlocked),
          defenseGateBlocked: Boolean(result.metrics?.defenseGateBlocked),
          readingGateReason: result.metrics?.readingGateReason || "",
          defenseGateReason: result.metrics?.defenseGateReason || "",
          responseChars: (result.response || "").length,
          reviewRounds: result.metrics?.reviewRounds ?? 0,
          rejectionCount: result.metrics?.rejectionCount ?? 0,
          groundingViolations: result.metrics?.groundingViolations ?? 0,
          finalRiskFlags: result.metrics?.finalRiskFlags ?? 0,
          libraryFilenameCited: lib.libraryFilenameCited,
          libraryNoticeAppended: lib.libraryNoticeAppended,
        }).catch(() => {});

        await addMessage(
          input.conversationId,
          "assistant",
          result.response,
          result.sources.map((s: any) => s.filename)
        );

        return { response: result.response, sources: result.sources };
      }),

    draftPetition: protectedProcedure
      .input(z.object({
        conversationId: z.number(),
        type: z.enum(["lawsuit", "response"]),
        plaintiff: z.string(),
        defendant: z.string(),
        subject: z.string(),
        facts: z.string(),
        requests: z.string(),
        reasoningMode: optionalReasoningMode,
      }))
      .mutation(async ({ ctx, input }) => {
        const conversation = await getConversation(input.conversationId, Number(ctx.user.id));
        if (!conversation) throw new Error("المحادثة غير موجودة");

        const petitionType = input.type === "lawsuit" ? "لائحة دعوى" : "لائحة جوابية";
        const prompt = `صياغة ${petitionType}:\nالمدعي: ${input.plaintiff}\nالمدعى عليه: ${input.defendant}\nالموضوع: ${input.subject}\nالوقائع: ${input.facts}\nالطلبات: ${input.requests}`;

        await addMessage(input.conversationId, "user", prompt);
        const startedAt = Date.now();
        const { draftLegalPetition, computeLibraryCitationMetrics } = await import("./services/deepseek");
        const result = await draftLegalPetition(
          {
            type: input.type,
            plaintiff: input.plaintiff,
            defendant: input.defendant,
            subject: input.subject,
            facts: input.facts,
            requests: input.requests,
          },
          { reasoningMode: input.reasoningMode || "standard" },
        );
        const lib = computeLibraryCitationMetrics(result.response, result.sources || []);
        await addMessage(input.conversationId, "assistant", result.response, result.sources.map((s: any) => s.filename));

        await addChatMetric({
          conversationId: input.conversationId,
          route: "chat-draft-petition",
          totalMs: Date.now() - startedAt,
          isDrafting: true,
          hasSources: (result.sources || []).length > 0,
          hasOfficialSources: (result.sources || []).some((s: any) => /(maqam|mjr|official|الجريدة الرسمية|حكم قضائي)/i.test(String(s?.filename || ""))),
          responseChars: (result.response || "").length,
          libraryFilenameCited: lib.libraryFilenameCited,
          libraryNoticeAppended: lib.libraryNoticeAppended,
        }).catch(() => {});

        return { response: result.response, sources: result.sources };
      }),
  }),

  documents: router({
    list: publicProcedure
      .input(z.object({ category: z.enum(["laws", "templates", "rulings", "books"]).optional() }).optional())
      .query(async ({ input }) => getLegalDocuments(input?.category)),

    delete: publicProcedure
      .input(z.object({ id: z.number(), adminKey: z.string() }))
      .mutation(async ({ input }) => {
        if (input.adminKey !== process.env.ADMIN_UPLOAD_KEY) throw new Error("مفتاح الإدارة غير صحيح");
        const doc = await deleteLegalDocument(input.id);
        if (!doc) throw new Error("الملف غير موجود");
        await deleteVectorsByFilename(doc.filename as string);
        return { success: true };
      }),
  }),
});

export type AppRouter = typeof appRouter;
