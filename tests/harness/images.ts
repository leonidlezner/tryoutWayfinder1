import sharp from "sharp";

export interface TestImageOptions {
  width?: number;
  height?: number;
  orientation?: number;
  icc?: "p3";
  exif?: boolean;
  alpha?: boolean;
  format?: "jpeg" | "png" | "webp";
}

export async function makeImage(opts: TestImageOptions = {}): Promise<Buffer> {
  const { width = 300, height = 200, format = "jpeg" } = opts;
  let img = sharp({
    create: {
      width,
      height,
      channels: opts.alpha ? 4 : 3,
      background: opts.alpha ? { r: 20, g: 120, b: 200, alpha: 0.5 } : { r: 200, g: 100, b: 50 },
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
