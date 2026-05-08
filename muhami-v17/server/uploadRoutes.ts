import { Router } from "express";
import multer from "multer";
import { processAndUploadDocument } from "./services/documentProcessor";
import { ingestOfficialSourcesToPinecone } from "./services/officialIngestion";
import { learnFromReferencePair } from "./services/analysisTrainer";
import { compareAnalyses } from "./services/analysisComparator";
import { addLegalDocument, getLegalDocuments, deleteLegalDocument, getLegalDocumentByFilename, getAdminStats, getChatMetricsSummary, addOfficialSyncRun, getOfficialSyncSummary } from "./db";
import { deleteVectorsByFilename, NAMESPACE_GLOBAL_LAWS } from "./services/pinecone";

const router = Router();

// Configure multer for file uploads with proper Arabic filename handling
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 200 * 1024 * 1024, // 200MB limit for large legal books
  },
  fileFilter: (_req, file, cb) => {
    // Decode filename from latin1 to utf8 for Arabic support
    file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    
    const allowedTypes = [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/msword",
    ];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("نوع الملف غير مدعوم. يرجى رفع ملفات PDF أو Word فقط."));
    }
  },
});

// Verify admin key middleware
function verifyAdminKey(req: any, res: any, next: any) {
  // Get admin key from headers (case-insensitive)
  const adminKey = req.headers["x-admin-key"] || 
                   req.headers["X-Admin-Key"] || 
                   req.get("x-admin-key") ||
                   req.body?.adminKey;
  
  const expectedKey = process.env.ADMIN_UPLOAD_KEY || "diaa_lawyer_2024";
  
  console.log("[Admin Auth] Received key:", adminKey ? "***" : "none");
  console.log("[Admin Auth] Expected key:", expectedKey ? "***" : "none");
  
  if (!adminKey || adminKey !== expectedKey) {
    console.log("[Admin Auth] Key mismatch!");
    return res.status(401).json({ error: "مفتاح الإدارة غير صحيح" });
  }
  
  console.log("[Admin Auth] Key verified successfully");
  next();
}

/**
 * Upload a legal document
 * POST /api/upload
 */
router.post("/upload", verifyAdminKey, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "لم يتم رفع أي ملف" });
    }

    const category = req.body.category as "laws" | "templates" | "rulings" | "books";
    if (!["laws", "templates", "rulings", "books"].includes(category)) {
      return res.status(400).json({ error: "تصنيف الملف غير صحيح" });
    }
    
    // Get caseType for rulings
    const caseType = category === "rulings" ? req.body.caseType as "criminal" | "civil" | "administrative" | undefined : undefined;
    if (category === "rulings" && caseType && !["criminal", "civil", "administrative"].includes(caseType)) {
      return res.status(400).json({ error: "نوع القضية غير صحيح" });
    }

    // Check if file already exists
    const existingDoc = await getLegalDocumentByFilename(req.file.originalname);
    if (existingDoc) {
      return res.status(400).json({ error: "هذا الملف موجود بالفعل في المكتبة" });
    }

    // Process and upload to Pinecone
    const { chunksCount, pineconeIds } = await processAndUploadDocument(
      req.file.buffer,
      req.file.originalname,
      category,
      caseType
    );

    // Save to database
    await addLegalDocument({
      filename: req.file.originalname,
      originalName: req.file.originalname,
      category,
      caseType: caseType || null,
      chunksCount,
      pineconeIds,
      uploadedBy: "admin",
    });

    res.json({
      success: true,
      message: `تمت أرشفة ${chunksCount} جزء من ملف [${req.file.originalname}] بنجاح`,
      chunksCount,
    });
  } catch (error: any) {
    console.error("Upload error:", error);
    res.status(500).json({ error: error.message || "حدث خطأ أثناء رفع الملف" });
  }
});

/**
 * Get all legal documents
 * GET /api/documents
 */
router.get("/documents", async (req, res) => {
  try {
    const category = req.query.category as "laws" | "templates" | "rulings" | "books" | undefined;
    const caseType = req.query.caseType as "criminal" | "civil" | "administrative" | undefined;
    const documents = await getLegalDocuments(category, caseType);
    res.json(documents);
  } catch (error: any) {
    console.error("Get documents error:", error);
    res.status(500).json({ error: error.message || "حدث خطأ أثناء جلب الملفات" });
  }
});

/**
 * Delete a legal document
 * DELETE /api/documents/:id
 */
router.delete("/documents/:id", verifyAdminKey, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
      return res.status(400).json({ error: "معرف الملف غير صحيح" });
    }

    // Get and delete document
    const doc = await deleteLegalDocument(id);
    if (!doc) {
      return res.status(404).json({ error: "الملف غير موجود" });
    }

    // Delete from Pinecone (Store A: Global Knowledge Base)
    await deleteVectorsByFilename(String(doc.filename), NAMESPACE_GLOBAL_LAWS);

    res.json({
      success: true,
      message: `تم حذف ملف [${doc.originalName}] بنجاح`,
    });
  } catch (error: any) {
    console.error("Delete document error:", error);
    res.status(500).json({ error: error.message || "حدث خطأ أثناء حذف الملف" });
  }
});

// Stats endpoint (admin only)
router.get("/admin/stats", async (req, res) => {
  try {
    const adminKey = req.headers["x-admin-key"] as string;
    if (!adminKey || adminKey !== process.env.ADMIN_UPLOAD_KEY) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const stats = await getAdminStats();
    res.json(stats);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get("/admin/chat-metrics", async (req, res) => {
  try {
    const adminKey = req.headers["x-admin-key"] as string;
    if (!adminKey || adminKey !== process.env.ADMIN_UPLOAD_KEY) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const summary = await getChatMetricsSummary(400);
    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/admin/sync-official-sources", verifyAdminKey, async (req, res) => {
  try {
    const maxItems = Number(req.body?.maxItems || req.query?.maxItems || 120);
    const result = await ingestOfficialSourcesToPinecone({ maxItems });
    await addOfficialSyncRun({ ...result, success: true }).catch(() => {});
    res.json({
      success: true,
      message: `تمت مزامنة المصادر الرسمية بنجاح. عدد العناصر المفهرسة: ${result.indexed}`,
      ...result,
    });
  } catch (error: any) {
    console.error("[OfficialSync] error:", error);
    await addOfficialSyncRun({
      indexed: 0,
      considered: 0,
      maqamCount: 0,
      mjrCount: 0,
      success: false,
      error: error?.message || String(error),
    }).catch(() => {});
    res.status(500).json({ error: error.message || "فشل مزامنة المصادر الرسمية" });
  }
});

router.get("/admin/official-sources-summary", async (req, res) => {
  try {
    const adminKey = req.headers["x-admin-key"] as string;
    if (!adminKey || adminKey !== process.env.ADMIN_UPLOAD_KEY) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const summary = await getOfficialSyncSummary(80);
    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

const compareUpload = upload.fields([
  { name: "caseFile", maxCount: 1 },
  { name: "referenceFile", maxCount: 1 },
  { name: "ourFile", maxCount: 1 },
]);

router.post("/admin/compare-analyses", verifyAdminKey, compareUpload, async (req, res) => {
  try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const casePart = files?.caseFile?.[0];
    const referencePart = files?.referenceFile?.[0];
    const ourPart = files?.ourFile?.[0];

    let ourAnalysis = String(req.body?.ourAnalysis || "");
    let referenceAnalysis = String(req.body?.referenceAnalysis || "");
    const blueprintMode = String(req.body?.blueprintMode || "") === "1" || String(req.body?.blueprintMode || "").toLowerCase() === "true";

    const { extractTextFromUploadedFile } = await import("./services/fileProcessor");

    if (ourPart?.buffer && ourPart.originalname) {
      try {
        ourAnalysis = await extractTextFromUploadedFile(ourPart.buffer, ourPart.originalname);
      } catch (e: any) {
        return res.status(400).json({ error: `تعذر قراءة ملف مخرجات الموقع: ${e?.message || "خطأ غير معروف"}` });
      }
    }
    if (referencePart?.buffer && referencePart.originalname) {
      try {
        referenceAnalysis = await extractTextFromUploadedFile(referencePart.buffer, referencePart.originalname);
      } catch (e: any) {
        return res.status(400).json({ error: `تعذر قراءة الملف المرجعي (نموذجك): ${e?.message || "خطأ غير معروف"}` });
      }
    }

    if (!ourAnalysis.trim()) {
      return res.status(400).json({ error: "يرجى لصق مخرجات الموقع أو رفعها كملف (PDF/Word)" });
    }
    if (!referenceAnalysis.trim()) {
      return res.status(400).json({ error: "يرجى لصق نموذجك المرجعي أو رفعه كملف (PDF/Word)" });
    }

    let caseDocumentText = "";
    if (casePart?.buffer && casePart.originalname) {
      try {
        caseDocumentText = await extractTextFromUploadedFile(casePart.buffer, casePart.originalname);
      } catch (e: any) {
        return res.status(400).json({ error: `تعذر قراءة ملف الحكم المرفوع: ${e?.message || "خطأ غير معروف"}` });
      }
    }

    const result = compareAnalyses(ourAnalysis, referenceAnalysis, caseDocumentText, {
      blueprintMode,
    });
    res.json({
      success: true,
      caseContextUsed: Boolean(caseDocumentText),
      caseFileName: casePart?.originalname || null,
      referenceFileName: referencePart?.originalname || null,
      ourFileName: ourPart?.originalname || null,
      ...result,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || "فشل تنفيذ المقارنة" });
  }
});

const trainUpload = upload.fields([
  { name: "referenceFile", maxCount: 1 },
  { name: "generatedFile", maxCount: 1 },
]);

router.post("/admin/train-from-reference", verifyAdminKey, trainUpload, async (req, res) => {
  try {
    const taskType = String(req.body?.taskType || "general");
    let generatedText = String(req.body?.generatedText || "");
    let referenceText = String(req.body?.referenceText || "");
    const notes = String(req.body?.notes || "");

    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const refF = files?.referenceFile?.[0];
    const genF = files?.generatedFile?.[0];
    const { extractTextFromUploadedFile } = await import("./services/fileProcessor");

    if (genF?.buffer && genF.originalname) {
      try {
        generatedText = await extractTextFromUploadedFile(genF.buffer, genF.originalname);
      } catch (e: any) {
        return res.status(400).json({ error: `تعذر قراءة ملف المخرجات للتدريب: ${e?.message || "خطأ غير معروف"}` });
      }
    }
    if (refF?.buffer && refF.originalname) {
      try {
        referenceText = await extractTextFromUploadedFile(refF.buffer, refF.originalname);
      } catch (e: any) {
        return res.status(400).json({ error: `تعذر قراءة الملف المرجعي للتدريب: ${e?.message || "خطأ غير معروف"}` });
      }
    }

    if (!generatedText.trim() || !referenceText.trim()) {
      return res.status(400).json({ error: "يرجى إدخال النص المولد والنص المرجعي، أو رفع أحدهما/كليهما كملف" });
    }
    const result = await learnFromReferencePair({
      taskType,
      generatedText,
      referenceText,
      notes,
    });
    res.json({
      success: true,
      message: "تم تدريب النظام من المثال المرجعي بنجاح",
      result,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || "فشل التدريب من المثال المرجعي" });
  }
});

export default router;
