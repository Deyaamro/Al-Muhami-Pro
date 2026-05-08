import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { createHash } from "crypto";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY!;
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

const GEMINI_MAX_BYTES = 15 * 1024 * 1024;
const GEMINI_PAGES_PER_CHUNK = 12;
const GEMINI_OCR_CONCURRENCY = 2;
const GEMINI_OCR_RETRIES = 2;
const GEMINI_OCR_MIN_CHARS_PER_PAGE = 180;
const GEMINI_OCR_MIN_TOTAL_CHARS = 900;
const PAGE_LEVEL_MIN_CHARS = 90;
const PDF_PARSE_TIMEOUT_MS = 25_000;
const DEEP_END_TAIL_FRACTION = 0.05;
const DEEP_END_TAIL_MIN_CHARS = 1200;
const MIN_CHARS_PER_PAGE_HEURISTIC = 320;
const EXTRACTION_CACHE_TTL_MS = 30 * 60 * 1000;
const extractionCache = new Map<string, { text: string; ts: number }>();

function buildExtractionCacheKey(buffer: Buffer, filename: string): string {
  const hash = createHash("sha1").update(buffer).digest("hex");
  return `${filename.toLowerCase()}::${hash}`;
}

function getCachedExtraction(key: string): string | null {
  const hit = extractionCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > EXTRACTION_CACHE_TTL_MS) {
    extractionCache.delete(key);
    return null;
  }
  return hit.text;
}

function setCachedExtraction(key: string, text: string) {
  extractionCache.set(key, { text, ts: Date.now() });
  if (extractionCache.size > 250) {
    const now = Date.now();
    for (const [k, v] of extractionCache.entries()) {
      if (now - v.ts > EXTRACTION_CACHE_TTL_MS) extractionCache.delete(k);
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (t) clearTimeout(t);
  }) as Promise<T>;
}

/**
 * فحص هل النص المستخرج قابل للقراءة (وليس ممسوحاً ضوئياً)
 */
function isReadableText(text: string): boolean {
  if (!text || text.length < 100) return false;
  const arabicChars = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const totalChars = text.replace(/\s/g, "").length;
  if (totalChars === 0) return false;
  const arabicRatio = arabicChars / totalChars;
  return arabicRatio > 0.2 && text.length > 200;
}

/**
 * إضافة علامات أقسام على النص لتسهيل التحليل
 */
function addSectionMarkers(text: string): string {
  return text
    .replace(
      /(لذلك|لهذه الأسباب|فلهذه الأسباب|باسم الشعب العربي الفلسطيني|وعليه|تقرر المحكمة|تقرر|قررت المحكمة|حكمت المحكمة|حكماً\s*وجاهياً|وجاهياً|حضورياً|رد الدعوى|قبول الاستئناف|رد الاستئناف|إلزام|إلزاماً|صدر|وتلي|القرار النهائي|منطوق الحكم|تأسيساً على ما تقدم)/gi,
      "\n===منطوق الحكم===\n$1"
    )
    .replace(/(لائحة الدعوى|تقدم المدعي بلائحة دعوى)/gi,
      "\n===لائحة الدعوى===\n$1")
    .replace(/(اللائحة الجوابية|تقدم المدعى عليه بلائحة جوابية)/gi,
      "\n===اللائحة الجوابية===\n$1")
    .replace(/(بتدقيق المحكمة|المحكمة وبعد التدقيق|ترى المحكمة|تجد المحكمة)/gi,
      "\n===تسبيب المحكمة===\n$1");
}

type DeepEndSignals = {
  isLikelyTrueEof: boolean;
  hasTerminusPattern: boolean;
  tailLength: number;
  tailSample: string;
};

function extractTrueEofTail(text: string, fraction: number = DEEP_END_TAIL_FRACTION): string {
  const normalized = (text || "").trim();
  if (!normalized) return "";
  const tailLen = Math.max(DEEP_END_TAIL_MIN_CHARS, Math.floor(normalized.length * fraction));
  return normalized.slice(-tailLen);
}

function detectLegalTerminusSignals(tail: string): DeepEndSignals {
  const t = (tail || "").trim();
  if (!t) {
    return { isLikelyTrueEof: false, hasTerminusPattern: false, tailLength: 0, tailSample: "" };
  }

  // General legal ending patterns (not only verdict keywords).
  const endDatePattern = /(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})|(\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})/;
  const signaturePattern = /(القاضي|الكاتب|أمين السر|المحامي|التوقيع|رئيس الهيئة|عضو الهيئة|ختم)/i;
  const proceduralEndingPattern = /(صدر|تلي|أفهم|قرر|تبلغ|تدقيقا|وجاهياً|حضورياً|غيابياً|قابل للطعن|قابل للاستئناف)/i;
  const finalAmountPattern = /(\d[\d,\.]*)\s*(شيكل|دينار|دولار|₪|\$|JD)/i;

  const hasTerminusPattern =
    endDatePattern.test(t) ||
    signaturePattern.test(t) ||
    proceduralEndingPattern.test(t) ||
    finalAmountPattern.test(t);

  return {
    isLikelyTrueEof: true,
    hasTerminusPattern,
    tailLength: t.length,
    tailSample: t.slice(-600),
  };
}

function buildDeepEndEnvelope(rawText: string): string {
  const tail = extractTrueEofTail(rawText);
  const signals = detectLegalTerminusSignals(tail);
  const markerState = signals.hasTerminusPattern ? "FOUND" : "NOT_FOUND";
  return [
    rawText,
    "",
    "===DEEP_END_EOF_CHECK===",
    `tail_length=${signals.tailLength}`,
    `tail_is_true_eof=${signals.isLikelyTrueEof ? "yes" : "no"}`,
    `terminus_patterns=${markerState}`,
    "tail_excerpt_start",
    signals.tailSample,
    "tail_excerpt_end",
  ].join("\n");
}

/**
 * تقسيم PDF إلى أجزاء حسب الصفحات (كل جزء PDF صالح) مع احترام حجم الـ API
 */
async function splitPdfBufferIntoPageChunks(buffer: Buffer, pagesPerChunk: number = GEMINI_PAGES_PER_CHUNK): Promise<Buffer[]> {
  try {
    const { PDFDocument } = await import("pdf-lib");
    const src = await PDFDocument.load(buffer, { ignoreEncryption: true });
    const pageCount = src.getPageCount();
    if (pageCount === 0) return [buffer];

    const chunks: Buffer[] = [];
    let start = 0;

    while (start < pageCount) {
      let end = Math.min(start + Math.max(1, pagesPerChunk), pageCount);
      while (end > start) {
        const newPdf = await PDFDocument.create();
        const indices = Array.from({ length: end - start }, (_, i) => start + i);
        const copied = await newPdf.copyPages(src, indices);
        copied.forEach(p => newPdf.addPage(p));
        const chunkBuf = Buffer.from(await newPdf.save());
        if (chunkBuf.length <= GEMINI_MAX_BYTES || end - start <= 1) {
          chunks.push(chunkBuf);
          start = end;
          break;
        }
        end -= 1;
      }
      if (end <= start) break;
    }

    return chunks.length ? chunks : [buffer];
  } catch (e: any) {
    console.warn(`[Gemini] pdf-lib page split failed (${e?.message}), using whole buffer`);
    return [buffer];
  }
}

async function geminiOcrSingle(
  buffer: Buffer,
  filename: string,
  opts?: { pageHint?: string }
): Promise<string> {
  const instruction = `أنت خبير في قراءة الوثائق القانونية الفلسطينية. استخرج كل النص من هذا الملف بدقة تامة.

تعليمات مهمة:
- لا تلخص ولا تعيد الصياغة ولا تحذف أي سطر حتى لو بدا مكرراً أو غير مهم.
- أعد النص كما هو من أعلى الصفحة الأولى حتى نهاية آخر صفحة بنفس الترتيب.
- إذا ظهرت جداول أو أعمدة فأعدها كسطور نصية محافظة على الأرقام والعملات حرفياً.
- ركّز جداً على الصفحات الأخيرة لأن منطوق الحكم غالباً يوجد هناك.
- ابحث في كل الصفحات عن: "لذلك" أو "وعليه" أو "تقرر المحكمة" — هذا منطوق الحكم، ضع قبله: ===منطوق الحكم===
- ابحث عن لائحة الدعوى وضع قبلها: ===لائحة الدعوى===
- ابحث عن اللائحة الجوابية وضع قبلها: ===اللائحة الجوابية===
- ابحث عن شهادات الشهود وضع قبل كل شهادة: ===شهادة الشاهد===
- ابحث عن تسبيب المحكمة وضع قبله: ===تسبيب المحكمة===
- استخرج كل النص بالترتيب بدون حذف أي شيء
- احتفظ بكل الأرقام والتواريخ والأسماء والمبالغ حرفياً
${opts?.pageHint ? `\n- ملاحظة مهمة لهذه الصفحة: ${opts.pageHint}` : ""}`;

  for (let attempt = 1; attempt <= GEMINI_OCR_RETRIES; attempt++) {
    try {
      const response = await fetch(`${GEMINI_URL}?key=${GEMINI_API_KEY}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: instruction }, { inline_data: { mime_type: "application/pdf", data: buffer.toString("base64") } }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 8192 }
        }),
      });
      if (!response.ok) throw new Error(`Gemini error: ${response.status}`);
      const data = await response.json() as any;
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      console.log(`[Gemini] OCR done (${filename}): ${text.length} chars`);
      return text;
    } catch (e: any) {
      if (attempt >= GEMINI_OCR_RETRIES) throw e;
      console.warn(`[Gemini] OCR retry ${attempt}/${GEMINI_OCR_RETRIES} for ${filename}: ${e?.message || e}`);
      await new Promise(resolve => setTimeout(resolve, 800 * attempt));
    }
  }
  return "";
}

function isWeakPageText(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return true;
  if (t.length < PAGE_LEVEL_MIN_CHARS) return true;
  const arabicChars = (t.match(/[\u0600-\u06FF]/g) || []).length;
  const latinOrDigits = (t.match(/[A-Za-z0-9]/g) || []).length;
  const total = t.replace(/\s/g, "").length;
  if (!total) return true;
  const arabicRatio = arabicChars / total;
  // OCR page is considered weak if mostly noise and missing both Arabic and numeric context.
  return arabicRatio < 0.08 && latinOrDigits < 8;
}

function looksLikeReliableOcrText(text: string, expectedPages?: number): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  const minCharsByPages = expectedPages && expectedPages > 1
    ? expectedPages * GEMINI_OCR_MIN_CHARS_PER_PAGE
    : GEMINI_OCR_MIN_TOTAL_CHARS;
  if (t.length < Math.max(GEMINI_OCR_MIN_TOTAL_CHARS, minCharsByPages)) return false;
  const arabicChars = (t.match(/[\u0600-\u06FF]/g) || []).length;
  const totalChars = t.replace(/\s/g, "").length;
  if (!totalChars) return false;
  return arabicChars / totalChars > 0.18;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, limit) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) break;
      out[i] = await task(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * قراءة الملف الممسوح ضوئياً بـ Gemini — التقسيم حسب صفحات PDF وليس منتصف الـ buffer
 */
async function extractWithGemini(
  buffer: Buffer,
  filename: string,
  expectedPages?: number,
): Promise<string> {
  console.log(`[Gemini] OCR extraction for scanned file: ${filename}`);

  let parts: Buffer[];
  if (buffer.length <= GEMINI_MAX_BYTES && (!expectedPages || expectedPages <= GEMINI_PAGES_PER_CHUNK)) {
    parts = [buffer];
  } else {
    parts = await splitPdfBufferIntoPageChunks(buffer);
  }

  const texts = await mapWithConcurrency(parts, GEMINI_OCR_CONCURRENCY, async (chunk, i) => {
    if (chunk.length > GEMINI_MAX_BYTES) {
      const finer = await splitPdfBufferIntoPageChunks(chunk);
      const sameAsInput = finer.length === 1 && finer[0].length === chunk.length;
      const allFit = finer.length > 0 && finer.every(b => b.length <= GEMINI_MAX_BYTES);
      if (!allFit || sameAsInput) {
        console.warn("[Gemini] Last-resort binary split (PDF may be invalid per part)");
        const mid = Math.floor(chunk.length / 2);
        const [a, b] = await Promise.all([
          extractWithGemini(chunk.slice(0, mid), `${filename}_bin1`),
          extractWithGemini(chunk.slice(mid), `${filename}_bin2`),
        ]);
        return [a, b].filter(Boolean).join("\n\n═══ متابعة الملف ═══\n\n");
      }
      const sub = await mapWithConcurrency(finer, GEMINI_OCR_CONCURRENCY, async (subChunk, j) => {
        return geminiOcrSingle(subChunk, `${filename}_ص${i + 1}_${j + 1}`);
      });
      return sub.filter(Boolean).join("\n\n═══ متابعة الملف ═══\n\n");
    }
    const baseName = parts.length > 1 ? `${filename}_ص${i + 1}` : filename;
    let pageText = await geminiOcrSingle(chunk, baseName);
    if (parts.length > 1 && isWeakPageText(pageText)) {
      // Retry weak pages with explicit per-page instruction before accepting low-quality OCR.
      pageText = await geminiOcrSingle(
        chunk,
        `${baseName}_retry`,
        { pageHint: "هذه صفحة منفصلة من حكم قضائي. اقرأ السطور كاملة خاصة الأرقام والعملات." },
      );
    }
    return pageText;
  });

  let mergedText = texts.filter(t => t && t.trim()).join("\n\n═══ متابعة الملف ═══\n\n");
  if (looksLikeReliableOcrText(mergedText, expectedPages)) return mergedText;

  // Reliability fallback: force smaller page chunks and lower concurrency to reduce truncation.
  console.warn(`[Gemini] OCR output looks weak for ${filename}, retrying with strict page chunking...`);
  const strictChunks = await splitPdfBufferIntoPageChunks(buffer, 2);
  const strictTexts = await mapWithConcurrency(strictChunks, 1, async (chunk, i) =>
    geminiOcrSingle(chunk, `${filename}_strict_${i + 1}`),
  );
  const strictMerged = strictTexts.filter(t => t && t.trim()).join("\n\n═══ متابعة الملف ═══\n\n");
  if (looksLikeReliableOcrText(strictMerged, expectedPages)) return strictMerged;

  // Last fallback: return the better of both by length.
  mergedText = strictMerged.length > mergedText.length ? strictMerged : mergedText;
  return mergedText;
}

/**
 * استخراج النص من PDF
 * الاستراتيجية: pdf-parse أولاً (كل الصفحات كاملة) → Gemini للممسوح ضوئياً فقط
 */
export async function extractTextFromPDF(buffer: Buffer, filename: string = "file.pdf"): Promise<string> {
  console.log(`[FileProcessor] 📄 ${filename} (${(buffer.length / 1024).toFixed(0)} KB)`);
  const cacheKey = buildExtractionCacheKey(buffer, filename);
  const cached = getCachedExtraction(cacheKey);
  if (cached) {
    console.log(`[FileProcessor] ♻️ Using cached extraction for ${filename}`);
    return cached;
  }

  let parsedPages: number | undefined;
  try {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await withTimeout(parser.getText(), PDF_PARSE_TIMEOUT_MS, "pdf-parse getText()");
      const text = result.text?.trim() || "";
      const numpages = result.total;
      parsedPages = typeof numpages === "number" ? numpages : undefined;
      const hasLikelyPageCoverage = numpages <= 1 || text.length >= numpages * MIN_CHARS_PER_PAGE_HEURISTIC;

      if (isReadableText(text) && hasLikelyPageCoverage) {
        console.log(`[FileProcessor] ✅ pdf-parse: ${text.length} chars, ${numpages} pages`);
        const finalText = buildDeepEndEnvelope(addSectionMarkers(text));
        setCachedExtraction(cacheKey, finalText);
        return finalText;
      }

      if (!hasLikelyPageCoverage) {
        console.log(`[FileProcessor] pdf-parse text seems incomplete vs page count (${text.length} chars / ${numpages} pages) — falling back to Gemini OCR`);
      } else {
        console.log(`[FileProcessor] pdf-parse got ${text.length} chars but unreadable — file is likely scanned`);
      }
    } finally {
      await parser.destroy();
    }
  } catch (e: any) {
    console.log(`[FileProcessor] pdf-parse failed: ${e.message}`);
  }

  if (!GEMINI_API_KEY) {
    throw new Error("الملف ممسوح ضوئياً ولا يمكن قراءته. تأكد من إعداد GEMINI_API_KEY.");
  }

  const text = await extractWithGemini(buffer, filename, parsedPages);
  if (!text || text.length < 100) {
    throw new Error("فشل استخراج النص من الملف. تأكد أن الملف غير تالف.");
  }
  const finalText = buildDeepEndEnvelope(addSectionMarkers(text));
  setCachedExtraction(cacheKey, finalText);
  return finalText;
}

export async function extractTextFromWord(buffer: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer });
  console.log(`[FileProcessor] ✅ Word: ${result.value.length} chars`);
  return result.value;
}

export async function extractTextFromUploadedFile(buffer: Buffer, filename: string): Promise<string> {
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "pdf") return extractTextFromPDF(buffer, filename);
  if (ext === "docx" || ext === "doc") return extractTextFromWord(buffer);
  throw new Error(`نوع الملف غير مدعوم: ${ext}. الملفات المدعومة: PDF, Word`);
}
