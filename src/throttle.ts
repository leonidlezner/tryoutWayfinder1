import type { DatabaseSync } from "node:sqlite";

const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_DELAY_S = 15 * 60;

interface Row {
  failures: number;
  last_failure_at: number;
  blocked_until: number;
}

/** Seconds to wait after `failures` consecutive failures, given how many are free. */
function delaySeconds(failures: number, free: number): number {
  if (failures < free) return 0;
  return Math.min(2 ** (failures - free), MAX_DELAY_S);
}

const FREE_FAILURES = { user: 3, ip: 20 } as const;

function freeFor(key: string): number {
  return key.startsWith("ip:") ? FREE_FAILURES.ip : FREE_FAILURES.user;
}

/** Seconds the caller must still wait before another attempt, or 0 if allowed. */
export function retryAfter(db: DatabaseSync, keys: string[], now: number): number {
  let wait = 0;
  for (const key of keys) {
    const row = db.prepare("SELECT blocked_until FROM login_failures WHERE key = ?").get(key) as
      | { blocked_until: number }
      | undefined;
    if (row && row.blocked_until > now) {
      wait = Math.max(wait, Math.ceil((row.blocked_until - now) / 1000));
    }
  }
  return wait;
}

export function recordFailure(db: DatabaseSync, keys: string[], now: number): void {
  for (const key of keys) {
    const row = db.prepare("SELECT failures, last_failure_at, blocked_until FROM login_failures WHERE key = ?").get(key) as
      | Row
      | undefined;
    const previous = row && now - row.last_failure_at < FORGET_AFTER_MS ? row.failures : 0;
    const failures = previous + 1;
    const blockedUntil = now + delaySeconds(failures, freeFor(key)) * 1000;
    db.prepare(
      `INSERT INTO login_failures (key, failures, last_failure_at, blocked_until) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET failures = excluded.failures,
         last_failure_at = excluded.last_failure_at, blocked_until = excluded.blocked_until`,
    ).run(key, failures, now, blockedUntil);
  }
}

export function clearFailures(db: DatabaseSync, keys: string[]): void {
  for (const key of keys) db.prepare("DELETE FROM login_failures WHERE key = ?").run(key);
}
