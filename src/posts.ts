import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { extractHashtags, type Hashtag } from "./tags.js";

export const MAX_CAPTION = 2000;
export const MAX_ALT_TEXT = 1000;
export type Visibility = "public" | "unlisted";

export interface Post {
  id: string;
  photoId: string;
  caption: string;
  altText: string;
  decorative: boolean;
  visibility: Visibility;
  postedAt: number;
  updatedAt: number;
  tags: Hashtag[];
}

export interface PostInput {
  caption: string;
  altText: string;
  decorative: boolean;
  visibility: string;
}

interface Row {
  id: string;
  photo_id: string;
  caption: string;
  alt_text: string;
  decorative: number;
  visibility: Visibility;
  posted_at: number;
  updated_at: number;
}

function toPost(db: DatabaseSync, r: Row): Post {
  const tags = db
    .prepare("SELECT tag, display FROM post_tags WHERE post_id = ? ORDER BY position")
    .all(r.id) as unknown as Hashtag[];
  return {
    id: r.id,
    photoId: r.photo_id,
    caption: r.caption,
    altText: r.alt_text,
    decorative: r.decorative === 1,
    visibility: r.visibility,
    postedAt: r.posted_at,
    updatedAt: r.updated_at,
    tags,
  };
}

export function normalizePostInput(input: PostInput): PostInput {
  return {
    caption: input.caption.replace(/\r\n?/g, "\n").trim(),
    altText: input.decorative ? "" : input.altText.trim(),
    decorative: input.decorative,
    visibility: input.visibility,
  };
}

export function validatePostInput(input: PostInput): string[] {
  const errors: string[] = [];
  if (!input.decorative && input.altText === "") {
    errors.push("Alt text is required. Describe the photo, or tick \"decorative\" if it needs none.");
  }
  if (input.altText.length > MAX_ALT_TEXT) errors.push(`Alt text must be at most ${MAX_ALT_TEXT} characters.`);
  if (input.caption.length > MAX_CAPTION) errors.push(`The caption must be at most ${MAX_CAPTION} characters.`);
  if (input.visibility !== "public" && input.visibility !== "unlisted") {
    errors.push("Choose Public or Unlisted visibility.");
  }
  return errors;
}

export function getPostById(db: DatabaseSync, id: string): Post | null {
  const row = db.prepare("SELECT * FROM posts WHERE id = ?").get(id) as Row | undefined;
  return row ? toPost(db, row) : null;
}

export function getPostByPhoto(db: DatabaseSync, photoId: string): Post | null {
  const row = db.prepare("SELECT * FROM posts WHERE photo_id = ?").get(photoId) as Row | undefined;
  return row ? toPost(db, row) : null;
}

/** Creates the Post for a Photo, or updates caption/alt/visibility of the existing one. Input must be validated. */
export function savePost(db: DatabaseSync, photoId: string, input: PostInput, now: number): Post {
  const existing = db.prepare("SELECT id FROM posts WHERE photo_id = ?").get(photoId) as { id: string } | undefined;
  const id = existing?.id ?? randomBytes(9).toString("base64url");
  db.exec("BEGIN");
  try {
    if (existing) {
      db.prepare(
        "UPDATE posts SET caption = ?, alt_text = ?, decorative = ?, visibility = ?, updated_at = ? WHERE id = ?",
      ).run(input.caption, input.altText, input.decorative ? 1 : 0, input.visibility, now, id);
      db.prepare("DELETE FROM post_tags WHERE post_id = ?").run(id);
    } else {
      db.prepare(
        `INSERT INTO posts (id, photo_id, caption, alt_text, decorative, visibility, posted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, photoId, input.caption, input.altText, input.decorative ? 1 : 0, input.visibility, now, now);
    }
    extractHashtags(input.caption).forEach((t, i) => {
      db.prepare("INSERT INTO post_tags (post_id, position, tag, display) VALUES (?, ?, ?, ?)").run(id, i, t.tag, t.display);
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getPostByPhoto(db, photoId)!;
}

/** Deletes the Post (keeping its Photo) and leaves a tombstone so its URL answers 410 Gone. Returns what was removed. */
export function deletePost(db: DatabaseSync, photoId: string, now: number): Post | null {
  const post = getPostByPhoto(db, photoId);
  if (!post) return null;
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM posts WHERE id = ?").run(post.id);
    recordTombstone(db, "post", post.id, now);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return post;
}

export function recordTombstone(db: DatabaseSync, kind: "photo" | "post" | "reply", id: string, now: number): void {
  db.prepare("INSERT OR IGNORE INTO tombstones (kind, id, deleted_at) VALUES (?, ?, ?)").run(kind, id, now);
}

export function tombstonedAt(db: DatabaseSync, kind: "photo" | "post" | "reply", id: string): number | null {
  const row = db.prepare("SELECT deleted_at FROM tombstones WHERE kind = ? AND id = ?").get(kind, id) as
    | { deleted_at: number }
    | undefined;
  return row?.deleted_at ?? null;
}

/** Public Posts of Ready photos, newest first. */
export function listPublicPosts(db: DatabaseSync, limit: number, offset: number): Post[] {
  const rows = db
    .prepare(
      `SELECT po.* FROM posts po JOIN photos ph ON ph.id = po.photo_id
       WHERE po.visibility = 'public' AND ph.state = 'ready'
       ORDER BY po.posted_at DESC, po.rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as Row[];
  return rows.map((r) => toPost(db, r));
}

export function countPublicPosts(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM posts po JOIN photos ph ON ph.id = po.photo_id
       WHERE po.visibility = 'public' AND ph.state = 'ready'`,
    )
    .get() as { n: number };
  return row.n;
}

export function isTombstoned(db: DatabaseSync, kind: "photo" | "post" | "reply", id: string): boolean {
  return tombstonedAt(db, kind, id) !== null;
}

const TAG_FILTER = `po.visibility = 'public' AND ph.state = 'ready'
  AND EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = po.id AND t.tag = ?)`;

export function listPublicPostsByTag(db: DatabaseSync, tag: string, limit: number, offset: number): Post[] {
  const rows = db
    .prepare(
      `SELECT po.* FROM posts po JOIN photos ph ON ph.id = po.photo_id
       WHERE ${TAG_FILTER} ORDER BY po.posted_at DESC, po.rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(tag, limit, offset) as unknown as Row[];
  return rows.map((r) => toPost(db, r));
}

export function countPublicPostsByTag(db: DatabaseSync, tag: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM posts po JOIN photos ph ON ph.id = po.photo_id WHERE ${TAG_FILTER}`)
    .get(tag) as { n: number };
  return row.n;
}

/** The casing used by the most recent Public Post that has the tag. */
export function tagDisplay(db: DatabaseSync, tag: string): string | null {
  const row = db
    .prepare(
      `SELECT t.display FROM post_tags t JOIN posts po ON po.id = t.post_id JOIN photos ph ON ph.id = po.photo_id
       WHERE t.tag = ? AND po.visibility = 'public' AND ph.state = 'ready'
       ORDER BY po.posted_at DESC, po.rowid DESC LIMIT 1`,
    )
    .get(tag) as { display: string } | undefined;
  return row?.display ?? null;
}

/** Tags used by at least `min` Public Posts, for the sitemap. */
export function popularTags(db: DatabaseSync, min: number): string[] {
  return (
    db
      .prepare(
        `SELECT t.tag FROM post_tags t JOIN posts po ON po.id = t.post_id JOIN photos ph ON ph.id = po.photo_id
         WHERE po.visibility = 'public' AND ph.state = 'ready' GROUP BY t.tag HAVING COUNT(*) >= ? ORDER BY t.tag`,
      )
      .all(min) as { tag: string }[]
  ).map((r) => r.tag);
}
