import type { DatabaseSync } from "node:sqlite";

export type NotifyKind = "followers" | "replies" | "mentions" | "held";
export const NOTIFY_KINDS: NotifyKind[] = ["followers", "replies", "mentions", "held"];

export interface NotifySettings {
  /** The master switch above the four kinds. */
  enabled: boolean;
  followers: boolean;
  replies: boolean;
  mentions: boolean;
  held: boolean;
}

export const DEFAULT_NOTIFY: NotifySettings = { enabled: true, followers: false, replies: false, mentions: true, held: true };

export const BATCH_INTERVAL_MS = 60 * 60 * 1000;
/** How long after the first piece of news an email waits, so a burst of activity is reported together. */
export const SETTLE_MS = 5 * 60 * 1000;
/** Pauses before the first, second and third retry of a failed send. */
export const RETRY_DELAYS_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];

// ---- storage in the settings table --------------------------------------------------------------

function read(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function write(db: DatabaseSync, key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

const num = (db: DatabaseSync, key: string, fallback = 0) => Number(read(db, key) ?? fallback);

export function getNotifySettings(db: DatabaseSync): NotifySettings {
  const flag = (key: keyof NotifySettings) => {
    const v = read(db, `notify_${key}`);
    return v === null ? DEFAULT_NOTIFY[key] : v === "1";
  };
  return { enabled: flag("enabled"), followers: flag("followers"), replies: flag("replies"), mentions: flag("mentions"), held: flag("held") };
}

/**
 * Saves the settings. Anything that has just been switched on only reports news from this moment, so turning
 * a kind on never produces an email about things that happened while it was off. Saving also clears a failure
 * banner, which makes the next poll try again straight away.
 */
export function saveNotifySettings(db: DatabaseSync, next: NotifySettings, now: number): void {
  const before = getNotifySettings(db);
  for (const key of ["enabled", ...NOTIFY_KINDS] as (keyof NotifySettings)[]) write(db, `notify_${key}`, next[key] ? "1" : "0");
  const masterTurnedOn = next.enabled && !before.enabled;
  for (const kind of NOTIFY_KINDS) {
    if (next[kind] && (!before[kind] || masterTurnedOn)) write(db, `notify_since_${kind}`, String(now));
  }
  resetFailures(db);
}

// ---- delivery state ---------------------------------------------------------------------------

export interface NotifyState {
  lastSentAt: number;
  nextAttemptAt: number;
  failures: number;
  lastError: string;
}

export function getNotifyState(db: DatabaseSync): NotifyState {
  return {
    lastSentAt: num(db, "notify_last_sent"),
    nextAttemptAt: num(db, "notify_next_attempt"),
    failures: num(db, "notify_failures"),
    lastError: read(db, "notify_error") ?? "",
  };
}

/** More than the three retries have failed: the owner should be told. */
export const isFailing = (db: DatabaseSync): boolean => getNotifyState(db).failures > RETRY_DELAYS_MS.length;

export function resetFailures(db: DatabaseSync): void {
  write(db, "notify_failures", "0");
  write(db, "notify_next_attempt", "0");
  write(db, "notify_error", "");
}

export function recordSent(db: DatabaseSync, kinds: NotifyKind[], now: number): void {
  for (const kind of kinds) write(db, `notify_since_${kind}`, String(now));
  write(db, "notify_last_sent", String(now));
  resetFailures(db);
}

export function recordFailure(db: DatabaseSync, error: string, now: number): void {
  const failures = getNotifyState(db).failures + 1;
  write(db, "notify_failures", String(failures));
  write(db, "notify_error", error.slice(0, 300));
  // Three quick retries, then once an hour for as long as it keeps failing.
  write(db, "notify_next_attempt", String(now + (RETRY_DELAYS_MS[failures - 1] ?? BATCH_INTERVAL_MS)));
}

/** Sets the starting line for kinds that have none yet, so a fresh install does not report its own history. */
export function ensureStartingLine(db: DatabaseSync, now: number): void {
  for (const kind of NOTIFY_KINDS) if (read(db, `notify_since_${kind}`) === null) write(db, `notify_since_${kind}`, String(now));
}

// ---- what is new ------------------------------------------------------------------------------

export type Counts = Record<NotifyKind, number>;

export function countNews(db: DatabaseSync, settings: NotifySettings, ownActorId: string, until: number): Counts {
  const since = (kind: NotifyKind) => num(db, `notify_since_${kind}`, until);
  const inboxCount = (inboxKind: string, exists: string, kind: NotifyKind) =>
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM inbox_items i WHERE i.kind = ? AND i.created_at > ? AND i.created_at <= ? AND ${exists}`)
        .get(inboxKind, since(kind), until) as { n: number }
    ).n;
  return {
    followers: settings.followers
      ? inboxCount("follower", "EXISTS (SELECT 1 FROM followers f WHERE f.actor_id = i.ref)", "followers")
      : 0,
    mentions: settings.mentions
      ? inboxCount("mention", "EXISTS (SELECT 1 FROM mentions m WHERE m.id = i.ref)", "mentions")
      : 0,
    held: settings.held
      ? inboxCount("held_reply", "EXISTS (SELECT 1 FROM replies r WHERE r.id = i.ref AND r.status = 'held')", "held")
      : 0,
    replies: settings.replies
      ? (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM replies WHERE status = 'visible' AND actor_id != ? AND received_at > ? AND received_at <= ?",
            )
            .get(ownActorId, since("replies"), until) as { n: number }
        ).n
      : 0,
  };
}

/** When the oldest news that would be emailed happened, or null if there is none. */
export function earliestNews(db: DatabaseSync, settings: NotifySettings, ownActorId: string, until: number): number | null {
  const since = (kind: NotifyKind) => num(db, `notify_since_${kind}`, until);
  const times: (number | null)[] = [];
  const inbox = (on: boolean, inboxKind: string, exists: string, kind: NotifyKind) => {
    if (!on) return;
    const row = db
      .prepare(`SELECT MIN(i.created_at) AS t FROM inbox_items i WHERE i.kind = ? AND i.created_at > ? AND i.created_at <= ? AND ${exists}`)
      .get(inboxKind, since(kind), until) as { t: number | null };
    times.push(row.t);
  };
  inbox(settings.followers, "follower", "EXISTS (SELECT 1 FROM followers f WHERE f.actor_id = i.ref)", "followers");
  inbox(settings.mentions, "mention", "EXISTS (SELECT 1 FROM mentions m WHERE m.id = i.ref)", "mentions");
  inbox(settings.held, "held_reply", "EXISTS (SELECT 1 FROM replies r WHERE r.id = i.ref AND r.status = 'held')", "held");
  if (settings.replies) {
    const row = db
      .prepare("SELECT MIN(received_at) AS t FROM replies WHERE status = 'visible' AND actor_id != ? AND received_at > ? AND received_at <= ?")
      .get(ownActorId, since("replies"), until) as { t: number | null };
    times.push(row.t);
  }
  const found = times.filter((t): t is number => t !== null);
  return found.length ? Math.min(...found) : null;
}

// ---- the email --------------------------------------------------------------------------------

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Counts and a link, never what was said or who said it: a mailbox is not as private as the admin. */
export function composeEmail(input: { hostname: string; origin: string; counts: Counts }): { subject: string; text: string } {
  const { counts, hostname, origin } = input;
  const lines: string[] = [];
  if (counts.held) lines.push(plural(counts.held, "reply waiting for your approval", "replies waiting for your approval"));
  if (counts.mentions) lines.push(plural(counts.mentions, "mention", "mentions"));
  if (counts.followers) lines.push(plural(counts.followers, "new follower", "new followers"));
  if (counts.replies) lines.push(plural(counts.replies, "new reply to your photos", "new replies to your photos"));
  const total = counts.held + counts.mentions + counts.followers + counts.replies;
  return {
    subject: `${plural(total, "new item", "new items")} on ${hostname}`,
    text: `There is new activity on ${hostname}:

${lines.map((l) => `  - ${l}`).join("\n")}

Open your inbox to see it. You will be asked to sign in first:

${origin}/admin/inbox

You get at most one of these emails an hour. To change what is emailed, open Account in the admin.
`,
  };
}
