import { SignJWT, jwtVerify } from "jose";
import { createClient } from "@libsql/client";

const SECRET = () => new TextEncoder().encode(process.env.JWT_SECRET || "muhami_default_secret");

const client = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});

// Initialize sessions table
export async function initSessions() {
  await client.execute({
    sql: `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      userId INTEGER NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      expiresAt TEXT NOT NULL
    )`,
    args: []
  });
  // Clean expired sessions
  await client.execute({
    sql: "DELETE FROM sessions WHERE expiresAt < datetime('now')",
    args: []
  });
}

export function createSessionId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export async function saveSession(sessionId: string, userId: number): Promise<void> {
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  await client.execute({
    sql: "INSERT OR REPLACE INTO sessions (id, userId, expiresAt) VALUES (?, ?, ?)",
    args: [sessionId, userId, expiresAt]
  });
}

export async function getSessionUser(sessionId: string): Promise<number | null> {
  const r = await client.execute({
    sql: "SELECT userId FROM sessions WHERE id = ? AND expiresAt > datetime('now') LIMIT 1",
    args: [sessionId]
  });
  return r.rows[0] ? Number(r.rows[0].userId) : null;
}

export async function deleteSession(sessionId: string): Promise<void> {
  await client.execute({ sql: "DELETE FROM sessions WHERE id = ?", args: [sessionId] });
}

export async function createToken(userId: number, email: string): Promise<string> {
  return new SignJWT({ userId, email })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("30d")
    .sign(SECRET());
}

export async function verifyToken(token: string) {
  try {
    const { payload } = await jwtVerify(token, SECRET());
    return payload as { userId: number; email: string };
  } catch { return null; }
}

export async function getUserFromRequest(req: any) {
  const { getUserById } = await import("./db");

  // 1. Try session cookie
  const sessionId = req.cookies?.["muhami-session"];
  if (sessionId) {
    const userId = await getSessionUser(sessionId).catch(() => null);
    if (userId) return await getUserById(userId);
  }

  // 2. Try Authorization header
  const authHeader = req.headers?.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    const payload = await verifyToken(authHeader.slice(7));
    if (payload) return await getUserById(payload.userId);
  }

  return null;
}
