import { createHash } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { extractExif, type PhotoMetadata } from "./exif.js";
import { decodeHeic } from "./heic.js";

export type AcceptedFormat = "jpeg" | "png" | "webp" | "heic";
export const ACCEPTED_LABEL = "JPEG, PNG, WebP, HEIC";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_PIXELS = 100_000_000;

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

export type Probe =
  | { ok: true; format: AcceptedFormat; width: number; height: number }
  | { ok: false; reason: string };

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Cheap header check done at upload time, before anything is stored or decoded. */
export async function probeImage(data: Buffer): Promise<Probe> {
  if (data.length === 0) return { ok: false, reason: "The file is empty." };
  if (data.length > MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: `The file is ${megabytes(data.length)}; the limit is ${MAX_FILE_BYTES / (1024 * 1024)} MB.`,
    };
  }
  let meta: Metadata;
  try {
    meta = await sharp(data, { limitInputPixels: false }).metadata();
  } catch {
    return { ok: false, reason: "Not a readable image." };
  }
  let format: AcceptedFormat | null = null;
  if (meta.format === "jpeg" || meta.format === "png" || meta.format === "webp") format = meta.format;
  else if (meta.format === "heif" && meta.compression === "hevc") format = "heic";
  if (!format) {
    const what = meta.compression === "av1" ? "AVIF" : (meta.format ?? "this format").toUpperCase();
    return { ok: false, reason: `${what} is not supported. Accepted formats: ${ACCEPTED_LABEL}.` };
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) return { ok: false, reason: "Not a readable image." };
  if (width * height > MAX_PIXELS) {
    const mp = ((width * height) / 1_000_000).toFixed(1);
    return {
      ok: false,
      reason: `The image is ${mp} megapixels (${width}×${height}); the limit is ${MAX_PIXELS / 1_000_000} megapixels.`,
    };
  }
  return { ok: true, format, width, height };
}

const name = (data: Buffer, ext: string): Derivative["name"] =>
  `${createHash("sha256").update(data).digest("hex").slice(0, 32)}.${ext}`;

async function render(
  original: Buffer,
  edge: number,
  format: "jpeg" | "webp",
): Promise<{ data: Buffer; width: number; height: number }> {
  let pipeline = sharp(original, { limitInputPixels: MAX_PIXELS })
    .rotate() // apply EXIF orientation
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb");
  // Re-encoding without withMetadata() drops EXIF (including GPS) and ICC profiles.
  pipeline = format === "jpeg" ? pipeline.flatten({ background: "#ffffff" }).jpeg({ quality: 84, mozjpeg: true }) : pipeline.webp({ quality: 80 });
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

export async function processImage(original: Buffer): Promise<ProcessedPhoto> {
  const meta = await sharp(original, { limitInputPixels: MAX_PIXELS }).metadata();
  const isHeic = meta.format === "heif";
  // sharp cannot decode HEVC, so HEIC is decoded separately. The decoder applies the image's
  // rotation, but drops EXIF; the metadata is therefore read from the original file instead.
  const pixels = isHeic ? await decodeHeic(original) : original;
  const decoded = isHeic ? await sharp(pixels, { limitInputPixels: MAX_PIXELS }).metadata() : meta;
  if (!decoded.width || !decoded.height) throw new Error("Image has no dimensions.");
  const swapped = !isHeic && (decoded.orientation ?? 1) >= 5;
  const width = swapped ? decoded.height : decoded.width;
  const height = swapped ? decoded.width : decoded.height;
  const { metadata, takenAt } = extractExif(meta.exif);

  const thumbJ = await render(pixels, THUMB_EDGE, "jpeg");
  const thumbW = await render(pixels, THUMB_EDGE, "webp");
  const dispJ = await render(pixels, DISPLAY_EDGE, "jpeg");
  const dispW = await render(pixels, DISPLAY_EDGE, "webp");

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
