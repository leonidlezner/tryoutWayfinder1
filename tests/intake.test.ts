import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { inspect, makeHeic, makeImage, makePngHeader, makeTruncatedJpeg } from "./harness/images.js";

interface PhotoJson {
  id: string;
  filename: string;
  state: "processing" | "ready" | "failed";
  error: string | null;
  takenAt: string;
  width: number | null;
  height: number | null;
  metadata: Record<string, unknown>;
  derivatives: null | {
    thumb: { jpeg: string; webp: string };
    display: { jpeg: string; webp: string; width: number; height: number };
  };
}
interface Result {
  filename: string;
  status: "accepted" | "rejected" | "duplicate";
  photoId?: string;
  reason?: string;
  duplicateOf?: string;
}

let site: TestSite;
let admin: Browser;

const photos = async () => (await admin.getJson<{ photos: PhotoJson[] }>("/admin/photos")).photos;

async function settle(ids: string[]): Promise<PhotoJson[]> {
  for (let i = 0; i < 150; i++) {
    const mine = (await photos()).filter((p) => ids.includes(p.id));
    if (mine.length === ids.length && mine.every((p) => p.state !== "processing")) return mine;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("did not settle");
}

async function send(
  files: { name: string; data: Buffer }[],
  opts: { allowDuplicates?: boolean } = {},
): Promise<Result[]> {
  const res = await admin.upload(files, { json: true, ...opts });
  expect(res.status).toBe(200);
  return ((await res.json()) as { results: Result[] }).results;
}

beforeAll(async () => {
  site = await startTestSite();
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
});
afterAll(async () => {
  await site.stop();
});

describe("HEIC", () => {
  it("is accepted, decoded and turned into the usual derivatives with its EXIF metadata", async () => {
    const [r] = await send([{ name: "IMG_0001.HEIC", data: makeHeic() }]);
    expect(r!.status).toBe("accepted");
    const [photo] = await settle([r!.photoId!]);
    expect(photo!.state).toBe("ready");
    expect([photo!.width, photo!.height]).toEqual([320, 240]);
    expect(photo!.metadata).toMatchObject({ camera: "ACME X1", lens: "50mm Test", exposure: "1/250s", aperture: "f/2.8", iso: 400 });
    expect(photo!.takenAt).toBe("2025-06-01T12:30:00.000Z");
    const d = photo!.derivatives!;
    for (const url of [d.thumb.jpeg, d.thumb.webp, d.display.jpeg, d.display.webp]) {
      const res = await site.fetch(url);
      expect(res.status).toBe(200);
      const info = await inspect(Buffer.from(await res.arrayBuffer()));
      expect(info.hasExif).toBe(false);
      expect(info.hasProfile).toBe(false);
      expect([info.width, info.height]).toEqual([320, 240]);
    }
  });

  it("keeps the HEIC original untouched", async () => {
    const heic = makeHeic();
    const [r] = await send([{ name: "again.heic", data: heic }], { allowDuplicates: true });
    await settle([r!.photoId!]);
    expect(readFileSync(join(site.dataDir, "originals", r!.photoId!)).equals(heic)).toBe(true);
  });

  it("fails cleanly when the file claims to be HEIC but cannot be decoded", async () => {
    const broken = Buffer.from(makeHeic());
    broken.fill(0, Math.floor(broken.length / 2)); // wreck the picture data, keep the header
    const [r] = await send([{ name: "broken.heic", data: broken }]);
    expect(r!.status).toBe("accepted");
    const [photo] = await settle([r!.photoId!]);
    expect(photo!.state).toBe("failed");
    expect(photo!.error).toBeTruthy();
  });
});

describe("limits", () => {
  it("rejects files over 50 MB with a clear message and stores nothing", async () => {
    const before = (await photos()).length;
    const [r] = await send([{ name: "huge.jpg", data: Buffer.alloc(51 * 1024 * 1024, 1) }]);
    expect(r!.status).toBe("rejected");
    expect(r!.reason).toMatch(/51(\.0)? MB/);
    expect(r!.reason).toMatch(/limit is 50 MB/);
    expect((await photos()).length).toBe(before);
  });

  it("rejects images over 100 megapixels without decoding them", async () => {
    const [r] = await send([{ name: "pano.png", data: makePngHeader(10001, 10000) }]);
    expect(r!.status).toBe("rejected");
    expect(r!.reason).toMatch(/100\.0 megapixels/);
    expect(r!.reason).toMatch(/limit is 100 megapixels/);
  });

  it("does not reject an image exactly at the pixel limit", async () => {
    const [r] = await send([{ name: "exact.png", data: makePngHeader(10000, 10000) }]);
    expect(r!.status).toBe("accepted"); // the header is fine; the fake body then fails to decode
    const [photo] = await settle([r!.photoId!]);
    expect(photo!.state).toBe("failed");
  });

  it("rejects AVIF and other readable-but-unsupported formats, listing what is accepted", async () => {
    const avif = await makeImage({ format: "avif" });
    const gif = await makeImage({ format: "gif" });
    const results = await send([
      { name: "a.avif", data: avif },
      { name: "b.gif", data: gif },
      { name: "c.jpg", data: Buffer.from("not an image") },
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(results[0]!.reason).toMatch(/JPEG, PNG, WebP, HEIC/);
    expect(results[1]!.reason).toMatch(/JPEG, PNG, WebP, HEIC/);
    expect(results[2]!.reason).toMatch(/not a readable image/i);
  });
});

describe("duplicates", () => {
  it("warns about an identical file instead of silently adding it again", async () => {
    const data = await makeImage();
    const [first] = await send([{ name: "original.jpg", data }]);
    const [second] = await send([{ name: "copy.jpg", data }]);
    expect(first!.status).toBe("accepted");
    expect(second!.status).toBe("duplicate");
    expect(second!.duplicateOf).toBe(first!.photoId);
    expect(second!.reason).toContain("original.jpg");
    expect((await photos()).filter((p) => p.filename === "copy.jpg")).toHaveLength(0);
  });

  it("catches duplicates within a single batch", async () => {
    const data = await makeImage();
    const results = await send([
      { name: "x1.jpg", data },
      { name: "x2.jpg", data },
    ]);
    expect(results.map((r) => r.status)).toEqual(["accepted", "duplicate"]);
  });

  it("lets the owner proceed anyway", async () => {
    const data = await makeImage();
    await send([{ name: "dup-a.jpg", data }]);
    const [again] = await send([{ name: "dup-b.jpg", data }], { allowDuplicates: true });
    expect(again!.status).toBe("accepted");
    const names = (await photos()).map((p) => p.filename);
    expect(names).toContain("dup-a.jpg");
    expect(names).toContain("dup-b.jpg");
  });

  it("explains duplicates in the HTML upload summary and offers the override", async () => {
    const data = await makeImage();
    await send([{ name: "html-a.jpg", data }]);
    const res = await admin.upload([{ name: "html-b.jpg", data }]);
    const html = await res.text();
    expect(html).toMatch(/html-b\.jpg[^<]*duplicate/i);
    expect(html).toContain('name="allow_duplicates"');
    expect(html).toContain(".heic");
  });
});

describe("retry and delete for Failed photos", () => {
  async function failedPhoto(name: string): Promise<string> {
    const [r] = await send([{ name, data: await makeTruncatedJpeg() }], { allowDuplicates: true });
    const [photo] = await settle([r!.photoId!]);
    expect(photo!.state).toBe("failed");
    return photo!.id;
  }

  it("retries a Failed photo and succeeds once the cause is fixed", async () => {
    const id = await failedPhoto("fixme.jpg");
    const html = await (await admin.get("/admin")).text();
    expect(html).toContain(`/admin/photos/${id}/retry`);
    // The owner fixes the underlying problem (here: the stored file is replaced by a good one).
    writeFileSync(join(site.dataDir, "originals", id), await makeImage({ width: 640, height: 480 }));
    const res = await admin.postWithCsrf(`/admin/photos/${id}/retry`);
    expect(res.status).toBe(302);
    const [photo] = await settle([id]);
    expect(photo!.state).toBe("ready");
    expect(photo!.error).toBeNull();
    expect([photo!.width, photo!.height]).toEqual([640, 480]);
    expect((await site.fetch(photo!.derivatives!.display.jpeg)).status).toBe(200);
  });

  it("goes back to Failed, with a message, when the retry fails again", async () => {
    const id = await failedPhoto("hopeless.jpg");
    expect((await admin.postWithCsrf(`/admin/photos/${id}/retry`)).status).toBe(302);
    const [photo] = await settle([id]);
    expect(photo!.state).toBe("failed");
    expect(photo!.error).toBeTruthy();
  });

  it("only retries Failed photos, and needs a CSRF token", async () => {
    const [r] = await send([{ name: "fine.jpg", data: await makeImage() }]);
    await settle([r!.photoId!]);
    expect((await admin.postWithCsrf(`/admin/photos/${r!.photoId}/retry`)).status).toBe(409);
    const id = await failedPhoto("csrf.jpg");
    expect((await admin.post(`/admin/photos/${id}/retry`, {})).status).toBe(403);
    expect((await admin.postWithCsrf(`/admin/photos/nope1234567/retry`)).status).toBe(404);
  });

  it("deletes a Failed photo", async () => {
    const id = await failedPhoto("trash.jpg");
    const html = await (await admin.get("/admin")).text();
    expect(html).toContain(`/admin/photos/${id}/delete`);
    const res = await admin.postWithCsrf(`/admin/photos/${id}/delete`, { confirm: "delete" }, `/admin/photos/${id}/delete`);
    expect(res.status).toBe(302);
    expect((await photos()).find((p) => p.id === id)).toBeUndefined();
  });
});

describe("request size cap", () => {
  it("answers 413 when a request is larger than the server accepts", async () => {
    const small = await startTestSite({ maxRequestBytes: 100_000 });
    try {
      expect(createOwner(small).status).toBe(0);
      const b = new Browser(small);
      expect((await b.login()).status).toBe(302);
      const big = await b.upload([{ name: "big.jpg", data: randomBytes(300_000) }], { json: true });
      expect(big.status).toBe(413);
      expect(((await b.getJson<{ photos: unknown[] }>("/admin/photos")).photos)).toHaveLength(0);
    } finally {
      await small.stop();
    }
  });
});
