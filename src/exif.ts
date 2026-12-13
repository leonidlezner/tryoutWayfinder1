import exifReader from "exif-reader";

export interface PhotoMetadata {
  camera?: string;
  lens?: string;
  exposure?: string;
  aperture?: string;
  iso?: number;
  focalLength?: string;
}

export interface ExtractedExif {
  metadata: PhotoMetadata;
  takenAt: number | null;
}

const trim = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

const round = (n: number, digits = 1) => String(Number(n.toFixed(digits)));

/** Reads only the whitelisted display fields. GPS and every other tag are deliberately ignored. */
export function extractExif(raw: Buffer | undefined): ExtractedExif {
  const empty: ExtractedExif = { metadata: {}, takenAt: null };
  if (!raw) return empty;
  let tags: ReturnType<typeof exifReader>;
  try {
    tags = exifReader(raw);
  } catch {
    return empty;
  }
  const image = tags.Image ?? {};
  const photo = tags.Photo ?? {};
  const metadata: PhotoMetadata = {};

  const make = trim(image.Make);
  const model = trim(image.Model);
  const camera = model && make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : (model ?? make);
  if (camera) metadata.camera = camera;

  const lens = trim(photo.LensModel);
  if (lens) metadata.lens = lens;

  const exposure = photo.ExposureTime;
  if (typeof exposure === "number" && exposure > 0) {
    metadata.exposure = exposure < 1 ? `1/${Math.round(1 / exposure)}s` : `${round(exposure)}s`;
  }
  if (typeof photo.FNumber === "number" && photo.FNumber > 0) metadata.aperture = `f/${round(photo.FNumber)}`;
  if (typeof photo.ISOSpeedRatings === "number") metadata.iso = photo.ISOSpeedRatings;
  if (typeof photo.FocalLength === "number" && photo.FocalLength > 0) {
    metadata.focalLength = `${round(photo.FocalLength, 0)}mm`;
  }

  const taken = photo.DateTimeOriginal;
  const takenAt = taken instanceof Date && !Number.isNaN(taken.getTime()) ? taken.getTime() : null;
  return { metadata, takenAt };
}
