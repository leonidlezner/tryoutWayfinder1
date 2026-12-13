import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const RESET_TTL_MS = 60 * 60 * 1000;
export const RESET_EMAILS_PER_HOUR = 3;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Starts a password reset and returns the secret to put in the email, or null when too many were
 * requested in the last hour. Only a hash of the secret is kept, so a copy of the database cannot be used to reset.
 */
export function createReset(db: DatabaseSync, now: number): string | null {
  const recent = db.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE created_at > ?").get(now - 60 * 60 * 1000) as {
    n: number;
  };
  if (recent.n >= RESET_EMAILS_PER_HOUR) return null;
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO password_resets (token_hash, created_at, expires_at) VALUES (?, ?, ?)").run(
    hash(token),
    now,
    now + RESET_TTL_MS,
  );
  return token;
}

export function resetIsValid(db: DatabaseSync, token: string, now: number): boolean {
  const row = db.prepare("SELECT expires_at, used_at FROM password_resets WHERE token_hash = ?").get(hash(token)) as
    | { expires_at: number; used_at: number | null }
    | undefined;
  return row !== undefined && row.used_at === null && row.expires_at > now;
}

/** Every link sent so far stops working: called whenever the password or the email address changes. */
export function invalidateResets(db: DatabaseSync, now: number): void {
  db.prepare("UPDATE password_resets SET used_at = ? WHERE used_at IS NULL").run(now);
}
