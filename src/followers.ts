import type { DatabaseSync } from "node:sqlite";

export interface Follower {
  actorId: string;
  handle: string;
  name: string;
  inbox: string;
  sharedInbox: string | null;
  followId: string;
  followedAt: number;
}

interface Row {
  actor_id: string;
  handle: string;
  name: string;
  inbox: string;
  shared_inbox: string | null;
  follow_id: string;
  followed_at: number;
}

const toFollower = (r: Row): Follower => ({
  actorId: r.actor_id,
  handle: r.handle,
  name: r.name,
  inbox: r.inbox,
  sharedInbox: r.shared_inbox,
  followId: r.follow_id,
  followedAt: r.followed_at,
});

/** Adds a follower, or refreshes the details of one who follows again. */
export function upsertFollower(db: DatabaseSync, f: Omit<Follower, "followedAt">, now: number): void {
  db.prepare(
    `INSERT INTO followers (actor_id, handle, name, inbox, shared_inbox, follow_id, followed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(actor_id) DO UPDATE SET handle = excluded.handle, name = excluded.name,
       inbox = excluded.inbox, shared_inbox = excluded.shared_inbox, follow_id = excluded.follow_id`,
  ).run(f.actorId, f.handle, f.name, f.inbox, f.sharedInbox, f.followId, now);
}

export function removeFollower(db: DatabaseSync, actorId: string): boolean {
  return Number(db.prepare("DELETE FROM followers WHERE actor_id = ?").run(actorId).changes) > 0;
}

export function listFollowers(db: DatabaseSync): Follower[] {
  return (db.prepare("SELECT * FROM followers ORDER BY followed_at DESC, rowid DESC").all() as unknown as Row[]).map(
    toFollower,
  );
}

export function countFollowers(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM followers").get() as { n: number }).n;
}
