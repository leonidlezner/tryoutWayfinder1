import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PhotoMetadata } from "./exif.js";
import { getPostByPhoto, recordTombstone } from "./posts.js";
import { noopPublisher, type Publisher } from "./publisher.js";
import type { SerialQueue } from "./jobs.js";
import { probeImage, processImage } from "./processing.js";
import type { MediaStore } from "./storage.js";
import { normalizeTag } from "./tags.js";

export type PhotoState = "processing" | "ready" | "failed";

export interface Photo {
  id: string;
  filename: string;
  state: PhotoState;
  error: string | null;
  width: number | null;
  height: number | null;
  takenAt: number;
  metadata: PhotoMetadata;
  derivatives: null | {
    thumb: { jpeg: string; webp: string };
    display: { jpeg: string; webp: string; width: number; height: number };
  };
  createdAt: number;
}

interface Row {
  id: string;
  filename: string;
  state: PhotoState;
  error: string | null;
  width: number | null;
  height: number | null;
  taken_at: number;
  metadata: string;
  thumb_jpeg: string | null;
  thumb_webp: string | null;
  display_jpeg: string | null;
  display_webp: string | null;
  display_width: number | null;
  display_height: number | null;
  created_at: number;
}

export const mediaUrl = (name: string) => `/media/${name}`;

function toPhoto(r: Row): Photo {
  const ready = r.state === "ready" && r.thumb_jpeg && r.thumb_webp && r.display_jpeg && r.display_webp;
  return {
    id: r.id,
    filename: r.filename,
    state: r.state,
    error: r.error,
    width: r.width,
    height: r.height,
    takenAt: r.taken_at,
    metadata: JSON.parse(r.metadata) as PhotoMetadata,
    derivatives: ready
      ? {
          thumb: { jpeg: mediaUrl(r.thumb_jpeg!), webp: mediaUrl(r.thumb_webp!) },
          display: {
            jpeg: mediaUrl(r.display_jpeg!),
            webp: mediaUrl(r.display_webp!),
            width: r.display_width!,
            height: r.display_height!,
          },
        }
      : null,
    createdAt: r.created_at,
  };
}

export interface LibraryFilters {
  q: string;
  album: string;
  tag: string;
  state: string;
  posted: string;
}

export const NO_FILTERS: LibraryFilters = { q: "", album: "", tag: "", state: "", posted: "" };

/** Lists photos narrowed by the Library filters, all in plain SQL. A value that is not one of the options is ignored. */
export function filterPhotos(db: DatabaseSync, filters: LibraryFilters): Photo[] {
  const where: string[] = [];
  const args: string[] = [];
  const q = filters.q.trim();
  if (q) {
    // The text is data, not a pattern: % _ and \ are escaped so they only match themselves.
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push("(ph.filename LIKE ? ESCAPE '\\' OR po.caption LIKE ? ESCAPE '\\' OR po.alt_text LIKE ? ESCAPE '\\')");
    args.push(like, like, like);
  }
  if (filters.album) {
    where.push("EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = ph.id AND ap.album_id = ?)");
    args.push(filters.album);
  }
  const tag = filters.tag.trim().replace(/^#/, "");
  if (tag) {
    where.push("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = po.id AND t.tag = ?)");
    args.push(normalizeTag(tag));
  }
  if (["ready", "processing", "failed"].includes(filters.state)) {
    where.push("ph.state = ?");
    args.push(filters.state);
  }
  if (filters.posted === "posted") where.push("po.id IS NOT NULL");
  if (filters.posted === "unposted") where.push("po.id IS NULL");
  const rows = db
    .prepare(
      `SELECT ph.* FROM photos ph LEFT JOIN posts po ON po.photo_id = ph.id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ph.created_at DESC, ph.rowid DESC`,
    )
    .all(...args) as unknown as Row[];
  return rows.map(toPhoto);
}

export function listPhotos(db: DatabaseSync): Photo[] {
  return (
    db.prepare("SELECT * FROM photos ORDER BY created_at DESC, rowid DESC").all() as unknown as Row[]
  ).map(toPhoto);
}

export function getPhoto(db: DatabaseSync, id: string): Photo | null {
  const row = db.prepare("SELECT * FROM photos WHERE id = ?").get(id) as Row | undefined;
  return row ? toPhoto(row) : null;
}

export function setTakenAt(db: DatabaseSync, id: string, takenAt: number): boolean {
  return Number(db.prepare("UPDATE photos SET taken_at = ? WHERE id = ?").run(takenAt, id).changes) > 0;
}

export interface UploadResult {
  filename: string;
  status: "accepted" | "rejected" | "duplicate";
  photoId?: string;
  reason?: string;
  /** For duplicates: the existing Photo with identical content. */
  duplicateOf?: string;
}

export type RetryOutcome = "retrying" | "missing" | "not-failed";

export interface PhotoService {
  upload(
    files: { name: string; data: Buffer }[],
    options?: { allowDuplicates?: boolean },
  ): Promise<UploadResult[]>;
  /** Queues a Failed photo for processing again. */
  retry(id: string): RetryOutcome;
  recover(): Promise<void>;
  /** Removes the Photo, its Post and its files, and remembers the ID so its URL can answer 410 Gone. */
  delete(id: string): Promise<boolean>;
}

export function createPhotoService(deps: {
  db: DatabaseSync;
  store: MediaStore;
  queue: SerialQueue;
  now: () => number;
  publisher?: Publisher;
}): PhotoService {
  const { db, store, queue, now } = deps;
  const publisher = deps.publisher ?? noopPublisher;

  async function process(photoId: string): Promise<void> {
    if (!db.prepare("SELECT 1 FROM photos WHERE id = ?").get(photoId)) return; // deleted while queued
    try {
      const original = await store.readOriginal(photoId);
      const out = await processImage(original);
      for (const d of [out.thumbJpeg, out.thumbWebp, out.displayJpeg, out.displayWebp]) {
        await store.putDerivative(d.name, d.data);
      }
      const current = db.prepare("SELECT taken_at, created_at FROM photos WHERE id = ?").get(photoId) as
        | { taken_at: number; created_at: number }
        | undefined;
      if (!current) return;
      db.prepare(
        `UPDATE photos SET state = 'ready', error = NULL, width = ?, height = ?, metadata = ?,
           thumb_jpeg = ?, thumb_webp = ?, display_jpeg = ?, display_webp = ?,
           display_width = ?, display_height = ?, taken_at = ? WHERE id = ?`,
      ).run(
        out.width,
        out.height,
        JSON.stringify(out.metadata),
        out.thumbJpeg.name,
        out.thumbWebp.name,
        out.displayJpeg.name,
        out.displayWebp.name,
        out.displayWidth,
        out.displayHeight,
        // Keep an owner-edited date; otherwise prefer the EXIF date over the upload-time fallback.
        current.taken_at === current.created_at && out.takenAt !== null ? out.takenAt : current.taken_at,
        photoId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      db.prepare("UPDATE photos SET state = 'failed', error = ? WHERE id = ?").run(message.slice(0, 500), photoId);
    }
  }

  return {
    retry(id) {
      const row = db.prepare("SELECT state FROM photos WHERE id = ?").get(id) as { state: PhotoState } | undefined;
      if (!row) return "missing";
      if (row.state !== "failed") return "not-failed";
      db.prepare("UPDATE photos SET state = 'processing', error = NULL WHERE id = ?").run(id);
      queue.push(() => process(id));
      return "retrying";
    },

    async upload(files, options = {}) {
      const results: UploadResult[] = [];
      for (const file of files) {
        const probe = await probeImage(file.data);
        if (!probe.ok) {
          results.push({ filename: file.name, status: "rejected", reason: probe.reason });
          continue;
        }
        const contentHash = createHash("sha256").update(file.data).digest("hex");
        if (!options.allowDuplicates) {
          const twin = db
            .prepare("SELECT id, filename FROM photos WHERE content_hash = ? ORDER BY created_at, rowid LIMIT 1")
            .get(contentHash) as { id: string; filename: string } | undefined;
          if (twin) {
            results.push({
              filename: file.name,
              status: "duplicate",
              duplicateOf: twin.id,
              reason: `Identical to the existing photo "${twin.filename}", so it was skipped. Tick "Upload duplicates anyway" to add it again.`,
            });
            continue;
          }
        }
        const id = randomBytes(9).toString("base64url");
        const uploadedAt = now();
        await store.putOriginal(id, file.data);
        db.prepare(
          `INSERT INTO photos (id, filename, content_hash, byte_size, state, taken_at, created_at)
           VALUES (?, ?, ?, ?, 'processing', ?, ?)`,
        ).run(
          id,
          file.name.slice(0, 255),
          contentHash,
          file.data.length,
          uploadedAt,
          uploadedAt,
        );
        queue.push(() => process(id));
        results.push({ filename: file.name, status: "accepted", photoId: id });
      }
      return results;
    },

    async delete(id) {
      const row = db
        .prepare("SELECT thumb_jpeg, thumb_webp, display_jpeg, display_webp FROM photos WHERE id = ?")
        .get(id) as Record<string, string | null> | undefined;
      if (!row) return false;
      const post = getPostByPhoto(db, id);
      const deletedAt = now();
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM photos WHERE id = ?").run(id); // cascades to the Post and its tags
        recordTombstone(db, "photo", id, deletedAt);
        if (post) recordTombstone(db, "post", post.id, deletedAt);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      if (post) await publisher.postDeleted(post, deletedAt);
      await store.deleteOriginal(id);
      for (const name of Object.values(row)) {
        if (!name) continue;
        const stillUsed = db
          .prepare(
            "SELECT 1 FROM photos WHERE ? IN (thumb_jpeg, thumb_webp, display_jpeg, display_webp) LIMIT 1",
          )
          .get(name);
        if (!stillUsed) await store.deleteDerivative(name);
      }
      return true;
    },

    /** Resume work that a restart interrupted. */
    async recover() {
      const rows = db.prepare("SELECT id FROM photos WHERE state = 'processing' ORDER BY created_at, rowid").all() as {
        id: string;
      }[];
      for (const r of rows) queue.push(() => process(r.id));
    },
  };
}
