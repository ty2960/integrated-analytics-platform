/**
 * ダッシュボード利用者（単一ユーザー）向けのセッション認証。
 *
 * ADMIN_USERNAME / ADMIN_PASSWORD 環境変数で1人の利用者を定義し、
 * ログインに成功したら HttpOnly クッキーでセッショントークンを発行する。
 * トークンはメモリ上で管理し、有効期限は7日（利用に応じて延長）。
 * 外部連携用の REALTIME_API_TOKEN とは別物で、ブラウザに共有トークンを
 * 埋め込まないために分けている。
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";

const SESSION_COOKIE = "dashboard_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

interface SessionEntry {
  expiresAt: number;
  lastSeenAt: number;
}

const sessions = new Map<string, SessionEntry>();

export function credentialsConfigured(): boolean {
  return Boolean(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function constantTimeEquals(candidate: Buffer, expected: Buffer): boolean {
  return candidate.length === expected.length
    && timingSafeEqual(candidate, expected);
}

export function verifyCredentials(username: unknown, password: unknown): boolean {
  if (typeof username !== "string" || typeof password !== "string") return false;
  const expectedUsername = process.env.ADMIN_USERNAME ?? "";
  const expectedPasswordHash = sha256(process.env.ADMIN_PASSWORD ?? "");
  const usernameOk = constantTimeEquals(
    Buffer.from(username, "utf8"),
    Buffer.from(expectedUsername, "utf8"),
  );
  const passwordOk = constantTimeEquals(sha256(password), expectedPasswordHash);
  return usernameOk && passwordOk;
}

export function createSession(): string {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  sessions.set(token, { expiresAt: now + SESSION_TTL_MS, lastSeenAt: now });
  return token;
}

export function destroySession(req: Request): void {
  const token = parseSessionToken(req.headers.cookie);
  if (token) sessions.delete(token);
}

function parseSessionToken(cookieHeader: string | undefined): string | undefined {
  if (typeof cookieHeader !== "string") return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    if (name === SESSION_COOKIE) {
      return decodeURIComponent(part.slice(separator + 1).trim());
    }
  }
  return undefined;
}

function isSessionValid(token: string | undefined): boolean {
  if (!token) return false;
  pruneSessions();
  const entry = sessions.get(token);
  if (!entry || entry.expiresAt <= Date.now()) {
    if (entry) sessions.delete(token);
    return false;
  }
  if (Date.now() - entry.lastSeenAt > RENEW_AFTER_MS) {
    entry.expiresAt = Date.now() + SESSION_TTL_MS;
    entry.lastSeenAt = Date.now();
  }
  return true;
}

export function requestHasValidSession(req: Request): boolean {
  return isSessionValid(parseSessionToken(req.headers.cookie));
}

/** WebSocket のアップグレード要求（生の cookie ヘッダー）向け。 */
export function webSocketCookieValid(cookieHeader: string | undefined): boolean {
  return isSessionValid(parseSessionToken(cookieHeader));
}

function pruneSessions(): void {
  const now = Date.now();
  sessions.forEach((entry, token) => {
    if (entry.expiresAt <= now) sessions.delete(token);
  });
}

export function setSessionCookie(res: Response, token: string): void {
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`,
  );
}

export function clearSessionCookie(res: Response): void {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  );
}

/** 未設定なら503（フェイルクローズ）、セッションが無ければ401。 */
export function requireSession(req: Request, res: Response, next: NextFunction) {
  if (!credentialsConfigured()) {
    return res.status(503).json({ error: "Dashboard login is not configured" });
  }
  if (!requestHasValidSession(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}
