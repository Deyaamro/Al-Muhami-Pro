import { createClient } from "@libsql/client";
import { createHash } from "crypto";

const client = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});

export async function initDb() {
  await client.batch([
    {
      sql: `CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        password TEXT NOT NULL,
        name TEXT,
        role TEXT NOT NULL DEFAULT 'user',
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId INTEGER NOT NULL,
        title TEXT DEFAULT 'محادثة جديدة',
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversationId INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        sources TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS legal_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        originalName TEXT NOT NULL,
        category TEXT NOT NULL,
        caseType TEXT,
        chunksCount INTEGER DEFAULT 0,
        pineconeIds TEXT,
        uploadedBy TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS chat_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversationId INTEGER,
        route TEXT NOT NULL,
        ttftMs INTEGER,
        totalMs INTEGER,
        hadFallback INTEGER NOT NULL DEFAULT 0,
        isDrafting INTEGER NOT NULL DEFAULT 0,
        hasSources INTEGER NOT NULL DEFAULT 0,
        hasOfficialSources INTEGER NOT NULL DEFAULT 0,
        readingGateBlocked INTEGER NOT NULL DEFAULT 0,
        defenseGateBlocked INTEGER NOT NULL DEFAULT 0,
        readingGateReason TEXT,
        defenseGateReason TEXT,
        responseChars INTEGER NOT NULL DEFAULT 0,
        reviewRounds INTEGER NOT NULL DEFAULT 0,
        rejectionCount INTEGER NOT NULL DEFAULT 0,
        groundingViolations INTEGER NOT NULL DEFAULT 0,
        finalRiskFlags INTEGER NOT NULL DEFAULT 0,
        libraryFilenameCited INTEGER,
        libraryNoticeAppended INTEGER,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS official_sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        indexed INTEGER NOT NULL DEFAULT 0,
        considered INTEGER NOT NULL DEFAULT 0,
        maqamCount INTEGER NOT NULL DEFAULT 0,
        mjrCount INTEGER NOT NULL DEFAULT 0,
        success INTEGER NOT NULL DEFAULT 1,
        error TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`, args: []
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS official_sync_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        maqamJudgmentCursor INTEGER,
        maqamLegislationCursor INTEGER,
        lastSyncAt TEXT
      )`, args: []
    },
  ], "write");
  await ensureChatMetricsColumns();
  console.log("✅ قاعدة البيانات جاهزة");
}

async function ensureChatMetricsColumns() {
  const alters = [
    "ALTER TABLE chat_metrics ADD COLUMN reviewRounds INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN rejectionCount INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN groundingViolations INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN finalRiskFlags INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN hasOfficialSources INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN readingGateBlocked INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN defenseGateBlocked INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chat_metrics ADD COLUMN readingGateReason TEXT",
    "ALTER TABLE chat_metrics ADD COLUMN defenseGateReason TEXT",
    "ALTER TABLE chat_metrics ADD COLUMN libraryFilenameCited INTEGER",
    "ALTER TABLE chat_metrics ADD COLUMN libraryNoticeAppended INTEGER",
  ];
  for (const sql of alters) {
    try {
      await client.execute({ sql, args: [] });
    } catch (err: any) {
      const msg = String(err?.message || "").toLowerCase();
      if (!msg.includes("duplicate column name")) {
        console.warn("[DB] chat_metrics alter skipped:", err?.message || err);
      }
    }
  }
}

export function hashPassword(password: string): string {
  return createHash("sha256").update(password + (process.env.JWT_SECRET || "salt")).digest("hex");
}

// Users
export async function getUserByEmail(email: string) {
  const r = await client.execute({ sql: "SELECT * FROM users WHERE email = ? LIMIT 1", args: [email] });
  return r.rows[0] || null;
}
export async function getUserById(id: number) {
  const r = await client.execute({ sql: "SELECT * FROM users WHERE id = ? LIMIT 1", args: [id] });
  return r.rows[0] || null;
}
export async function createUser(email: string, password: string, name: string) {
  await client.execute({ sql: "INSERT INTO users (email, password, name) VALUES (?, ?, ?)", args: [email, password, name] });
  const r = await client.execute({ sql: "SELECT id FROM users WHERE email = ?", args: [email] });
  return Number(r.rows[0].id);
}

// Conversations
export async function createConversation(userId: number, title?: string) {
  await client.execute({ sql: "INSERT INTO conversations (userId, title) VALUES (?, ?)", args: [userId, title || "محادثة جديدة"] });
  const r = await client.execute({ sql: "SELECT id FROM conversations WHERE userId = ? ORDER BY id DESC LIMIT 1", args: [userId] });
  return Number(r.rows[0].id);
}
export async function getUserConversations(userId: number) {
  const r = await client.execute({ sql: "SELECT * FROM conversations WHERE userId = ? ORDER BY updatedAt DESC", args: [userId] });
  return r.rows;
}
export async function getConversation(id: number, userId: number) {
  const r = await client.execute({ sql: "SELECT * FROM conversations WHERE id = ? LIMIT 1", args: [id] });
  if (!r.rows[0] || Number(r.rows[0].userId) !== userId) return null;
  return r.rows[0];
}
export async function updateConversationTitle(id: number, title: string) {
  await client.execute({ sql: "UPDATE conversations SET title = ?, updatedAt = datetime('now') WHERE id = ?", args: [title, id] });
}
export async function deleteConversation(id: number, userId: number) {
  const conv = await getConversation(id, userId);
  if (!conv) return false;
  await client.execute({ sql: "DELETE FROM messages WHERE conversationId = ?", args: [id] });
  await client.execute({ sql: "DELETE FROM conversations WHERE id = ?", args: [id] });
  return true;
}

// Messages
export async function addMessage(conversationId: number, role: string, content: string, sources?: string[]) {
  await client.execute({
    sql: "INSERT INTO messages (conversationId, role, content, sources) VALUES (?, ?, ?, ?)",
    args: [conversationId, role, content, sources ? JSON.stringify(sources) : null]
  });
  await client.execute({ sql: "UPDATE conversations SET updatedAt = datetime('now') WHERE id = ?", args: [conversationId] });
}
export async function getConversationMessages(conversationId: number) {
  const r = await client.execute({ sql: "SELECT * FROM messages WHERE conversationId = ? ORDER BY createdAt ASC", args: [conversationId] });
  return r.rows.map((row: any) => ({ ...row, sources: row.sources ? JSON.parse(row.sources) : null }));
}

// Legal Documents
export async function addLegalDocument(data: any) {
  const pineconeIds = data.pineconeIds ? JSON.stringify(data.pineconeIds) : null;
  await client.execute({
    sql: "INSERT INTO legal_documents (filename, originalName, category, caseType, chunksCount, pineconeIds, uploadedBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    args: [data.filename, data.originalName, data.category, data.caseType || null, data.chunksCount || 0, pineconeIds, data.uploadedBy || "admin"]
  });
  const r = await client.execute({ sql: "SELECT id FROM legal_documents WHERE filename = ? ORDER BY id DESC LIMIT 1", args: [data.filename] });
  return { id: Number(r.rows[0].id) };
}
export async function getLegalDocuments(category?: string, caseType?: string) {
  if (category && caseType) {
    const r = await client.execute({ sql: "SELECT * FROM legal_documents WHERE category = ? AND caseType = ? ORDER BY createdAt DESC", args: [category, caseType] });
    return r.rows;
  }
  if (category) {
    const r = await client.execute({ sql: "SELECT * FROM legal_documents WHERE category = ? ORDER BY createdAt DESC", args: [category] });
    return r.rows;
  }
  if (caseType) {
    const r = await client.execute({ sql: "SELECT * FROM legal_documents WHERE caseType = ? ORDER BY createdAt DESC", args: [caseType] });
    return r.rows;
  }
  const r = await client.execute({ sql: "SELECT * FROM legal_documents ORDER BY createdAt DESC", args: [] });
  return r.rows;
}
export async function getLegalDocumentByFilename(filename: string) {
  const r = await client.execute({ sql: "SELECT * FROM legal_documents WHERE filename = ? LIMIT 1", args: [filename] });
  return r.rows[0] || null;
}
export async function deleteLegalDocument(id: number) {
  const r = await client.execute({ sql: "SELECT * FROM legal_documents WHERE id = ? LIMIT 1", args: [id] });
  if (!r.rows[0]) return null;
  await client.execute({ sql: "DELETE FROM legal_documents WHERE id = ?", args: [id] });
  return r.rows[0];
}

// Stats
export async function getAdminStats() {
  const usersR = await client.execute({ sql: "SELECT COUNT(*) as count FROM users", args: [] });
  const convsR = await client.execute({ sql: "SELECT COUNT(*) as count FROM conversations", args: [] });
  const msgsR = await client.execute({ sql: "SELECT COUNT(*) as count FROM messages WHERE role = 'user'", args: [] });
  const docsR = await client.execute({ sql: "SELECT COUNT(*) as count FROM legal_documents", args: [] });
  const todayR = await client.execute({ sql: "SELECT COUNT(*) as count FROM users WHERE createdAt >= date('now')", args: [] });
  const recentConvsR = await client.execute({ sql: "SELECT COUNT(*) as count FROM conversations WHERE createdAt >= date('now', '-7 days')", args: [] });
  return {
    totalUsers: Number(usersR.rows[0].count),
    totalConversations: Number(convsR.rows[0].count),
    totalMessages: Number(msgsR.rows[0].count),
    totalDocuments: Number(docsR.rows[0].count),
    newUsersToday: Number(todayR.rows[0].count),
    conversationsThisWeek: Number(recentConvsR.rows[0].count),
  };
}

export async function addChatMetric(data: {
  conversationId?: number | null;
  route: string;
  ttftMs?: number | null;
  totalMs?: number | null;
  hadFallback?: boolean;
  isDrafting?: boolean;
  hasSources?: boolean;
  hasOfficialSources?: boolean;
  readingGateBlocked?: boolean;
  defenseGateBlocked?: boolean;
  readingGateReason?: string;
  defenseGateReason?: string;
  responseChars?: number;
  reviewRounds?: number;
  rejectionCount?: number;
  groundingViolations?: number;
  finalRiskFlags?: number;
  /** عند وجود مصادر مكتبة: هل ذكر الرد اسم ملفاً منها (قبل تنبيه الإلحاق) */
  libraryFilenameCited?: boolean | null;
  /** هل أُلحق تنبيه عدم ذكر الملف */
  libraryNoticeAppended?: boolean | null;
}) {
  await client.execute({
    sql: `INSERT INTO chat_metrics
      (conversationId, route, ttftMs, totalMs, hadFallback, isDrafting, hasSources, hasOfficialSources, readingGateBlocked, defenseGateBlocked, readingGateReason, defenseGateReason, responseChars, reviewRounds, rejectionCount, groundingViolations, finalRiskFlags, libraryFilenameCited, libraryNoticeAppended)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      data.conversationId ?? null,
      data.route,
      data.ttftMs ?? null,
      data.totalMs ?? null,
      data.hadFallback ? 1 : 0,
      data.isDrafting ? 1 : 0,
      data.hasSources ? 1 : 0,
      data.hasOfficialSources ? 1 : 0,
      data.readingGateBlocked ? 1 : 0,
      data.defenseGateBlocked ? 1 : 0,
      data.readingGateReason || null,
      data.defenseGateReason || null,
      data.responseChars ?? 0,
      data.reviewRounds ?? 0,
      data.rejectionCount ?? 0,
      data.groundingViolations ?? 0,
      data.finalRiskFlags ?? 0,
      data.libraryFilenameCited === undefined || data.libraryFilenameCited === null ? null : data.libraryFilenameCited ? 1 : 0,
      data.libraryNoticeAppended === undefined || data.libraryNoticeAppended === null ? null : data.libraryNoticeAppended ? 1 : 0,
    ],
  });
}

export async function getChatMetricsSummary(limit: number = 300) {
  const safeLimit = Math.max(50, Math.min(1000, limit));
  const rows = await client.execute({
    sql: `SELECT route, ttftMs, totalMs, hadFallback, isDrafting, hasSources, hasOfficialSources, readingGateBlocked, defenseGateBlocked, readingGateReason, defenseGateReason, responseChars, reviewRounds, rejectionCount, groundingViolations, finalRiskFlags, libraryFilenameCited, libraryNoticeAppended
          FROM chat_metrics
          ORDER BY id DESC
          LIMIT ?`,
    args: [safeLimit],
  });
  const arr = rows.rows as any[];
  if (!arr.length) {
    return {
      samples: 0,
      avgTtftMs: 0,
      avgTotalMs: 0,
      fallbackRate: 0,
      sourceRate: 0,
      officialSourceRate: 0,
      readingGateBlockedRate: 0,
      defenseGateBlockedRate: 0,
      draftingRate: 0,
      avgReviewRounds: 0,
      avgRejections: 0,
      avgGroundingViolations: 0,
      riskFlagRate: 0,
      topFailureReasons: [] as Array<{ reason: string; count: number }>,
      libraryFilenameCitationRate: 0,
      libraryNoticeAppendedRate: 0,
      libraryComplianceByRoute: [] as Array<{
        route: string;
        withSources: number;
        libMetricSamples: number;
        noticeMetricSamples: number;
        citationRate: number;
        noticeRate: number;
      }>,
    };
  }
  const avg = (nums: number[]) => nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : 0;
  const ttfts = arr.map(r => Number(r.ttftMs)).filter(n => Number.isFinite(n) && n > 0);
  const totals = arr.map(r => Number(r.totalMs)).filter(n => Number.isFinite(n) && n > 0);
  const fallbackCount = arr.filter(r => Number(r.hadFallback) === 1).length;
  const sourceCount = arr.filter(r => Number(r.hasSources) === 1).length;
  const officialSourceCount = arr.filter(r => Number(r.hasOfficialSources) === 1).length;
  const readingGateBlockedCount = arr.filter(r => Number(r.readingGateBlocked) === 1).length;
  const defenseGateBlockedCount = arr.filter(r => Number(r.defenseGateBlocked) === 1).length;
  const draftingCount = arr.filter(r => Number(r.isDrafting) === 1).length;
  const avgReviewRounds = avg(arr.map(r => Number(r.reviewRounds)).filter(n => Number.isFinite(n)));
  const avgRejections = avg(arr.map(r => Number(r.rejectionCount)).filter(n => Number.isFinite(n)));
  const avgGroundingViolations = avg(arr.map(r => Number(r.groundingViolations)).filter(n => Number.isFinite(n)));
  const riskFlagRate = Math.round((arr.filter(r => Number(r.finalRiskFlags) > 0).length / arr.length) * 100);
  const reasonCount = new Map<string, number>();
  for (const r of arr) {
    const rr = String(r.readingGateReason || "").trim();
    const dr = String(r.defenseGateReason || "").trim();
    if (rr) reasonCount.set(`reading: ${rr}`, (reasonCount.get(`reading: ${rr}`) || 0) + 1);
    if (dr) reasonCount.set(`defense: ${dr}`, (reasonCount.get(`defense: ${dr}`) || 0) + 1);
  }
  const topFailureReasons = Array.from(reasonCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({ reason, count }));
  const withSourcesRows = arr.filter(r => Number(r.hasSources) === 1);
  const withLibMetric = withSourcesRows.filter(r => r.libraryFilenameCited !== null && r.libraryFilenameCited !== undefined);
  const citedCount = withLibMetric.filter(r => Number(r.libraryFilenameCited) === 1).length;
  const noticeMetric = withSourcesRows.filter(r => r.libraryNoticeAppended !== null && r.libraryNoticeAppended !== undefined);
  const noticeCount = noticeMetric.filter(r => Number(r.libraryNoticeAppended) === 1).length;
  const libraryFilenameCitationRate = withLibMetric.length
    ? Math.round((citedCount / withLibMetric.length) * 100)
    : 0;
  const libraryNoticeAppendedRate = noticeMetric.length
    ? Math.round((noticeCount / noticeMetric.length) * 100)
    : 0;

  const routeNames = [...new Set(arr.map((r) => String(r.route || "unknown")))];
  const libraryComplianceByRoute: Array<{
    route: string;
    withSources: number;
    libMetricSamples: number;
    noticeMetricSamples: number;
    citationRate: number;
    noticeRate: number;
  }> = [];
  for (const route of routeNames) {
    const routeRows = arr.filter((r) => String(r.route || "unknown") === route);
    const withSourcesRowsR = routeRows.filter((r) => Number(r.hasSources) === 1);
    const libM = withSourcesRowsR.filter(
      (r) => r.libraryFilenameCited !== null && r.libraryFilenameCited !== undefined,
    );
    const noticeM = withSourcesRowsR.filter(
      (r) => r.libraryNoticeAppended !== null && r.libraryNoticeAppended !== undefined,
    );
    if (libM.length === 0 && noticeM.length === 0) continue;
    const citedR = libM.filter((r) => Number(r.libraryFilenameCited) === 1).length;
    const noticeOnR = noticeM.filter((r) => Number(r.libraryNoticeAppended) === 1).length;
    libraryComplianceByRoute.push({
      route,
      withSources: withSourcesRowsR.length,
      libMetricSamples: libM.length,
      noticeMetricSamples: noticeM.length,
      citationRate: libM.length ? Math.round((citedR / libM.length) * 100) : 0,
      noticeRate: noticeM.length ? Math.round((noticeOnR / noticeM.length) * 100) : 0,
    });
  }
  libraryComplianceByRoute.sort((a, b) => b.libMetricSamples - a.libMetricSamples);

  return {
    samples: arr.length,
    avgTtftMs: avg(ttfts),
    avgTotalMs: avg(totals),
    fallbackRate: Math.round((fallbackCount / arr.length) * 100),
    sourceRate: Math.round((sourceCount / arr.length) * 100),
    officialSourceRate: Math.round((officialSourceCount / arr.length) * 100),
    readingGateBlockedRate: Math.round((readingGateBlockedCount / arr.length) * 100),
    defenseGateBlockedRate: Math.round((defenseGateBlockedCount / arr.length) * 100),
    draftingRate: Math.round((draftingCount / arr.length) * 100),
    avgReviewRounds,
    avgRejections,
    avgGroundingViolations,
    riskFlagRate,
    topFailureReasons,
    libraryFilenameCitationRate,
    libraryNoticeAppendedRate,
    libraryComplianceByRoute,
  };
}

export async function addOfficialSyncRun(data: {
  indexed: number;
  considered: number;
  maqamCount: number;
  mjrCount: number;
  success: boolean;
  error?: string;
}) {
  await client.execute({
    sql: `INSERT INTO official_sync_runs
      (indexed, considered, maqamCount, mjrCount, success, error)
      VALUES (?, ?, ?, ?, ?, ?)`,
    args: [
      data.indexed ?? 0,
      data.considered ?? 0,
      data.maqamCount ?? 0,
      data.mjrCount ?? 0,
      data.success ? 1 : 0,
      data.error || null,
    ],
  });
}

export async function getOfficialSyncSummary(limit: number = 50) {
  const safeLimit = Math.max(10, Math.min(300, limit));
  const rows = await client.execute({
    sql: `SELECT indexed, considered, maqamCount, mjrCount, success, error, createdAt
          FROM official_sync_runs
          ORDER BY id DESC
          LIMIT ?`,
    args: [safeLimit],
  });
  const arr = rows.rows as any[];
  const totalIndexed = arr.reduce((a, r) => a + Number(r.indexed || 0), 0);
  const totalMaqam = arr.reduce((a, r) => a + Number(r.maqamCount || 0), 0);
  const totalMjr = arr.reduce((a, r) => a + Number(r.mjrCount || 0), 0);
  const successCount = arr.filter(r => Number(r.success) === 1).length;
  return {
    runs: arr.length,
    totalIndexed,
    totalMaqam,
    totalMjr,
    successRate: arr.length ? Math.round((successCount / arr.length) * 100) : 0,
    lastRunAt: arr[0]?.createdAt || null,
    lastError: arr.find(r => Number(r.success) !== 1)?.error || null,
  };
}

export async function getOfficialSyncState() {
  const r = await client.execute({
    sql: "SELECT maqamJudgmentCursor, maqamLegislationCursor, lastSyncAt FROM official_sync_state WHERE id = 1",
    args: [],
  });
  const row = r.rows[0] as any;
  if (!row) return { maqamJudgmentCursor: null as number | null, maqamLegislationCursor: null as number | null, lastSyncAt: null as string | null };
  return {
    maqamJudgmentCursor: row.maqamJudgmentCursor !== null && row.maqamJudgmentCursor !== undefined ? Number(row.maqamJudgmentCursor) : null,
    maqamLegislationCursor: row.maqamLegislationCursor !== null && row.maqamLegislationCursor !== undefined ? Number(row.maqamLegislationCursor) : null,
    lastSyncAt: row.lastSyncAt ? String(row.lastSyncAt) : null,
  };
}

export async function upsertOfficialSyncState(data: {
  maqamJudgmentCursor?: number | null;
  maqamLegislationCursor?: number | null;
}) {
  const prev = await getOfficialSyncState();
  const judgmentCursor = data.maqamJudgmentCursor ?? prev.maqamJudgmentCursor;
  const legislationCursor = data.maqamLegislationCursor ?? prev.maqamLegislationCursor;
  await client.execute({
    sql: `INSERT INTO official_sync_state (id, maqamJudgmentCursor, maqamLegislationCursor, lastSyncAt)
          VALUES (1, ?, ?, datetime('now'))
          ON CONFLICT(id) DO UPDATE SET
            maqamJudgmentCursor = excluded.maqamJudgmentCursor,
            maqamLegislationCursor = excluded.maqamLegislationCursor,
            lastSyncAt = excluded.lastSyncAt`,
    args: [judgmentCursor ?? null, legislationCursor ?? null],
  });
}