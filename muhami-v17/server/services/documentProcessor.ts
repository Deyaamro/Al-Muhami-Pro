import { DocumentCategory, DocumentMetadata, generateEmbeddings, upsertVectors, NAMESPACE_GLOBAL_LAWS } from "./pinecone";
import { nanoid } from "nanoid";
import { extractTextFromUploadedFile } from "./fileProcessor";

/**
 * Legal document chunk with context preservation
 */
interface LegalChunk {
  text: string;
  articleNumber?: string;
  sectionTitle?: string;
  chunkIndex: number;
}

/**
 * Structural chunking for legal documents
 * Preserves article numbers, section titles, and legal context
 */
export function structuralChunkLegalText(
  text: string,
  maxChunkSize: number = 1500
): LegalChunk[] {
  const chunks: LegalChunk[] = [];
  const OVERLAP_SIZE = 200; // overlap between chunks for context continuity
  
  const articlePattern = /(?:مادة|المادة)\s*[(\[]?\s*(\d+)\s*[)\]]?/i;
  const sectionPattern = /(?:الفصل|الباب|القسم)\s+(?:الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)[:\s]*(.*?)(?=\n|$)/i;
  
  let currentArticle: string | undefined;
  let currentSection: string | undefined;
  let currentText = "";
  let lastChunkText = ""; // for overlap
  
  const lines = text.split("\n");
  console.log(`[Chunker] Processing ${lines.length} lines of text`);
  
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    
    const sectionMatch = trimmedLine.match(sectionPattern);
    if (sectionMatch) currentSection = trimmedLine;
    
    const articleMatch = trimmedLine.match(articlePattern);
    if (articleMatch) {
      if (currentText.length > 100) {
        chunks.push({
          text: currentText.trim(),
          articleNumber: currentArticle,
          sectionTitle: currentSection,
          chunkIndex: chunks.length,
        });
        // Keep last OVERLAP_SIZE chars for context continuity
        lastChunkText = currentText.slice(-OVERLAP_SIZE);
        currentText = lastChunkText + "\n";
      }
      currentArticle = articleMatch[1];
    }
    
    currentText += trimmedLine + "\n";
    
    if (currentText.length >= maxChunkSize) {
      chunks.push({
        text: currentText.trim(),
        articleNumber: currentArticle,
        sectionTitle: currentSection,
        chunkIndex: chunks.length,
      });
      lastChunkText = currentText.slice(-OVERLAP_SIZE);
      currentText = lastChunkText + "\n";
    }
  }
  
  if (currentText.trim().length > 50) {
    chunks.push({
      text: currentText.trim(),
      articleNumber: currentArticle,
      sectionTitle: currentSection,
      chunkIndex: chunks.length,
    });
  }
  
  if (chunks.length < 3 && text.length > 5000) {
    console.log(`[Chunker] Structural chunking produced only ${chunks.length} chunks, falling back`);
    return simpleChunk(text, maxChunkSize);
  }
  
  console.log(`[Chunker] Created ${chunks.length} structural chunks`);
  return chunks;
}

/**
 * Simple chunking fallback for non-structured documents
 * Better handling for books and large documents
 */
function simpleChunk(text: string, maxChunkSize: number): LegalChunk[] {
  const chunks: LegalChunk[] = [];
  
  // Split by paragraphs first (double newlines or single newlines with some content)
  const paragraphs = text.split(/\n\s*\n|\n(?=[^\n]{100,})/);
  let currentChunk = "";
  
  for (const paragraph of paragraphs) {
    const trimmedPara = paragraph.trim();
    if (!trimmedPara) continue;
    
    // If adding this paragraph would exceed max size
    if ((currentChunk + "\n\n" + trimmedPara).length > maxChunkSize && currentChunk.length > 0) {
      chunks.push({
        text: currentChunk.trim(),
        chunkIndex: chunks.length,
      });
      currentChunk = trimmedPara;
    } else {
      currentChunk += (currentChunk ? "\n\n" : "") + trimmedPara;
    }
    
    // If current chunk is already at max, push it
    if (currentChunk.length >= maxChunkSize) {
      chunks.push({
        text: currentChunk.trim(),
        chunkIndex: chunks.length,
      });
      currentChunk = "";
    }
  }
  
  // Add remaining text
  if (currentChunk.trim().length > 50) {
    chunks.push({
      text: currentChunk.trim(),
      chunkIndex: chunks.length,
    });
  }
  
  // If still very few chunks, do character-based splitting
  if (chunks.length < 3 && text.length > 5000) {
    console.log(`[Chunker] Paragraph chunking produced only ${chunks.length} chunks, using character-based splitting`);
    return characterBasedChunk(text, maxChunkSize);
  }
  
  console.log(`[Chunker] Simple chunking created ${chunks.length} chunks`);
  return chunks;
}

/**
 * Character-based chunking as last resort
 * Ensures large documents are properly split
 */
function characterBasedChunk(text: string, maxChunkSize: number): LegalChunk[] {
  const chunks: LegalChunk[] = [];
  let start = 0;
  
  while (start < text.length) {
    let end = start + maxChunkSize;
    
    // Try to find a good break point (sentence end, paragraph)
    if (end < text.length) {
      // Look for sentence endings within the last 200 characters
      const searchStart = Math.max(start, end - 200);
      const searchText = text.substring(searchStart, end);
      
      // Find last sentence ending
      const sentenceEndings = ['. ', '؟ ', '! ', '.\n', '؟\n', '!\n', '\n\n'];
      let bestBreak = -1;
      
      for (const ending of sentenceEndings) {
        const idx = searchText.lastIndexOf(ending);
        if (idx > bestBreak) {
          bestBreak = idx;
        }
      }
      
      if (bestBreak > 0) {
        end = searchStart + bestBreak + 2; // Include the ending punctuation
      }
    }
    
    const chunkText = text.substring(start, end).trim();
    if (chunkText.length > 50) {
      chunks.push({
        text: chunkText,
        chunkIndex: chunks.length,
      });
    }
    
    start = end;
  }
  
  console.log(`[Chunker] Character-based chunking created ${chunks.length} chunks`);
  return chunks;
}

/**
 * Anonymize a legal template by replacing personal data with placeholders
 * Uses Gemini API for better Arabic text understanding
 */
async function anonymizeTemplate(text: string): Promise<string> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    console.warn("[Anonymize] GEMINI_API_KEY not set, skipping anonymization");
    return text;
  }

  const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

  try {
    const prompt = `أنت مساعد متخصص في تنظيف النماذج القانونية الفلسطينية. مهمتك تنظيف النموذج القانوني التالي من كل البيانات الشخصية مع الحفاظ على الهيكل والأسلوب القانوني كاملاً.

قواعد التنظيف الإلزامية:
1. استبدل أسماء الأشخاص الحقيقية (المدعي والمدعى عليه والشهود والمحامين) بـ [اسم المدعي] أو [اسم المدعى عليه] أو [اسم الشاهد] أو [اسم المحامي] حسب دورهم
2. استبدل أرقام الهويات بـ [رقم الهوية]
3. استبدل أرقام القضايا والملفات بـ [رقم القضية]
4. استبدل التواريخ المحددة بـ [التاريخ]
5. استبدل أرقام الهواتف بـ [رقم الهاتف]
6. استبدل العناوين الشخصية التفصيلية بـ [العنوان]
7. استبدل المبالغ المالية المحددة بـ [المبلغ] شيكل/دينار
8. احتفظ بكل الهيكل القانوني والصياغة والأسلوب والمواد القانونية كما هي تماماً
9. لا تغير أي كلمة قانونية أو عنوان أو هيكل
10. أعد النص المنظّف فقط بدون أي تعليق أو شرح إضافي

النموذج القانوني للتنظيف:

${text.substring(0, 8000)}`;

    const response = await fetch(`${GEMINI_URL}?key=${geminiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 6000 }
      })
    });

    if (!response.ok) {
      console.error("[Anonymize] Gemini API error:", await response.text());
      return text;
    }

    const data = await response.json() as any;
    const cleaned = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    
    if (cleaned && cleaned.length > 100) {
      console.log(`[Anonymize] ✅ Template anonymized successfully: ${cleaned.length} chars`);
      return cleaned;
    }
    return text;
  } catch (err) {
    console.error("[Anonymize] Error:", err);
    return text;
  }
}

/**
 * استخراج بيانات قرار النقض من النص
 * يعمل مع القرارات النصية والممسوحة ضوئياً
 */
function extractRulingMetadata(text: string, filename: string): {
  rulingNumber?: string;
  rulingYear?: string;
  rulingType?: string;
  subject?: string;
  legalPrinciple?: string;
  verdict?: string;
  articles?: string;
} {
  // استخراج رقم القرار
  const numberMatch = text.match(/(?:رقم|رقـم|رقـــم)\s*[:\-]?\s*(\d{4}\/\d+|\d+\/\d{4}|\d+)/i);
  const rulingNumber = numberMatch ? numberMatch[1] : undefined;

  // استخراج السنة
  const yearMatch = text.match(/(?:لسنة|سنة)\s*(\d{4})/i) || text.match(/(\d{4})\/\d+/);
  const rulingYear = yearMatch ? yearMatch[1] : undefined;

  // نوع القرار
  const isLabor = /(عمالي|عمل|أجر|راتب|فصل|عامل|صاحب عمل)/i.test(text);
  const isCivil = /(مدني|حقوق|ديون|عقد|إيجار|ملكية)/i.test(text);
  const isCriminal = /(جزائي|جنائي|جريمة|عقوبة)/i.test(text);
  const rulingType = isLabor ? "عمالي" : isCivil ? "مدني" : isCriminal ? "جزائي" : "مدني";

  // استخراج المواد القانونية المذكورة
  const articlesMatches = text.match(/(?:مادة|المادة)\s*\(?(\d+)\)?/gi);
  const articles = articlesMatches ? articlesMatches.slice(0, 5).join(", ") : undefined;

  // استخراج المنطوق
  const verdictMatch = text.match(/(?:لـذلك|لذلك|منطوق|تقرر)[:\s]+([^.]{20,200})/i);
  const verdict = verdictMatch ? verdictMatch[1].trim() : undefined;

  // استخراج المبدأ القانوني من نص القرار
  const principlePatterns = [
    /(?:قررت المحكمة|وقد أكدت|يستفاد من|المبدأ القانوني)[:\s]+([^.]{30,300})/i,
    /(?:وحيث|لما كان|إذ إن|حيث إن)[:\s]+([^.]{50,300}\. )/i,
  ];
  let legalPrinciple: string | undefined;
  for (const pattern of principlePatterns) {
    const match = text.match(pattern);
    if (match) {
      legalPrinciple = match[1].trim();
      break;
    }
  }

  return { rulingNumber, rulingYear, rulingType, articles, verdict, legalPrinciple };
}

/**
 * تقطيع قرار النقض بهيكل منظم
 * كل chunk يحمل سياق القرار الكامل لتسهيل البحث والاسترجاع
 */
function chunkRulingDocument(text: string, filename: string): LegalChunk[] {
  const meta = extractRulingMetadata(text, filename);
  
  // بناء رأسية موحدة لكل chunk تحمل هوية القرار
  const rulingHeader = [
    meta.rulingNumber ? `رقم القرار: ${meta.rulingNumber}` : "",
    meta.rulingYear ? `السنة: ${meta.rulingYear}` : "",
    meta.rulingType ? `النوع: نقض ${meta.rulingType}` : "",
    meta.articles ? `المواد: ${meta.articles}` : "",
    meta.legalPrinciple ? `المبدأ القانوني: ${meta.legalPrinciple}` : "",
    meta.verdict ? `المنطوق: ${meta.verdict}` : "",
  ].filter(Boolean).join("\n");

  // تقطيع النص بحجم مناسب مع الحفاظ على السياق
  const MAX_CHUNK = 1200;
  const paragraphs = text.split(/\n\s*\n/).filter(p => p.trim().length > 30);
  const chunks: LegalChunk[] = [];
  let currentText = "";

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if ((currentText + "\n\n" + trimmed).length > MAX_CHUNK && currentText.length > 0) {
      // كل chunk يبدأ بالرأسية لضمان السياق
      chunks.push({
        text: `${rulingHeader}\n\n---\n\n${currentText.trim()}`,
        chunkIndex: chunks.length,
        sectionTitle: meta.rulingType,
        articleNumber: meta.rulingNumber,
      });
      currentText = trimmed;
    } else {
      currentText += (currentText ? "\n\n" : "") + trimmed;
    }
  }

  // الـ chunk الأخير
  if (currentText.trim().length > 50) {
    chunks.push({
      text: `${rulingHeader}\n\n---\n\n${currentText.trim()}`,
      chunkIndex: chunks.length,
      sectionTitle: meta.rulingType,
      articleNumber: meta.rulingNumber,
    });
  }

  // إذا كان القرار قصيراً جداً — chunk واحد فقط
  if (chunks.length === 0) {
    chunks.push({
      text: `${rulingHeader}\n\n---\n\n${text.trim()}`,
      chunkIndex: 0,
      sectionTitle: meta.rulingType,
      articleNumber: meta.rulingNumber,
    });
  }

  console.log(`[Ruling Chunker] Created ${chunks.length} structured chunks for ruling: ${filename}`);
  return chunks;
}

/**
 * استخلاص المبدأ القانوني من قرار النقض عند الرفع
 * يُخزَّن في namespace منفصل "legal-principles"
 */
async function extractAndStorePrinciple(
  text: string,
  filename: string,
  meta: ReturnType<typeof extractRulingMetadata>
): Promise<void> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return;

  const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

  try {
    const prompt = `أنت متخصص في استخلاص المبادئ القانونية من قرارات محكمة النقض والأحكام القضائية النهائية الفلسطينية.

اقرأ قرار النقض التالي واستخرج منه:
1. المبدأ القانوني الرئيسي بصياغة واضحة ومحددة (جملة أو جملتان كحد أقصى)
2. نوع القضية (عمالي/مدني/جزائي/تجاري/عائلي)
3. المواد القانونية التي استند إليها القرار
4. رقم القرار وسنته إذا وُجدا في النص
5. موضوع المبدأ القانوني (مثل: بطلان المخالصة، الفصل التعسفي، تقادم الحقوق العمالية، عبء الإثبات، وزن البينة)
6. المنطوق النهائي المختصر من خاتمة الحكم (الصفحة الأخيرة منطقياً)
7. الأرقام النهائية المذكورة في الخاتمة (مبالغ/تعويضات) إن وجدت

قرار النقض:
${text.substring(0, 6000)}

أجب بـ JSON فقط:
{
  "principle": "المبدأ القانوني المستخلص بصياغة واضحة",
  "caseType": "نوع القضية",
  "articles": "المواد القانونية المذكورة",
  "subject": "موضوع المبدأ القانوني",
  "legalTerms": "مصطلحات قضائية/نقضية مميزة مفصولة بـ ||",
  "finalVerdict": "المنطوق النهائي المختصر",
  "finalAmounts": "الأرقام الختامية إن وجدت",
  "rulingNumber": "رقم القرار",
  "rulingYear": "سنة القرار"
}`;

    const response = await fetch(`${GEMINI_URL}?key=${geminiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1000 }
      })
    });

    if (!response.ok) return;
    const data = await response.json() as any;
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;

    const parsed = JSON.parse(jsonMatch[0]);
    if (!parsed.principle || parsed.principle.length < 20) return;

    // بناء نص المبدأ للـ embedding
    const principleText = `المبدأ: ${parsed.principle} | الموضوع: ${parsed.subject} | المصطلحات: ${parsed.legalTerms} | النوع: ${parsed.caseType} | المواد: ${parsed.articles} | المنطوق: ${parsed.finalVerdict} | الأرقام النهائية: ${parsed.finalAmounts} | القرار: ${parsed.rulingNumber}/${parsed.rulingYear}`;

    const { generateEmbeddings, upsertVectors, NAMESPACE_PRINCIPLES } = await import("./pinecone");
    const embeddings = await generateEmbeddings([principleText]);
    const { nanoid } = await import("nanoid");

    await upsertVectors([{
      id: `principle_${nanoid(8)}`,
      values: embeddings[0],
      metadata: {
        principle: parsed.principle,
        caseType: parsed.caseType || meta.rulingType || "",
        articles: parsed.articles || meta.articles || "",
        subject: parsed.subject || "",
        legalTerms: parsed.legalTerms || "",
        finalVerdict: parsed.finalVerdict || meta.verdict || "",
        finalAmounts: parsed.finalAmounts || "",
        rulingNumber: parsed.rulingNumber || meta.rulingNumber || "",
        rulingYear: parsed.rulingYear || meta.rulingYear || "",
        filename,
        text: principleText,
        category: "principle",
        sourceType: "uploaded-ruling",
      } as any,
    }], NAMESPACE_PRINCIPLES);

    console.log(`[Principles] ✅ Stored principle for: ${filename}`);
  } catch (err) {
    console.error("[Principles] Error extracting principle:", err);
  }
}

/**
 * استخلاص الأسلوب والهيكل من النموذج عند الرفع
 * يُخزَّن في namespace منفصل "legal-styles"
 */
async function extractAndStoreStyle(text: string, filename: string): Promise<void> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return;

  const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

  try {
    const prompt = `أنت متخصص في تحليل أسلوب الكتابة القانونية الفلسطينية.

اقرأ النموذج القانوني التالي واستخرج منه:
1. نوع الوثيقة (استئناف/لائحة دعوى/جوابية/مرافعة/عقد/طلب/إنذار/وكالة...)
2. جملة الافتتاح الأولى بالنص الحرفي
3. جملة الختام بالنص الحرفي
4. الهيكل العام (العناوين الرئيسية بالترتيب)
5. أبرز 5 عبارات قانونية مميزة مستخدمة في النموذج

النموذج القانوني:
${text.substring(0, 6000)}

أجب بـ JSON فقط:
{
  "docType": "نوع الوثيقة",
  "openingStyle": "جملة الافتتاح الحرفية",
  "closingStyle": "جملة الختام الحرفية",
  "structure": "الهيكل: العنوان1 | العنوان2 | العنوان3 ...",
  "keyPhrases": "عبارة1 || عبارة2 || عبارة3 || عبارة4 || عبارة5"
}`;

    const response = await fetch(`${GEMINI_URL}?key=${geminiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1000 }
      })
    });

    if (!response.ok) return;
    const data = await response.json() as any;
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;

    const parsed = JSON.parse(jsonMatch[0]);
    if (!parsed.docType) return;

    const styleText = `نوع: ${parsed.docType} | افتتاح: ${parsed.openingStyle} | هيكل: ${parsed.structure} | عبارات: ${parsed.keyPhrases}`;

    const { generateEmbeddings, upsertVectors, NAMESPACE_STYLES } = await import("./pinecone");
    const embeddings = await generateEmbeddings([styleText]);
    const { nanoid } = await import("nanoid");

    await upsertVectors([{
      id: `style_${nanoid(8)}`,
      values: embeddings[0],
      metadata: {
        docType: parsed.docType,
        openingStyle: parsed.openingStyle || "",
        closingStyle: parsed.closingStyle || "",
        structure: parsed.structure || "",
        keyPhrases: parsed.keyPhrases || "",
        filename,
        text: styleText,
        category: "style",
      } as any,
    }], NAMESPACE_STYLES);

    console.log(`[Styles] ✅ Stored style for: ${filename} (${parsed.docType})`);
  } catch (err) {
    console.error("[Styles] Error extracting style:", err);
  }
}


export async function processAndUploadDocument(
  buffer: Buffer,
  filename: string,
  category: DocumentCategory,
  caseType?: "criminal" | "civil" | "administrative"
): Promise<{ chunksCount: number; pineconeIds: string[] }> {
  console.log(`[Document Processor] Starting processing for: ${filename}`);
  const ENABLE_BACKGROUND_ENRICHMENT = process.env.ENABLE_BACKGROUND_ENRICHMENT === "true";
  
  // Use unified extraction engine from fileProcessor to avoid drift between analysis and indexing paths.
  let text = await extractTextFromUploadedFile(buffer, filename);
  
  console.log(`[Document Processor] Extracted text length: ${text.length} characters`);
  
  if (!text || text.trim().length < 50) {
    throw new Error("Could not extract meaningful text from document");
  }

  // ===== TEMPLATE ANONYMIZATION =====
  if (ENABLE_BACKGROUND_ENRICHMENT && category === "templates") {
    console.log(`[Document Processor] Anonymizing template: ${filename}`);
    text = await anonymizeTemplate(text);
    console.log(`[Document Processor] Template anonymized successfully`);
  }

  // ===== STYLE EXTRACTION (للنماذج) =====
  // يعمل بالتوازي مع التخزين الرئيسي — لا يبطئ العملية
  if (category === "templates") {
    extractAndStoreStyle(text, filename).catch(err =>
      console.error("[Styles] Background extraction failed:", err)
    );
  }

  // ===== PRINCIPLE EXTRACTION (لقرارات النقض) =====
  // يعمل بالتوازي مع التخزين الرئيسي — لا يبطئ العملية
  if (ENABLE_BACKGROUND_ENRICHMENT && category === "rulings") {
    const meta = extractRulingMetadata(text, filename);
    extractAndStorePrinciple(text, filename, meta).catch(err =>
      console.error("[Principles] Background extraction failed:", err)
    );
  }
  
  // Chunk the document with structural awareness
  // قرارات النقض تحصل على معالجة خاصة تحافظ على هوية القرار في كل chunk
  const chunks = category === "rulings"
    ? chunkRulingDocument(text, filename)
    : structuralChunkLegalText(text);
  
  console.log(`[Document Processor] Total chunks created: ${chunks.length}`);
  
  if (chunks.length === 0) {
    throw new Error("No chunks could be created from document");
  }
  
  // Generate embeddings for all chunks
  const chunkTexts = chunks.map(c => c.text);
  console.log(`[Document Processor] Generating embeddings for ${chunkTexts.length} chunks...`);
  const embeddings = await generateEmbeddings(chunkTexts);
  
  // Prepare vectors for Pinecone
  const documentId = nanoid(10);
  const pineconeIds: string[] = [];
  
  const vectors = chunks.map((chunk, index) => {
    const id = `${documentId}_${index}`;
    pineconeIds.push(id);
    
    const metadata: DocumentMetadata = {
      filename,
      category,
      chunkIndex: chunk.chunkIndex,
      totalChunks: chunks.length,
      text: chunk.text.substring(0, 1000), // Limit metadata text size
      articleNumber: chunk.articleNumber,
      sectionTitle: chunk.sectionTitle,
      ...(caseType && { caseType }),
    };
    
    return {
      id,
      values: embeddings[index],
      metadata: metadata as unknown as Record<string, string | number | boolean | string[]>,
    };
  });
  
  // Upload to Pinecone (Store A: Global Knowledge Base)
  console.log(`[Document Processor] Uploading ${vectors.length} vectors to Pinecone (namespace: ${NAMESPACE_GLOBAL_LAWS})...`);
  await upsertVectors(vectors, NAMESPACE_GLOBAL_LAWS);
  
  console.log(`[Document Processor] Successfully processed ${filename}: ${chunks.length} chunks uploaded to global namespace`);
  
  return {
    chunksCount: chunks.length,
    pineconeIds,
  };
}
