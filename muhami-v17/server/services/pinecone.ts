import { Pinecone, RecordMetadata } from "@pinecone-database/pinecone";

// Initialize Pinecone client
let pineconeClient: Pinecone | null = null;

export function getPineconeClient(): Pinecone {
  if (!pineconeClient) {
    const apiKey = process.env.PINECONE_API_KEY;
    if (!apiKey) {
      throw new Error("PINECONE_API_KEY is not configured");
    }
    pineconeClient = new Pinecone({ apiKey });
  }
  return pineconeClient;
}

export function getPineconeIndex(namespace?: string) {
  const indexName = process.env.PINECONE_INDEX_NAME;
  if (!indexName) {
    throw new Error("PINECONE_INDEX_NAME is not configured");
  }
  const index = getPineconeClient().index(indexName);
  return namespace ? index.namespace(namespace) : index;
}

// Namespace constants for Dual-RAG Architecture
export const NAMESPACE_GLOBAL_LAWS = "global-laws"; // Store A: Global Knowledge Base (read-only)
export const NAMESPACE_PRINCIPLES = "legal-principles"; // مبادئ قرارات النقض المستخلصة
export const NAMESPACE_STYLES = "legal-styles"; // أسلوب النماذج المستخلص
export function getSessionNamespace(userId: string, sessionId: string) {
  return `session-${userId}-${sessionId}`; // Store B: Session Scope (auto-wipe)
}

// Document categories for metadata
export type DocumentCategory = "laws" | "templates" | "rulings" | "books";

export interface DocumentMetadata {
  filename: string;
  category: DocumentCategory;
  chunkIndex: number;
  totalChunks: number;
  text: string;
  articleNumber?: string;
  sectionTitle?: string;
  caseType?: "criminal" | "civil" | "administrative"; // For rulings: criminal (جزاء), civil (حقوق), or administrative (إداري)
  [key: string]: unknown;
}

/**
 * Generate embeddings using Pinecone's inference API
 * Uses multilingual-e5-large model for Arabic support (1024 dimensions)
 * Batches requests to stay within the 96 inputs limit
 */
export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  const client = getPineconeClient();
  const BATCH_SIZE = 90; // Stay under the 96 limit with some margin
  const allEmbeddings: number[][] = [];
  
  // Process in batches
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    console.log(`[Pinecone] Processing embedding batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(texts.length / BATCH_SIZE)} (${batch.length} texts)`);
    
    // Retry logic for network errors
    let retries = 3;
    let success = false;
    
    while (retries > 0 && !success) {
      try {
        const response = await client.inference.embed(
          "multilingual-e5-large",
          batch,
          { inputType: "passage" }
        );
        
        const embeddings = response.data || response;
        const batchEmbeddings = (embeddings as Array<{ values: number[] }>).map(e => e.values);
        allEmbeddings.push(...batchEmbeddings);
        success = true;
      } catch (error: any) {
        retries--;
        if (retries > 0) {
          console.log(`[Pinecone] Retrying batch ${Math.floor(i / BATCH_SIZE) + 1}... (${retries} retries left)`);
          await new Promise(resolve => setTimeout(resolve, 1000));
        } else {
          throw new Error(`Failed to process batch after 3 retries: ${error.message}`);
        }
      }
    }
  }
  
  return allEmbeddings;
}

/**
 * Generate query embedding for search
 */
export async function generateQueryEmbedding(query: string): Promise<number[]> {
  const client = getPineconeClient();
  
  // Retry logic for network errors
  let retries = 3;
  let lastError: Error | null = null;
  
  while (retries > 0) {
    try {
      const response = await client.inference.embed(
        "multilingual-e5-large",
        [query],
        { inputType: "query" }
      );
      
      const embeddings = response.data || response;
      return ((embeddings as Array<{ values: number[] }>)[0]).values;
    } catch (error: any) {
      lastError = error;
      retries--;
      if (retries > 0) {
        console.log(`[Pinecone] Retrying generateQueryEmbedding... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1s before retry
      }
    }
  }
  
  throw new Error(`Failed to generate query embedding after 3 retries: ${lastError?.message}`);
}

/**
 * Upsert vectors to Pinecone
 */
export async function upsertVectors(
  vectors: { id: string; values: number[]; metadata: RecordMetadata }[],
  namespace?: string
) {
  const index = getPineconeIndex(namespace);
  
  // Batch upsert in chunks of 100 (Pinecone limit)
  const batchSize = 100;
  for (let i = 0; i < vectors.length; i += batchSize) {
    const batch = vectors.slice(i, i + batchSize);
    await index.upsert(batch);
  }
}

/**
 * Delete vectors by IDs
 */
export async function deleteVectors(ids: string[], namespace?: string) {
  const index = getPineconeIndex(namespace);
  await index.deleteMany(ids);
}

/**
 * Delete vectors by filename filter
 */
export async function deleteVectorsByFilename(filename: string, namespace?: string) {
  const index = getPineconeIndex(namespace);
  await index.deleteMany({
    filter: { filename: { $eq: filename } }
  });
}

/**
 * Delete entire namespace (for session cleanup)
 */
export async function deleteNamespace(namespace: string) {
  const index = getPineconeIndex(namespace);
  await index.deleteAll();
}

/**
 * Query similar vectors
 */
export async function querySimilarVectors(
  queryVector: number[],
  topK: number = 5,
  filter?: Record<string, unknown>,
  namespace?: string
) {
  const index = getPineconeIndex(namespace);
  
  const results = await index.query({
    vector: queryVector,
    topK,
    includeMetadata: true,
    filter,
  });
  
  return results.matches || [];
}

// Simple cache for embeddings to speed up repeated queries
const embeddingCache = new Map<string, { vector: number[]; timestamp: number }>();
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes for better performance

/** Very long queries can break or slow embedding APIs; clip for the vector only. */
const MAX_QUERY_EMBED_CHARS = 12_000;

function clipQueryForEmbedding(query: string): string {
  const t = query.trim();
  if (t.length <= MAX_QUERY_EMBED_CHARS) return t;
  return t.slice(0, MAX_QUERY_EMBED_CHARS);
}

/**
 * Search for relevant legal documents - optimized for speed
 * Now includes multi-category search for better coverage
 */
export async function searchLegalDocuments(
  query: string,
  options: {
    topK?: number;
    category?: DocumentCategory;
    caseType?: "criminal" | "civil" | "administrative";
    minScore?: number;
    includeRulings?: boolean;
    namespace?: string;
    includeSessionFiles?: boolean;
    userId?: string;
    sessionId?: string;
  } = {}
) {
  const { topK = 5, category, caseType, minScore = 0.25, includeRulings = true, namespace, includeSessionFiles = false, userId, sessionId } = options;

  const trimmed = (query ?? "").trim();
  if (!trimmed) {
    console.warn("[Pinecone] searchLegalDocuments: empty query, returning no results");
    return [];
  }

  const embedText = clipQueryForEmbedding(trimmed);

  try {
  // Check cache first (key = clipped embed text so huge queries share stable cache prefix)
  const cacheKey = embedText.toLowerCase();
  const cached = embeddingCache.get(cacheKey);
  let queryVector: number[];
  
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    queryVector = cached.vector;
  } else {
    queryVector = await generateQueryEmbedding(embedText);
    embeddingCache.set(cacheKey, { vector: queryVector, timestamp: Date.now() });
    
    // Clean old cache entries
    if (embeddingCache.size > 100) {
      const now = Date.now();
      const keysToDelete: string[] = [];
      embeddingCache.forEach((value, key) => {
        if (now - value.timestamp > CACHE_TTL) {
          keysToDelete.push(key);
        }
      });
      keysToDelete.forEach(key => embeddingCache.delete(key));
    }
  }
  
  // Dual-RAG: Search both Store A (global laws) and Store B (session files) if requested
  let allResults: any[] = [];
  
  // STORE A: Global Knowledge Base
  const globalNamespace = namespace !== undefined ? namespace : '';
  
  // Check if query is about rulings - expanded detection
  const isRulingsQuery = /(قرار نقض|حكم نقض|اجتهاد|قرار محكمة النقض|نقض مدني|نقض جزائي|محكمة النقض|قرارات النقض|أحكام النقض)/i.test(trimmed);

  // Detect labor/employment queries to include civil category
  const isLaborQuery = /(عمل|عمالي|عامل|أجر|راتب|فصل تعسفي|مكافأة نهاية|إشعار|ساعات إضافية|عقد عمل|صاحب العمل)/i.test(trimmed);

  // Build filter - more permissive to find all relevant documents
  let filter: Record<string, unknown> | undefined;
  if (category && caseType) {
    filter = { category: { $eq: category }, caseType: { $eq: caseType } };
  } else if (category) {
    filter = { category: { $eq: category } };
  } else if (caseType && !isRulingsQuery && !isLaborQuery) {
    filter = { caseType: { $eq: caseType } };
  }
  // For rulings and labor queries: no filter → search everything

  if (isRulingsQuery || isLaborQuery) {
    // BROAD SEARCH: search without any category filter to find all relevant documents
    // This solves the problem where rulings uploaded as "rulings" category 
    // but also finds any document with matching content
    const [civilResults, allCategoryResults] = await Promise.all([
      querySimilarVectors(queryVector, topK, { caseType: { $eq: "civil" } }, globalNamespace),
      querySimilarVectors(queryVector, topK, undefined, globalNamespace),
    ]);
    // Merge: prioritize civil results, fill from all
    const seen = new Set<string>();
    allResults = [];
    for (const r of [...civilResults, ...allCategoryResults]) {
      if (!seen.has(r.id)) { seen.add(r.id); allResults.push(r); }
    }
    allResults = allResults.slice(0, topK + 3);
  } else {
    allResults = await querySimilarVectors(queryVector, topK + 3, filter, globalNamespace);
    allResults = allResults.slice(0, topK);
  }
  
  // STORE B: Session Scope (user uploaded files)
  if (includeSessionFiles && userId && sessionId) {
    const sessionNamespace = getSessionNamespace(userId, sessionId);
    const sessionResults = await querySimilarVectors(queryVector, Math.ceil(topK / 2), undefined, sessionNamespace);
    allResults.push(...sessionResults);
    
    // Re-sort after adding session files
    allResults.sort((a, b) => (b.score || 0) - (a.score || 0));
    allResults = allResults.slice(0, topK);
  }
  
  // Extract article numbers from query (e.g., "المادة 333" or "مادة 340")
  const articleNumberMatch = trimmed.match(/(?:مادة|المادة)\s*[([]?\s*(\d+)\s*[)]]?/i);
  const requestedArticle = articleNumberMatch ? articleNumberMatch[1] : null;
  
  // Check if user is asking about court rulings/judgments
  const isAskingAboutRulings = /(أحكام|قرارات|نقض|قضائية|محكمة)/i.test(trimmed);
  
  // Check if user is asking about templates/forms
  const isAskingAboutTemplates = /(نموذج|نماذج|صيغة|صياغة|لائحة|طلب|طلبات)/i.test(trimmed);
  
  // Boost results that contain query keywords (for better Arabic legal text matching)
  const queryKeywords = embedText.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  
  const boostedResults = allResults.map(match => {
    const metadata = match.metadata as unknown as DocumentMetadata;
    const text = metadata?.text?.toLowerCase() || '';
    
    let boost = 0;
    
    // Strong boost if article number matches exactly (0.3 boost)
    if (requestedArticle && metadata?.articleNumber === requestedArticle) {
      boost += 0.3;
    }
    
    // Boost court rulings when user asks about them (0.2 boost)
    if (isAskingAboutRulings && metadata?.category === 'rulings') {
      boost += 0.2;
    }
    
    // Boost templates when user asks about them (0.3 boost - higher priority)
    if (isAskingAboutTemplates && metadata?.category === 'templates') {
      boost += 0.3;
    }
    
    // Count keyword matches
    let keywordMatches = 0;
    for (const keyword of queryKeywords) {
      if (text.includes(keyword)) {
        keywordMatches++;
      }
    }
    
    // Boost score if keywords found (up to 0.15 boost)
    boost += Math.min(keywordMatches * 0.05, 0.15);
    const boostedScore = (match.score || 0) + boost;
    
    return {
      ...match,
      score: boostedScore,
      originalScore: match.score,
    };
  });
  
  // Re-sort by boosted score
  boostedResults.sort((a, b) => (b.score || 0) - (a.score || 0));
  
  // Filter by minimum score and return with metadata
  return boostedResults
    .filter(match => (match.score || 0) >= minScore)
    .map(match => ({
      id: match.id,
      score: match.score,
      metadata: match.metadata as unknown as DocumentMetadata,
    }));
  } catch (err: any) {
    console.error("[Pinecone] searchLegalDocuments failed (continuing without RAG matches):", err?.message || err);
    return [];
  }
}

/**
 * البحث في مبادئ قرارات النقض المستخلصة
 */
export async function searchPrinciples(query: string, topK: number = 5): Promise<Array<{
  principle: string;
  rulingNumber: string;
  rulingYear: string;
  caseType: string;
  articles: string;
  subject: string;
  legalTerms: string;
  sourceType: string;
  score: number;
}>> {
  try {
    const q = clipQueryForEmbedding(query || "");
    if (!q.trim()) return [];
    const embeddings = await generateEmbeddings([q]);
    const index = getPineconeIndex(NAMESPACE_PRINCIPLES);
    const results = await index.query({
      vector: embeddings[0],
      topK,
      includeMetadata: true,
    });
    return (results.matches || [])
      .filter(m => (m.score || 0) >= 0.25)
      .map(m => ({
        principle: (m.metadata?.principle as string) || "",
        rulingNumber: (m.metadata?.rulingNumber as string) || "",
        rulingYear: (m.metadata?.rulingYear as string) || "",
        caseType: (m.metadata?.caseType as string) || "",
        articles: (m.metadata?.articles as string) || "",
        subject: (m.metadata?.subject as string) || "",
        legalTerms: (m.metadata?.legalTerms as string) || "",
        sourceType: (m.metadata?.sourceType as string) || "",
        score: m.score || 0,
      }));
  } catch (err) {
    console.error("[Principles Search] Error:", err);
    return [];
  }
}

/**
 * البحث في أساليب النماذج المستخلصة
 */
export async function searchStyles(query: string, topK: number = 3): Promise<Array<{
  docType: string;
  openingStyle: string;
  closingStyle: string;
  structure: string;
  keyPhrases: string;
  score: number;
}>> {
  try {
    const q = clipQueryForEmbedding(query || "");
    if (!q.trim()) return [];
    const embeddings = await generateEmbeddings([q]);
    const index = getPineconeIndex(NAMESPACE_STYLES);
    const results = await index.query({
      vector: embeddings[0],
      topK,
      includeMetadata: true,
    });
    return (results.matches || [])
      .filter(m => (m.score || 0) >= 0.2)
      .map(m => ({
        docType: (m.metadata?.docType as string) || "",
        openingStyle: (m.metadata?.openingStyle as string) || "",
        closingStyle: (m.metadata?.closingStyle as string) || "",
        structure: (m.metadata?.structure as string) || "",
        keyPhrases: (m.metadata?.keyPhrases as string) || "",
        score: m.score || 0,
      }));
  } catch (err) {
    console.error("[Styles Search] Error:", err);
    return [];
  }
}
