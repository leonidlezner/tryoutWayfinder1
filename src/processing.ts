import { createHash } from "node:crypto";
import sharp from "sharp";
import { extractExif, type PhotoMetadata } from "./exif.js";

export const ACCEPTED_FORMATS = ["jpeg", "png", "webp"] as const;
export const ACCEPTED_LABEL = "JPEG, PNG, WebP";

const THUMB_EDGE = 400;
const DISPLAY_EDGE = 2048;

export interface Derivative {
  name: string;
  data: Buffer;
}

export interface ProcessedPhoto {
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  takenAt: number | null;
  metadata: PhotoMetadata;
  thumbJpeg: Derivative;
  thumbWebp: Derivative;
  displayJpeg: Derivative;
  displayWebp: Derivative;
}

export type Probe = { ok: true; format: (typeof ACCEPTED_FORMATS)[number] } | { ok: false; reason: string };

/** Cheap header check done at upload time, before anything is stored. */
export async function probeImage(data: Buffer): Promise<Probe> {
  if (data.length === 0) return { ok: false, reason: "The file is empty." };
  let format: string | undefined;
  try {
    format = (await sharp(data).metadata()).format;
  } catch {
    return { ok: false, reason: "Not a readable image." };
  }
  if (!format || !(ACCEPTED_FORMATS as readonly string[]).includes(format)) {
    return { ok: false, reason: `Unsupported format. Accepted formats: ${ACCEPTED_LABEL}.` };
  }
  return { ok: true, format: format as (typeof ACCEPTED_FORMATS)[number] };
}

const name = (data: Buffer, ext: string): Derivative["name"] =>
  `${createHash("sha256").update(data).digest("hex").slice(0, 32)}.${ext}`;

async function render(
  original: Buffer,
  edge: number,
  format: "jpeg" | "webp",
): Promise<{ data: Buffer; width: number; height: number }> {
  let pipeline = sharp(original)
    .rotate() // apply EXIF orientation
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb");
  // Re-encoding without withMetadata() drops EXIF (including GPS) and ICC profiles.
  pipeline = format === "jpeg" ? pipeline.flatten({ background: "#ffffff" }).jpeg({ quality: 84, mozjpeg: true }) : pipeline.webp({ quality: 80 });
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

export async function processImage(original: Buffer): Promise<ProcessedPhoto> {
  const meta = await sharp(original).metadata();
  if (!meta.width || !meta.height) throw new Error("Image has no dimensions.");
  const swapped = (meta.orientation ?? 1) >= 5;
  const width = swapped ? meta.height : meta.width;
  const height = swapped ? meta.width : meta.height;
  const { metadata, takenAt } = extractExif(meta.exif);

  const thumbJ = await render(original, THUMB_EDGE, "jpeg");
  const thumbW = await render(original, THUMB_EDGE, "webp");
  const dispJ = await render(original, DISPLAY_EDGE, "jpeg");
  const dispW = await render(original, DISPLAY_EDGE, "webp");

  return {
    width,
    height,
    displayWidth: dispJ.width,
    displayHeight: dispJ.height,
    takenAt,
    metadata,
    thumbJpeg: { name: name(thumbJ.data, "jpg"), data: thumbJ.data },
    thumbWebp: { name: name(thumbW.data, "webp"), data: thumbW.data },
    displayJpeg: { name: name(dispJ.data, "jpg"), data: dispJ.data },
    displayWebp: { name: name(dispW.data, "webp"), data: dispW.data },
  };
}
