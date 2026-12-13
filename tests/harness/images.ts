import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import sharp from "sharp";

export interface TestImageOptions {
  width?: number;
  height?: number;
  orientation?: number;
  icc?: "p3";
  exif?: boolean;
  alpha?: boolean;
  format?: "jpeg" | "png" | "webp" | "avif" | "gif";
  /** By default every call yields different bytes, so photos are not duplicates of each other. */
  fixed?: boolean;
}

let counter = 0;
const nextColour = () => {
  counter++;
  return { r: (counter * 53) % 256, g: (counter * 97 + 40) % 256, b: (counter * 29 + 90) % 256 };
};

export async function makeImage(opts: TestImageOptions = {}): Promise<Buffer> {
  const { width = 300, height = 200, format = "jpeg" } = opts;
  let img = sharp({
    create: {
      width,
      height,
      channels: opts.alpha ? 4 : 3,
      background: opts.alpha
        ? { r: 20, g: 120, b: 200, alpha: 0.5 }
        : opts.fixed
          ? { r: 200, g: 100, b: 50 }
          : nextColour(),
    },
  });
  if (opts.exif) {
    img = img.withExif({
      IFD0: { Make: "ACME", Model: "ACME X1" },
      IFD2: {
        DateTimeOriginal: "2025:06:01 12:30:00",
        LensModel: "50mm Test",
        ExposureTime: "1/250",
        FNumber: "28/10",
        ISOSpeedRatings: "400",
        FocalLength: "50/1",
      },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "51/1 30/1 0/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "7/1 0/1 0/1",
      },
    });
  }
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  if (opts.icc) img = img.withIccProfile(opts.icc);
  return img[format]().toBuffer();
}

export async function makeTruncatedJpeg(): Promise<Buffer> {
  const full = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .composite([{ input: { create: { width: 600, height: 400, channels: 3, background: { r: 250, g: 10, b: 10 } } } }])
    .jpeg({ quality: 95 })
    .toBuffer();
  return full.subarray(0, Math.floor(full.length * 0.4));
}

export async function inspect(data: Buffer) {
  const m = await sharp(data).metadata();
  return {
    width: m.width!,
    height: m.height!,
    format: m.format!,
    hasExif: Boolean(m.exif),
    hasProfile: Boolean(m.hasProfile),
    space: m.space,
  };
}

/** A real HEIC (HEVC) file with EXIF: camera ACME X1, 2025-06-01 12:30, 320x240. */
export function makeHeic(): Buffer {
  return readFileSync(new URL("../fixtures/sample.heic", import.meta.url));
}

/** A PNG that is only a header claiming the given size: enough to be rejected before any decoding. */
export function makePngHeader(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", Buffer.alloc(8)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
