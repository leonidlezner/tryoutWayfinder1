import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeTag } from "./tags.js";

export const MAX_TITLE = 100;
export const MAX_DESCRIPTION = 1000;
export const MAX_SLUG = 60;

export interface Album {
  id: string;
  slug: string;
  title: string;
  description: string;
  /** Suggested in the composer, written without the #. */
  defaultTag: string;
  /** The photo chosen as the cover, or null for "the first one". */
  coverPhotoId: string | null;
  manualOrder: boolean;
}

interface Row {
  id: string;
  slug: string;
  title: string;
  description: string;
  default_tag: string;
  cover_photo_id: string | null;
  manual_order: number;
}

const toAlbum = (r: Row): Album => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  description: r.description,
  defaultTag: r.default_tag,
  coverPhotoId: r.cover_photo_id,
  manualOrder: r.manual_order === 1,
});

export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/, "");
  return slug || "album";
}

export const isValidSlug = (slug: string): boolean => slug.length <= MAX_SLUG && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);

function slugTaken(db: DatabaseSync, slug: string, exceptAlbum?: string): boolean {
  const current = db.prepare("SELECT id FROM albums WHERE slug = ?").get(slug) as { id: string } | undefined;
  if (current && current.id !== exceptAlbum) return true;
  const old = db.prepare("SELECT album_id FROM album_old_slugs WHERE slug = ?").get(slug) as { album_id: string } | undefined;
  return !!old && old.album_id !== exceptAlbum;
}

function uniqueSlug(db: DatabaseSync, base: string): string {
  if (!slugTaken(db, base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, MAX_SLUG - suffix.length) + suffix;
    if (!slugTaken(db, candidate)) return candidate;
  }
}

export function validateAlbumText(title: string, description: string): string[] {
  const errors: string[] = [];
  if (!title) errors.push("Give the album a title.");
  if (title.length > MAX_TITLE) errors.push(`The title can be at most ${MAX_TITLE} characters.`);
  if (description.length > MAX_DESCRIPTION) errors.push(`The description can be at most ${MAX_DESCRIPTION} characters.`);
  return errors;
}

export function createAlbum(db: DatabaseSync, input: { title: string; description: string }, now: number): Album {
  const id = randomBytes(9).toString("base64url");
  db.prepare(
    "INSERT INTO albums (id, slug, title, description, default_tag, cover_photo_id, manual_order, created_at, updated_at) VALUES (?, ?, ?, ?, '', NULL, 0, ?, ?)",
  ).run(id, uniqueSlug(db, slugify(input.title)), input.title, input.description, now, now);
  return getAlbum(db, id)!;
}

export const getAlbum = (db: DatabaseSync, id: string): Album | null => {
  const row = db.prepare("SELECT * FROM albums WHERE id = ?").get(id) as Row | undefined;
  return row ? toAlbum(row) : null;
};

export const getAlbumBySlug = (db: DatabaseSync, slug: string): Album | null => {
  const row = db.prepare("SELECT * FROM albums WHERE slug = ?").get(slug) as Row | undefined;
  return row ? toAlbum(row) : null;
};

/** The album an old address used to belong to. */
export const getAlbumByOldSlug = (db: DatabaseSync, slug: string): Album | null => {
  const row = db
    .prepare("SELECT a.* FROM albums a JOIN album_old_slugs o ON o.album_id = a.id WHERE o.slug = ?")
    .get(slug) as Row | undefined;
  return row ? toAlbum(row) : null;
};

export function listAlbums(db: DatabaseSync): Album[] {
  return (db.prepare("SELECT * FROM albums ORDER BY created_at DESC, rowid DESC").all() as unknown as Row[]).map(toAlbum);
}

export interface AlbumUpdate {
  title: string;
  description: string;
  slug: string;
  defaultTag: string;
  cover: string;
}

export function normalizeDefaultTag(raw: string): string {
  return raw.trim().replace(/^#/, "");
}

/** Saves the album, or returns what is wrong with the input and changes nothing. */
export function updateAlbum(db: DatabaseSync, id: string, input: AlbumUpdate, now: number): string[] {
  const album = getAlbum(db, id);
  if (!album) return ["No such album."];
  const errors = validateAlbumText(input.title, input.description);
  const slug = input.slug.trim();
  if (!isValidSlug(slug)) {
    errors.push("The address can only use lowercase letters, digits and single hyphens, up to 60 characters.");
  } else if (slugTaken(db, slug, id)) {
    errors.push("That address is already used by another album.");
  }
  const tag = normalizeDefaultTag(input.defaultTag);
  if (tag && (!/^[\p{L}\p{N}_]+$/u.test(tag) || /^\d+$/.test(tag) || tag.length > 100)) {
    errors.push("The default hashtag can only contain letters, digits and underscores.");
  }
  const cover = input.cover.trim();
  if (cover && !members(db, id).includes(cover)) errors.push("The cover must be a photo in this album.");
  if (errors.length) return errors;

  db.exec("BEGIN");
  try {
    if (slug !== album.slug) {
      db.prepare("DELETE FROM album_old_slugs WHERE slug = ?").run(slug);
      db.prepare("INSERT INTO album_old_slugs (slug, album_id) VALUES (?, ?)").run(album.slug, id);
    }
    db.prepare(
      "UPDATE albums SET title = ?, description = ?, slug = ?, default_tag = ?, cover_photo_id = ?, updated_at = ? WHERE id = ?",
    ).run(input.title, input.description, slug, tag, cover || null, now, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return [];
}

export const deleteAlbum = (db: DatabaseSync, id: string): boolean =>
  Number(db.prepare("DELETE FROM albums WHERE id = ?").run(id).changes) > 0;

// ---- membership and order -------------------------------------------------------------------------

/** Photo ids in the album's current order: by date taken, or by hand once it has been reordered. */
export function members(db: DatabaseSync, albumId: string): string[] {
  const album = getAlbum(db, albumId);
  if (!album) return [];
  const order = album.manualOrder ? "ap.position, ap.rowid" : "ph.taken_at, ph.rowid";
  return (
    db
      .prepare(`SELECT ap.photo_id AS id FROM album_photos ap JOIN photos ph ON ph.id = ap.photo_id WHERE ap.album_id = ? ORDER BY ${order}`)
      .all(albumId) as { id: string }[]
  ).map((r) => r.id);
}

export function addPhotos(db: DatabaseSync, albumId: string, photoIds: string[]): void {
  const next = () =>
    ((db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS n FROM album_photos WHERE album_id = ?").get(albumId) as { n: number }).n);
  for (const photoId of photoIds) {
    if (!db.prepare("SELECT 1 FROM photos WHERE id = ?").get(photoId)) continue;
    db.prepare("INSERT OR IGNORE INTO album_photos (album_id, photo_id, position) VALUES (?, ?, ?)").run(albumId, photoId, next());
  }
}

export function removePhoto(db: DatabaseSync, albumId: string, photoId: string): void {
  db.prepare("DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?").run(albumId, photoId);
  db.prepare("UPDATE albums SET cover_photo_id = NULL WHERE id = ? AND cover_photo_id = ?").run(albumId, photoId);
}

/** Puts the album in this order by hand. Photos not listed keep their place at the end. */
export function setOrder(db: DatabaseSync, albumId: string, wanted: string[]): void {
  const current = members(db, albumId);
  const inAlbum = new Set(current);
  const ordered = [...new Set(wanted.filter((id) => inAlbum.has(id)))];
  const rest = current.filter((id) => !ordered.includes(id));
  db.exec("BEGIN");
  try {
    [...ordered, ...rest].forEach((id, i) =>
      db.prepare("UPDATE album_photos SET position = ? WHERE album_id = ? AND photo_id = ?").run(i, albumId, id),
    );
    db.prepare("UPDATE albums SET manual_order = 1 WHERE id = ?").run(albumId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export const resetOrder = (db: DatabaseSync, albumId: string): void => {
  db.prepare("UPDATE albums SET manual_order = 0 WHERE id = ?").run(albumId);
};

export function movePhoto(db: DatabaseSync, albumId: string, photoId: string, direction: "up" | "down"): void {
  const list = members(db, albumId);
  const i = list.indexOf(photoId);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0) return;
  if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j]!, list[i]!];
  setOrder(db, albumId, list);
}

/** The cover as shown: the chosen photo, or the first in the album. */
export function coverOf(db: DatabaseSync, album: Album): string | null {
  const list = members(db, album.id);
  return album.coverPhotoId && list.includes(album.coverPhotoId) ? album.coverPhotoId : (list[0] ?? null);
}

export const isInAnyAlbum = (db: DatabaseSync, photoId: string): boolean =>
  !!db.prepare("SELECT 1 FROM album_photos WHERE photo_id = ?").get(photoId);

/** Default hashtags of the albums a photo is in, for the composer, without repeats. */
export function suggestedTags(db: DatabaseSync, photoId: string): { tag: string; album: string }[] {
  const rows = db
    .prepare(
      `SELECT a.default_tag AS tag, a.title AS album FROM albums a JOIN album_photos ap ON ap.album_id = a.id
       WHERE ap.photo_id = ? AND a.default_tag != '' ORDER BY a.created_at, a.rowid`,
    )
    .all(photoId) as { tag: string; album: string }[];
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(normalizeTag(r.tag)) && seen.add(normalizeTag(r.tag)));
}
