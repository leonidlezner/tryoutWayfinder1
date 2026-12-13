import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long after typing the password again a guarded action may be done without asking once more. */
export const REAUTH_WINDOW_MS = 5 * 60 * 1000;
const SLIDE_AFTER_MS = 60 * 1000;

export interface Session {
  /** Filled in per request so every admin page can show the inbox badge. */
  unread?: number;
  /** Filled in per request: notification emails keep failing, so every admin page shows a banner. */
  notifyFailing?: boolean;
  id: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
  /** When the owner last confirmed their password in this session; signing in counts. */
  reauthAt: number;
  userAgent: string;
  ip: string;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createSession(
  db: DatabaseSync,
  now: number,
  meta: { userAgent: string; ip: string },
): { token: string; session: Session } {
  const token = randomBytes(32).toString("base64url");
  const session: Session = {
    id: randomUUID(),
    csrfToken: randomBytes(24).toString("base64url"),
    createdAt: now,
    lastSeenAt: now,
    reauthAt: now,
    userAgent: meta.userAgent.slice(0, 300),
    ip: meta.ip,
  };
  db.prepare(
    `INSERT INTO sessions (id, token_hash, csrf_token, created_at, last_seen_at, expires_at, user_agent, ip, reauth_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    session.id,
    hashToken(token),
    session.csrfToken,
    now,
    now,
    now + SESSION_TTL_MS,
    session.userAgent,
    session.ip,
    now,
  );
  return { token, session };
}

interface Row {
  id: string;
  csrf_token: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  user_agent: string;
  ip: string;
  reauth_at: number | null;
}

const toSession = (r: Row): Session => ({
  id: r.id,
  csrfToken: r.csrf_token,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  reauthAt: r.reauth_at ?? r.created_at,
  userAgent: r.user_agent,
  ip: r.ip,
});

/** Look up a session by cookie token, sliding its expiry forward on use. */
export function findSession(db: DatabaseSync, token: string, now: number): Session | null {
  const row = db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(hashToken(token)) as
    | Row
    | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return null;
  }
  if (now - row.last_seen_at > SLIDE_AFTER_MS) {
    db.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?").run(
      now,
      now + SESSION_TTL_MS,
      row.id,
    );
    row.last_seen_at = now;
  }
  return toSession(row);
}

export function listSessions(db: DatabaseSync, now: number): Session[] {
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  return (db.prepare("SELECT * FROM sessions ORDER BY last_seen_at DESC").all() as unknown as Row[]).map(
    toSession,
  );
}

export function revokeSession(db: DatabaseSync, id: string): void {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
}

export function revokeAllSessions(db: DatabaseSync): void {
  db.prepare("DELETE FROM sessions").run();
}

export const isFresh = (session: Session, now: number): boolean => now - session.reauthAt <= REAUTH_WINDOW_MS;

export function confirmPassword(db: DatabaseSync, sessionId: string, now: number): void {
  db.prepare("UPDATE sessions SET reauth_at = ? WHERE id = ?").run(now, sessionId);
}

export function revokeOtherSessions(db: DatabaseSync, keepId: string): void {
  db.prepare("DELETE FROM sessions WHERE id != ?").run(keepId);
}
