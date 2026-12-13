import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { escapeHtml } from "./html.js";
import type { MediaStore } from "./storage.js";

export const MAX_DISPLAY_NAME = 100;
export const MAX_BIO = 500;
export const MAX_LINKS = 4;
export const MAX_LINK_LABEL = 50;
export const MAX_LINK_URL = 500;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface ProfileLink {
  position: number;
  label: string;
  url: string;
  verifiedAt: number | null;
  checkedAt: number | null;
}

export interface Profile {
  displayName: string;
  bio: string;
  avatar: string | null;
  header: string | null;
  discoverable: boolean;
  indexable: boolean;
  updatedAt: number;
  links: ProfileLink[];
}

export function getProfile(db: DatabaseSync): Profile {
  const row = db.prepare("SELECT * FROM profile WHERE id = 1").get() as
    | {
        display_name: string;
        bio: string;
        avatar: string | null;
        header: string | null;
        discoverable: number;
        indexable: number;
        updated_at: number;
      }
    | undefined;
  const links = (
    db.prepare("SELECT position, label, url, verified_at, checked_at FROM profile_links ORDER BY position").all() as unknown as {
      position: number;
      label: string;
      url: string;
      verified_at: number | null;
      checked_at: number | null;
    }[]
  ).map((l) => ({
    position: l.position,
    label: l.label,
    url: l.url,
    verifiedAt: l.verified_at,
    checkedAt: l.checked_at,
  }));
  return {
    displayName: row?.display_name ?? "",
    bio: row?.bio ?? "",
    avatar: row?.avatar ?? null,
    header: row?.header ?? null,
    discoverable: (row?.discoverable ?? 1) === 1,
    indexable: (row?.indexable ?? 1) === 1,
    updatedAt: row?.updated_at ?? 0,
    links,
  };
}

export interface ProfileInput {
  displayName: string;
  bio: string;
  links: { label: string; url: string }[];
  discoverable: boolean;
  indexable: boolean;
  /** undefined keeps the current image, null removes it, a name sets a new one. */
  avatar?: string | null;
  header?: string | null;
}

export function validateProfileInput(input: ProfileInput): string[] {
  const errors: string[] = [];
  if (input.displayName.length > MAX_DISPLAY_NAME) errors.push(`The display name must be at most ${MAX_DISPLAY_NAME} characters.`);
  if (input.bio.length > MAX_BIO) errors.push(`The bio must be at most ${MAX_BIO} characters.`);
  input.links.forEach((l, i) => {
    const n = i + 1;
    if (!l.label) errors.push(`Link ${n} needs a label.`);
    if (l.label.length > MAX_LINK_LABEL) errors.push(`Link ${n}: the label must be at most ${MAX_LINK_LABEL} characters.`);
    if (l.url.length > MAX_LINK_URL) errors.push(`Link ${n}: the address is too long.`);
    try {
      const u = new URL(l.url);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
    } catch {
      errors.push(`Link ${n} must be a web address starting with https:// or http://.`);
    }
  });
  return errors;
}

/** Saves the profile. Links whose address changed lose their verification and need checking again. */
export function saveProfile(db: DatabaseSync, input: ProfileInput, now: number): { toVerify: number[] } {
  const current = getProfile(db);
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO profile (id, display_name, bio, avatar, header, discoverable, indexable, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, bio = excluded.bio,
         avatar = excluded.avatar, header = excluded.header, discoverable = excluded.discoverable,
         indexable = excluded.indexable, updated_at = excluded.updated_at`,
    ).run(
      input.displayName,
      input.bio,
      input.avatar === undefined ? current.avatar : input.avatar,
      input.header === undefined ? current.header : input.header,
      input.discoverable ? 1 : 0,
      input.indexable ? 1 : 0,
      now,
    );
    db.prepare("DELETE FROM profile_links").run();
    const toVerify: number[] = [];
    input.links.forEach((l, position) => {
      const kept = current.links.find((old) => old.url === l.url);
      db.prepare(
        "INSERT INTO profile_links (position, label, url, verified_at, checked_at) VALUES (?, ?, ?, ?, ?)",
      ).run(position, l.label, l.url, kept?.verifiedAt ?? null, kept?.checkedAt ?? null);
      if (!kept) toVerify.push(position);
    });
    db.exec("COMMIT");
    return { toVerify };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function recordVerification(db: DatabaseSync, position: number, url: string, verified: boolean, now: number): void {
  db.prepare("UPDATE profile_links SET verified_at = ?, checked_at = ? WHERE position = ? AND url = ?").run(
    verified ? now : null,
    now,
    position,
    url,
  );
}

/** Bio as HTML: plain text only, paragraphs on blank lines and <br> on single line breaks. */
export function bioToHtml(bio: string): string {
  return bio
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export type ProfileImageKind = "avatar" | "header";
const IMAGE_SIZES: Record<ProfileImageKind, { width: number; height: number }> = {
  avatar: { width: 400, height: 400 },
  header: { width: 1500, height: 500 },
};

export class ProfileImageError extends Error {}

/** Crops to the exact size, strips all metadata, stores as a content-hashed JPEG and returns its file name. */
export async function storeProfileImage(store: MediaStore, kind: ProfileImageKind, data: Buffer): Promise<string> {
  if (data.length > MAX_IMAGE_BYTES) throw new ProfileImageError("The image is larger than 10 MB.");
  let format: string | undefined;
  try {
    format = (await sharp(data, { limitInputPixels: 100_000_000 }).metadata()).format;
  } catch {
    throw new ProfileImageError("The file is not a readable image.");
  }
  if (format !== "jpeg" && format !== "png" && format !== "webp") {
    throw new ProfileImageError("Profile images must be JPEG, PNG or WebP.");
  }
  const size = IMAGE_SIZES[kind];
  const jpeg = await sharp(data, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: size.width, height: size.height, fit: "cover" })
    .toColourspace("srgb")
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  const name = `${createHash("sha256").update(jpeg).digest("hex").slice(0, 32)}.jpg`;
  await store.putDerivative(name, jpeg);
  return name;
}

/** Removes a derivative file once neither a photo nor the profile uses it any more. */
export async function releaseDerivative(db: DatabaseSync, store: MediaStore, name: string | null): Promise<void> {
  if (!name) return;
  const used =
    db.prepare("SELECT 1 FROM photos WHERE ? IN (thumb_jpeg, thumb_webp, display_jpeg, display_webp) LIMIT 1").get(name) ||
    db.prepare("SELECT 1 FROM profile WHERE avatar = ? OR header = ? LIMIT 1").get(name, name);
  if (!used) await store.deleteDerivative(name);
}
