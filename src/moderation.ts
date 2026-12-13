import type { DatabaseSync } from "node:sqlite";
import { removeFollower } from "./followers.js";
import { forgetActor } from "./interactions.js";

export const HOLD_ACCOUNT_AGE_DAYS = 7;
export const HOLD_LINK_LIMIT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---- settings -------------------------------------------------------------------------------------

export function carefulMode(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'careful_mode'").get() as { value: string } | undefined;
  return row?.value === "1";
}

export function setCarefulMode(db: DatabaseSync, on: boolean): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('careful_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(on ? "1" : "0");
}

// ---- when a reply is held -------------------------------------------------------------------------

/** Links a reader would see: anchors that are not mentions or hashtags, plus bare URLs in the text. */
export function countLinks(html: string): number {
  let anchors = 0;
  const rest = html.replace(/<a\b([^>]*)>[\s\S]*?<\/a\s*>/gi, (_whole, attrs: string) => {
    const cls = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const classes = (cls?.[1] ?? cls?.[2] ?? "").toLowerCase();
    const rels = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    const isMentionOrTag = /\b(mention|hashtag)\b/.test(classes) || rels.includes("tag");
    if (!isMentionOrTag && /^https?:\/\//i.test(href?.[1] ?? href?.[2] ?? "")) anchors++;
    return " ";
  });
  const bare = rest.replace(/<[^>]*>/g, " ").match(/https?:\/\/\S+/gi) ?? [];
  return anchors + bare.length;
}

/** Why a new reply should wait for approval, or null if it can be shown straight away. */
export function holdReason(input: {
  carefulMode: boolean;
  accountPublishedAt: number | null;
  now: number;
  html: string;
}): string | null {
  if (input.carefulMode) return "Careful mode is on: every reply waits for approval.";
  if (input.accountPublishedAt === null) return "The age of the author's account is not known.";
  const ageDays = Math.floor((input.now - input.accountPublishedAt) / DAY_MS);
  if (ageDays < HOLD_ACCOUNT_AGE_DAYS) {
    return `The author's account is under ${HOLD_ACCOUNT_AGE_DAYS} days old (${Math.max(ageDays, 0)} ${ageDays === 1 ? "day" : "days"}).`;
  }
  if (countLinks(input.html) >= HOLD_LINK_LIMIT) return `The reply has ${HOLD_LINK_LIMIT} or more links.`;
  return null;
}

// ---- blocks ---------------------------------------------------------------------------------------

export type BlockKind = "account" | "domain";
export interface Block {
  kind: BlockKind;
  value: string;
  createdAt: number;
}

export function normaliseDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^@/, "");
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(d) ? d : null;
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

export function listBlocks(db: DatabaseSync): Block[] {
  return (
    db.prepare("SELECT kind, value, created_at FROM blocks ORDER BY created_at DESC, rowid DESC").all() as unknown as {
      kind: BlockKind;
      value: string;
      created_at: number;
    }[]
  ).map((b) => ({ kind: b.kind, value: b.value, createdAt: b.created_at }));
}

const domainMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export function isBlocked(db: DatabaseSync, actorId: string | URL | null | undefined): boolean {
  if (!actorId) return false;
  const id = actorId.toString();
  if (db.prepare("SELECT 1 FROM blocks WHERE kind = 'account' AND value = ?").get(id)) return true;
  const host = hostOf(id);
  if (!host) return false;
  const domains = db.prepare("SELECT value FROM blocks WHERE kind = 'domain'").all() as unknown as { value: string }[];
  return domains.some((d) => domainMatches(host, d.value));
}

/** Everything a blocked account or domain ever gave us: followers, replies, likes, boosts and mentions. */
function purge(db: DatabaseSync, kind: BlockKind, value: string): void {
  const known = new Set<string>();
  for (const table of ["followers", "replies", "reactions", "mentions"]) {
    for (const row of db.prepare(`SELECT DISTINCT actor_id FROM ${table}`).all() as unknown as { actor_id: string }[]) {
      known.add(row.actor_id);
    }
  }
  for (const actor of known) {
    const host = hostOf(actor);
    const hit = kind === "account" ? actor === value : host !== null && domainMatches(host, value);
    if (!hit) continue;
    removeFollower(db, actor);
    forgetActor(db, actor);
    db.prepare("DELETE FROM mentions WHERE actor_id = ?").run(actor);
  }
}

export function addBlock(db: DatabaseSync, kind: BlockKind, value: string, now: number): void {
  db.prepare("INSERT OR IGNORE INTO blocks (kind, value, created_at) VALUES (?, ?, ?)").run(kind, value, now);
  purge(db, kind, value);
}

export function removeBlock(db: DatabaseSync, kind: BlockKind, value: string): boolean {
  return Number(db.prepare("DELETE FROM blocks WHERE kind = ? AND value = ?").run(kind, value).changes) > 0;
}

// ---- mentions -------------------------------------------------------------------------------------

export interface Mention {
  id: string;
  actorId: string;
  handle: string;
  name: string;
  url: string;
  content: string;
  createdAt: number;
}

export function addMention(db: DatabaseSync, m: Mention): void {
  db.prepare(
    `INSERT OR IGNORE INTO mentions (id, actor_id, handle, name, url, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(m.id, m.actorId, m.handle, m.name, m.url, m.content, m.createdAt);
  addInboxItem(db, "mention", m.id, m.createdAt);
}

export function removeMention(db: DatabaseSync, id: string, actorId: string): void {
  db.prepare("DELETE FROM mentions WHERE id = ? AND actor_id = ?").run(id, actorId);
}

// ---- inbox ----------------------------------------------------------------------------------------

export type InboxKind = "follower" | "mention" | "held_reply";

export function addInboxItem(db: DatabaseSync, kind: InboxKind, ref: string, now: number): void {
  db.prepare("INSERT OR IGNORE INTO inbox_items (kind, ref, created_at) VALUES (?, ?, ?)").run(kind, ref, now);
}

const STILL_RELEVANT = `(
  (i.kind = 'follower' AND EXISTS (SELECT 1 FROM followers f WHERE f.actor_id = i.ref)) OR
  (i.kind = 'mention' AND EXISTS (SELECT 1 FROM mentions m WHERE m.id = i.ref)) OR
  (i.kind = 'held_reply' AND EXISTS (SELECT 1 FROM replies r WHERE r.id = i.ref AND r.status = 'held'))
)`;

/** Items nobody has looked at yet that still need or deserve attention. */
export function unreadCount(db: DatabaseSync): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM inbox_items i WHERE i.read_at IS NULL AND ${STILL_RELEVANT}`)
    .get() as { n: number };
  return row.n;
}

export function unreadRefs(db: DatabaseSync, kind: InboxKind): Set<string> {
  return new Set(
    (
      db.prepare("SELECT ref FROM inbox_items WHERE kind = ? AND read_at IS NULL").all(kind) as unknown as { ref: string }[]
    ).map((r) => r.ref),
  );
}

export function markInboxRead(db: DatabaseSync, now: number): void {
  db.prepare("UPDATE inbox_items SET read_at = ? WHERE read_at IS NULL").run(now);
}

export function recentMentions(db: DatabaseSync, limit = 50): Mention[] {
  return (
    db.prepare("SELECT * FROM mentions ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as {
      id: string;
      actor_id: string;
      handle: string;
      name: string;
      url: string;
      content: string;
      created_at: number;
    }[]
  ).map((m) => ({
    id: m.id,
    actorId: m.actor_id,
    handle: m.handle,
    name: m.name,
    url: m.url,
    content: m.content,
    createdAt: m.created_at,
  }));
}
