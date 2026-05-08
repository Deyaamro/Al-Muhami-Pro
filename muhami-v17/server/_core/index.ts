import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import uploadRoutes from "../uploadRoutes";
import chatStreamRoutes from "../chatStreamRoutes";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { initDb, getUserByEmail, createUser, getUserById, hashPassword } from "../db";
import { initSessions, saveSession, deleteSession, createSessionId, createToken, getUserFromRequest } from "../auth";
import { generateResetToken, validateResetToken, deleteResetToken, sendWelcomeEmail } from "../emailService";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => { server.close(() => resolve(true)); });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(start = 3000): Promise<number> {
  for (let port = start; port < start + 20; port++) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error("No available port");
}

async function startServer() {
  await initDb();
  await initSessions();

  const app = express();
  const server = createServer(app);

  app.use(express.json({ limit: "200mb" }));
  app.use(express.urlencoded({ limit: "200mb", extended: true }));
  app.use(cookieParser());

  // ===== AUTH ROUTES =====
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, password, name } = req.body;
      if (!email || !password) return res.status(400).json({ error: "البريد وكلمة المرور مطلوبان" });
      if (password.length < 6) return res.status(400).json({ error: "كلمة المرور 6 أحرف على الأقل" });
      const existing = await getUserByEmail(email);
      if (existing) return res.status(400).json({ error: "البريد مسجل مسبقاً" });
      const userName = name || email.split("@")[0];
      const id = await createUser(email, hashPassword(password), userName);
      const sessionId = createSessionId();
      await saveSession(sessionId, id);
      const token = await createToken(id, email);
      res.cookie("muhami-session", sessionId, { httpOnly: true, maxAge: 30 * 24 * 3600 * 1000, sameSite: "lax", path: "/" });
      res.json({ success: true, token, user: { id, email, name: userName, role: "user" } });
      // Send welcome email in background (non-blocking)
      sendWelcomeEmail(email, userName).catch(console.error);
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body;
      const user = await getUserByEmail(email);
      if (!user || user.password !== hashPassword(password)) return res.status(401).json({ error: "بيانات غير صحيحة" });
      const sessionId = createSessionId();
      await saveSession(sessionId, Number(user.id));
      const token = await createToken(Number(user.id), email);
      res.cookie("muhami-session", sessionId, { httpOnly: true, maxAge: 30 * 24 * 3600 * 1000, sameSite: "lax", path: "/" });
      res.json({ success: true, token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  app.post("/api/auth/logout", async (req, res) => {
    const sessionId = req.cookies?.["muhami-session"];
    if (sessionId) await deleteSession(sessionId).catch(() => {});
    res.clearCookie("muhami-session", { path: "/" });
    res.json({ success: true });
  });

  app.get("/api/auth/me", async (req, res) => {
    const user = await getUserFromRequest(req).catch(() => null);
    if (!user) return res.status(401).json(null);
    res.json({ id: user.id, email: user.email, name: user.name, role: user.role });
  });

  app.post("/api/auth/admin-login", (req, res) => {
    const adminPwd = process.env.ADMIN_PASSWORD; if (!adminPwd || req.body.password !== adminPwd)
      return res.status(401).json({ error: "كلمة المرور خاطئة" });
    res.cookie("muhami-admin", "ok", { httpOnly: true, maxAge: 86400000, sameSite: "lax", path: "/" });
    res.json({ success: true });
  });

  // ===== PASSWORD RESET =====
  app.post("/api/auth/forgot-password", async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) return res.status(400).json({ error: "البريد مطلوب" });
      const user = await getUserByEmail(email);
      if (!user) return res.status(400).json({ error: "البريد غير مسجل" });
      const token = generateResetToken(email);
      // In production: send email. For now return token directly
      console.log(`[Reset] Token for ${email}: ${token}`);
      res.json({ success: true, token, message: "تم إنشاء رمز إعادة التعيين" });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  app.post("/api/auth/reset-password", async (req, res) => {
    try {
      const { token, newPassword } = req.body;
      if (!token || !newPassword) return res.status(400).json({ error: "بيانات ناقصة" });
      if (newPassword.length < 6) return res.status(400).json({ error: "كلمة المرور 6 أحرف على الأقل" });
      const email = validateResetToken(token);
      if (!email) return res.status(400).json({ error: "الرمز غير صحيح أو منتهي الصلاحية" });
      const user = await getUserByEmail(email);
      if (!user) return res.status(400).json({ error: "المستخدم غير موجود" });
      // Update password
      const { createClient } = await import("@libsql/client");
      const db = createClient({ url: process.env.TURSO_DATABASE_URL!, authToken: process.env.TURSO_AUTH_TOKEN! });
      await db.execute({ sql: "UPDATE users SET password = ? WHERE email = ?", args: [hashPassword(newPassword), email] });
      deleteResetToken(token);
      res.json({ success: true, message: "تم تعيين كلمة المرور الجديدة" });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  // ===== API ROUTES =====
  app.use("/api", uploadRoutes);
  app.use("/api/chat", chatStreamRoutes);
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));

  // Optional background sync for official legal sources (safe for free plan with capped batch).
  if (process.env.ENABLE_OFFICIAL_SYNC === "true") {
    const syncOnce = async () => {
      try {
        const { ingestOfficialSourcesToPinecone } = await import("../services/officialIngestion");
        const { addOfficialSyncRun } = await import("../db");
        const result = await ingestOfficialSourcesToPinecone({ maxItems: Number(process.env.OFFICIAL_SYNC_MAX_ITEMS || 120) });
        await addOfficialSyncRun({ ...result, success: true }).catch(() => {});
        console.log(`[OfficialSync] indexed=${result.indexed} considered=${result.considered}`);
      } catch (e: any) {
        const { addOfficialSyncRun } = await import("../db");
        await addOfficialSyncRun({
          indexed: 0,
          considered: 0,
          maqamCount: 0,
          mjrCount: 0,
          success: false,
          error: e?.message || String(e),
        }).catch(() => {});
        console.warn("[OfficialSync] failed:", e?.message || e);
      }
    };
    syncOnce();
    const everyHours = Math.max(6, Number(process.env.OFFICIAL_SYNC_INTERVAL_HOURS || 24));
    setInterval(syncOnce, everyHours * 60 * 60 * 1000);
  }

  // ===== FRONTEND =====
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = await findAvailablePort(3000);
  server.listen(port, () => {
    console.log(`✅ Server: http://localhost:${port}/`);
    console.log(`🔐 Admin: http://localhost:${port}/${process.env.ADMIN_SECRET_PATH || "diaa-admin-2024"}`);
  });
}

startServer().catch(console.error);
