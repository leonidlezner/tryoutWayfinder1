import type { DatabaseSync } from "node:sqlite";

export interface Reaction {
  actorId: string;
  handle: string;
  name: string;
}

export type ReplyStatus = "visible" | "held" | "hidden";

export interface ReplyRecord {
  id: string;
  postId: string;
  parentId: string | null;
  actorId: string;
  handle: string;
  name: string;
  url: string;
  content: string;
  publishedAt: number;
  status: ReplyStatus;
  holdReason: string | null;
  /** Where to deliver an answer to this reply's author. */
  inbox: string | null;
  sharedInbox: string | null;
  /** For the owner's own replies: the account being answered. */
  toActor: string | null;
}

export interface ReplyNode extends ReplyRecord {
  children: ReplyNode[];
}

export function addReaction(
  db: DatabaseSync,
  r: { postId: string; actorId: string; kind: "like" | "boost"; handle: string; name: string },
  now: number,
): void {
  db.prepare(
    `INSERT INTO reactions (post_id, actor_id, kind, handle, name, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(post_id, actor_id, kind) DO UPDATE SET handle = excluded.handle, name = excluded.name`,
  ).run(r.postId, r.actorId, r.kind, r.handle, r.name, now);
}

export function removeReaction(db: DatabaseSync, postId: string, actorId: string, kind: "like" | "boost"): void {
  db.prepare("DELETE FROM reactions WHERE post_id = ? AND actor_id = ? AND kind = ?").run(postId, actorId, kind);
}

export function reactionsFor(db: DatabaseSync, postId: string, kind: "like" | "boost"): Reaction[] {
  return (
    db
      .prepare("SELECT actor_id, handle, name FROM reactions WHERE post_id = ? AND kind = ? ORDER BY created_at, rowid")
      .all(postId, kind) as unknown as { actor_id: string; handle: string; name: string }[]
  ).map((r) => ({ actorId: r.actor_id, handle: r.handle, name: r.name }));
}

interface Row {
  id: string;
  post_id: string;
  parent_id: string | null;
  actor_id: string;
  handle: string;
  name: string;
  url: string;
  content: string;
  published_at: number;
  status: ReplyStatus;
  hold_reason: string | null;
  inbox: string | null;
  shared_inbox: string | null;
  to_actor: string | null;
}

const toRecord = (r: Row): ReplyRecord => ({
  id: r.id,
  postId: r.post_id,
  parentId: r.parent_id,
  actorId: r.actor_id,
  handle: r.handle,
  name: r.name,
  url: r.url,
  content: r.content,
  publishedAt: r.published_at,
  status: r.status,
  holdReason: r.hold_reason,
  inbox: r.inbox,
  sharedInbox: r.shared_inbox,
  toActor: r.to_actor,
});

export function findReply(db: DatabaseSync, id: string): ReplyRecord | null {
  const row = db.prepare("SELECT * FROM replies WHERE id = ?").get(id) as Row | undefined;
  return row ? toRecord(row) : null;
}

/** Stores a reply; a repeat delivery of the same one changes nothing. */
export function addReply(db: DatabaseSync, r: ReplyRecord, now: number): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO replies
         (id, post_id, parent_id, actor_id, handle, name, url, content, published_at, received_at, status, hold_reason, inbox, shared_inbox, to_actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      r.id,
      r.postId,
      r.parentId,
      r.actorId,
      r.handle,
      r.name,
      r.url,
      r.content,
      r.publishedAt,
      now,
      r.status,
      r.holdReason,
      r.inbox,
      r.sharedInbox,
      r.toActor,
    );
  return Number(result.changes) > 0;
}

export function setReplyStatus(db: DatabaseSync, id: string, status: ReplyStatus): boolean {
  return (
    Number(
      db
        .prepare("UPDATE replies SET status = ?, hold_reason = CASE WHEN ? = 'held' THEN hold_reason ELSE NULL END WHERE id = ?")
        .run(status, status, id).changes,
    ) > 0
  );
}

/** Every reply, whatever its status, newest first, with the photo it belongs to. For the owner's moderation pages. */
export function allReplies(db: DatabaseSync): (ReplyRecord & { photoId: string })[] {
  return (
    db
      .prepare(
        `SELECT r.*, p.photo_id AS photo_id FROM replies r JOIN posts p ON p.id = r.post_id
         ORDER BY r.published_at DESC, r.rowid DESC`,
      )
      .all() as unknown as (Row & { photo_id: string })[]
  ).map((r) => ({ ...toRecord(r), photoId: r.photo_id }));
}

export function heldReplies(db: DatabaseSync): ReplyRecord[] {
  return (
    db.prepare("SELECT * FROM replies WHERE status = 'held' ORDER BY published_at DESC, rowid DESC").all() as unknown as Row[]
  ).map(toRecord);
}

export function updateReply(db: DatabaseSync, id: string, actorId: string, content: string, name: string): boolean {
  return (
    Number(
      db.prepare("UPDATE replies SET content = ?, name = ? WHERE id = ? AND actor_id = ?").run(content, name, id, actorId)
        .changes,
    ) > 0
  );
}

/** Removes a reply written by `actorId`; replies to it move up a level so the conversation stays intact. */
export function deleteReply(db: DatabaseSync, id: string, actorId: string | null, now: number): ReplyRecord | null {
  const reply = findReply(db, id);
  if (!reply || (actorId !== null && reply.actorId !== actorId)) return null;
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE replies SET parent_id = ? WHERE parent_id = ?").run(reply.parentId, id);
    db.prepare("DELETE FROM replies WHERE id = ?").run(id);
    // Remembered so a late or repeated delivery of the same reply cannot bring it back.
    db.prepare("INSERT OR IGNORE INTO tombstones (kind, id, deleted_at) VALUES ('reply', ?, ?)").run(id, now);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return reply;
}

/** Everything an account that deleted itself ever sent us. */
export function forgetActor(db: DatabaseSync, actorId: string): void {
  db.exec("BEGIN");
  try {
    for (const reply of db.prepare("SELECT id, parent_id FROM replies WHERE actor_id = ?").all(actorId) as unknown as {
      id: string;
      parent_id: string | null;
    }[]) {
      db.prepare("UPDATE replies SET parent_id = ? WHERE parent_id = ?").run(reply.parent_id, reply.id);
      db.prepare("DELETE FROM replies WHERE id = ?").run(reply.id);
    }
    db.prepare("DELETE FROM reactions WHERE actor_id = ?").run(actorId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** The visible replies to a Post as a tree, oldest first. Replies to one that is held or hidden move up to the nearest shown ancestor. */
export function replyTree(db: DatabaseSync, postId: string): ReplyNode[] {
  const rows = db.prepare("SELECT * FROM replies WHERE post_id = ? ORDER BY published_at, rowid").all(postId) as unknown as Row[];
  const all = new Map(rows.map((r) => [r.id, r]));
  const nodes = new Map(
    rows.filter((r) => r.status === "visible").map((r) => [r.id, { ...toRecord(r), children: [] as ReplyNode[] }]),
  );
  const roots: ReplyNode[] = [];
  for (const node of nodes.values()) {
    let parent: string | null = node.parentId;
    const seen = new Set<string>([node.id]);
    while (parent && !nodes.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = all.get(parent)?.parent_id ?? null;
    }
    const holder = parent && nodes.has(parent) && !seen.has(parent) ? nodes.get(parent)! : null;
    if (holder) holder.children.push(node);
    else roots.push(node);
  }
  return roots;
}
