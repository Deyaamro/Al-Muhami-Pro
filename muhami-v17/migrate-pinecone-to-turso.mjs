import "dotenv/config";
import { createClient } from "@libsql/client";
import { Pinecone } from "@pinecone-database/pinecone";

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

const pinecone = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });

async function migrate() {
  console.log("🔄 جاري استرجاع الملفات من Pinecone...");
  
  const index = pinecone.index(process.env.PINECONE_INDEX_NAME);
  
  const results = await index.query({
    vector: new Array(1024).fill(0),
    topK: 10000,
    includeMetadata: true,
  });
  
  const files = new Map();
  
  for (const match of results.matches) {
    const meta = match.metadata;
    if (!meta?.filename) continue;
    
    const filename = String(meta.filename);
    if (!files.has(filename)) {
      files.set(filename, {
        filename,
        originalName: filename,
        category: String(meta.category || "laws"),
        caseType: meta.caseType ? String(meta.caseType) : null,
        chunksCount: 0,
        pineconeIds: [],
      });
    }
    files.get(filename).chunksCount++;
    files.get(filename).pineconeIds.push(match.id);
  }
  
  console.log(`📁 وجدت ${files.size} ملف في Pinecone`);
  
  let saved = 0;
  let skipped = 0;
  
  for (const [filename, file] of files) {
    try {
      const existing = await db.execute({
        sql: "SELECT id FROM legal_documents WHERE filename = ? LIMIT 1",
        args: [filename],
      });
      
      if (existing.rows.length > 0) {
        console.log(`⏭️  موجود: ${filename}`);
        skipped++;
        continue;
      }
      
      await db.execute({
        sql: "INSERT INTO legal_documents (filename, originalName, category, caseType, chunksCount, pineconeIds, uploadedBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: [
          file.filename,
          file.originalName,
          file.category,
          file.caseType,
          file.chunksCount,
          JSON.stringify(file.pineconeIds),
          "migration",
        ],
      });
      console.log(`✅ تم: ${filename} (${file.chunksCount} مقطع - ${file.category})`);
      saved++;
    } catch (e) {
      console.error(`❌ فشل: ${filename} -`, e.message);
    }
  }
  
  console.log(`\n✅ انتهى! محفوظ: ${saved} | موجود مسبقاً: ${skipped}`);
}

migrate().catch(e => {
  console.error("خطأ:", e.message);
  process.exit(1);
});
