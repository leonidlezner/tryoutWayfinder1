import type { DatabaseSync } from "node:sqlite";

export interface Reaction {
  actorId: string;
  handle: string;
  name: string;
}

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
});

export function findReply(db: DatabaseSync, id: string): ReplyRecord | null {
  const row = db.prepare("SELECT * FROM replies WHERE id = ?").get(id) as Row | undefined;
  return row ? toRecord(row) : null;
}

/** Stores a reply; a repeat delivery of the same one changes nothing. */
export function addReply(db: DatabaseSync, r: ReplyRecord, now: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO replies (id, post_id, parent_id, actor_id, handle, name, url, content, published_at, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(r.id, r.postId, r.parentId, r.actorId, r.handle, r.name, r.url, r.content, r.publishedAt, now);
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
export function deleteReply(db: DatabaseSync, id: string, actorId: string): boolean {
  const reply = findReply(db, id);
  if (!reply || reply.actorId !== actorId) return false;
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE replies SET parent_id = ? WHERE parent_id = ?").run(reply.parentId, id);
    db.prepare("DELETE FROM replies WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return true;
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

/** The replies to a Post as a tree, oldest first. */
export function replyTree(db: DatabaseSync, postId: string): ReplyNode[] {
  const rows = (
    db.prepare("SELECT * FROM replies WHERE post_id = ? ORDER BY published_at, rowid").all(postId) as unknown as Row[]
  ).map((r) => ({ ...toRecord(r), children: [] as ReplyNode[] }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const roots: ReplyNode[] = [];
  for (const node of rows) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}
