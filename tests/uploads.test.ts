import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, DAY, startTestSite, type TestSite } from "./harness/app.js";
import { inspect, makeImage, makeTruncatedJpeg } from "./harness/images.js";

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
interface UploadResults {
  results: { filename: string; status: "accepted" | "rejected"; photoId?: string; reason?: string }[];
}

let site: TestSite;
let admin: Browser;

const listPhotos = async () => (await admin.getJson<{ photos: PhotoJson[] }>("/admin/photos")).photos;

async function waitForSettled(ids: string[]): Promise<PhotoJson[]> {
  for (let i = 0; i < 100; i++) {
    const photos = (await listPhotos()).filter((p) => ids.includes(p.id));
    if (photos.length === ids.length && photos.every((p) => p.state !== "processing")) return photos;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("photos did not settle");
}

async function uploadOne(data: Buffer, name = "shot.jpg"): Promise<PhotoJson> {
  const res = await admin.upload([{ name, data }], { json: true });
  const body = (await res.json()) as UploadResults;
  const id = body.results[0]!.photoId!;
  return (await waitForSettled([id]))[0]!;
}

const fetchDerivative = async (url: string) => {
  const res = await site.fetch(url);
  return { res, data: Buffer.from(await res.arrayBuffer()) };
};

beforeAll(async () => {
  site = await startTestSite();
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
});
afterAll(async () => {
  await site.stop();
});

describe("upload access", () => {
  it("requires a signed-in owner", async () => {
    const anon = new Browser(site);
    expect((await anon.get("/admin/photos")).status).toBe(302);
    const res = await site.fetch("/admin/photos", {
      method: "POST",
      headers: { origin: site.baseUrl },
      body: new FormData(),
    });
    expect(res.status).toBe(403);
  });

  it("rejects an upload without a valid CSRF token", async () => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(await makeImage())]), "a.jpg");
    const res = await site.fetch("/admin/photos", {
      method: "POST",
      headers: { cookie: admin.cookieHeader, origin: site.baseUrl },
      body: form,
    });
    expect(res.status).toBe(403);
    expect((await listPhotos()).filter((p) => p.filename === "a.jpg")).toHaveLength(0);
  });
});

describe("bulk upload with per-file results", () => {
  it("accepts valid files, rejects the rest, and reports each file", async () => {
    const res = await admin.upload(
      [
        { name: "one.jpg", data: await makeImage() },
        { name: "notes.jpg", data: Buffer.from("this is not an image at all") },
        { name: "two.png", data: await makeImage({ format: "png" }) },
        { name: "three.webp", data: await makeImage({ format: "webp" }) },
        { name: "empty.jpg", data: Buffer.alloc(0) },
      ],
      { json: true },
    );
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as UploadResults;
    expect(results.map((r) => [r.filename, r.status])).toEqual([
      ["one.jpg", "accepted"],
      ["notes.jpg", "rejected"],
      ["two.png", "accepted"],
      ["three.webp", "accepted"],
      ["empty.jpg", "rejected"],
    ]);
    expect(results.find((r) => r.filename === "notes.jpg")!.reason).toMatch(/not a readable image/i);
    const ids = results.filter((r) => r.status === "accepted").map((r) => r.photoId!);
    const settled = await waitForSettled(ids);
    expect(settled.map((p) => p.state)).toEqual(["ready", "ready", "ready"]);
    // Rejected files never become Photos.
    const names = (await listPhotos()).map((p) => p.filename);
    expect(names).not.toContain("notes.jpg");
    expect(names).not.toContain("empty.jpg");
  });

  it("rejects formats that are readable but not accepted yet", async () => {
    const gif = await (await import("sharp")).default({
      create: { width: 10, height: 10, channels: 3, background: "red" },
    })
      .gif()
      .toBuffer();
    const res = await admin.upload([{ name: "anim.gif", data: gif }], { json: true });
    const { results } = (await res.json()) as UploadResults;
    expect(results[0]!.status).toBe("rejected");
    expect(results[0]!.reason).toMatch(/JPEG, PNG, WebP/);
  });

  it("returns an HTML summary for normal browser uploads", async () => {
    const res = await admin.upload([{ name: "browser.jpg", data: await makeImage() }]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("browser.jpg");
  });
});

describe("derivatives", () => {
  it("makes thumbnail and display versions in JPEG and WebP without enlarging", async () => {
    const photo = await uploadOne(await makeImage({ width: 3000, height: 2000 }), "big.jpg");
    expect(photo.state).toBe("ready");
    expect(photo.width).toBe(3000);
    expect(photo.height).toBe(2000);
    const d = photo.derivatives!;
    const thumbJ = await inspect((await fetchDerivative(d.thumb.jpeg)).data);
    const thumbW = await inspect((await fetchDerivative(d.thumb.webp)).data);
    const dispJ = await inspect((await fetchDerivative(d.display.jpeg)).data);
    const dispW = await inspect((await fetchDerivative(d.display.webp)).data);
    expect([thumbJ.format, thumbW.format, dispJ.format, dispW.format]).toEqual(["jpeg", "webp", "jpeg", "webp"]);
    expect([thumbJ.width, thumbJ.height]).toEqual([400, 267]);
    expect([dispJ.width, dispJ.height]).toEqual([2048, 1365]);
    expect(d.display.width).toBe(2048);
    expect(d.display.height).toBe(1365);

    const small = await uploadOne(await makeImage({ width: 300, height: 200 }), "small.jpg");
    const smallDisp = await inspect((await fetchDerivative(small.derivatives!.display.jpeg)).data);
    expect([smallDisp.width, smallDisp.height]).toEqual([300, 200]);
  });

  it("applies EXIF orientation", async () => {
    const photo = await uploadOne(await makeImage({ width: 300, height: 200, orientation: 6 }), "rot.jpg");
    expect([photo.width, photo.height]).toEqual([200, 300]);
    const disp = await inspect((await fetchDerivative(photo.derivatives!.display.jpeg)).data);
    expect([disp.width, disp.height]).toEqual([200, 300]);
  });

  it("strips all EXIF including GPS and converts to sRGB without profiles", async () => {
    const original = await makeImage({ exif: true, icc: "p3" });
    expect((await inspect(original)).hasExif).toBe(true);
    const photo = await uploadOne(original, "exif.jpg");
    for (const url of [
      photo.derivatives!.thumb.jpeg,
      photo.derivatives!.thumb.webp,
      photo.derivatives!.display.jpeg,
      photo.derivatives!.display.webp,
    ]) {
      const { data } = await fetchDerivative(url);
      const info = await inspect(data);
      expect(info.hasExif).toBe(false);
      expect(info.hasProfile).toBe(false);
      expect(info.space).toBe("srgb");
      expect(data.includes(Buffer.from("ACME"))).toBe(false);
      expect(data.includes(Buffer.from("GPS"))).toBe(false);
    }
  });

  it("flattens transparency for the JPEG versions", async () => {
    const photo = await uploadOne(await makeImage({ format: "png", alpha: true }), "alpha.png");
    expect(photo.state).toBe("ready");
    const jpeg = await inspect((await fetchDerivative(photo.derivatives!.display.jpeg)).data);
    expect(jpeg.format).toBe("jpeg");
  });
});

describe("media URLs", () => {
  it("are content-hashed and served with immutable long caching", async () => {
    const photo = await uploadOne(await makeImage({ width: 800, height: 600 }), "cache.jpg");
    const url = photo.derivatives!.display.jpeg;
    const { res, data } = await fetchDerivative(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const hash = createHash("sha256").update(data).digest("hex").slice(0, 32);
    expect(url).toBe(`/media/${hash}.jpg`);
    const webp = await fetchDerivative(photo.derivatives!.display.webp);
    expect(webp.res.headers.get("content-type")).toBe("image/webp");
  });

  it("return 404 for unknown or malformed names", async () => {
    expect((await site.fetch("/media/" + "0".repeat(32) + ".jpg")).status).toBe(404);
    expect((await site.fetch("/media/..%2Fapp.sqlite")).status).toBe(404);
    expect((await site.fetch("/media/not-a-hash.jpg")).status).toBe(404);
  });
});

describe("originals", () => {
  it("are kept untouched on disk and never served", async () => {
    const original = await makeImage({ width: 640, height: 480, exif: true });
    const photo = await uploadOne(original, "keep.jpg");
    const originals = readdirSync(join(site.dataDir, "originals"));
    const stored = originals.map((f) => readFileSync(join(site.dataDir, "originals", f)));
    expect(stored.some((b) => b.equals(original))).toBe(true);

    const originalHash = createHash("sha256").update(original).digest("hex");
    for (const path of [
      `/originals/${photo.id}`,
      `/media/${photo.id}.jpg`,
      `/media/${originalHash.slice(0, 32)}.jpg`,
      `/admin/originals/${photo.id}`,
    ]) {
      expect((await site.fetch(path, { headers: { cookie: admin.cookieHeader } })).status).toBe(404);
    }
    const body = JSON.stringify(await listPhotos());
    expect(body).not.toContain("originals");
    expect(body).not.toContain(site.dataDir);
    for (const url of Object.values(photo.derivatives!.display)) {
      if (typeof url !== "string") continue;
      expect((await fetchDerivative(url)).data.equals(original)).toBe(false);
    }
  });
});

describe("metadata and date taken", () => {
  it("stores whitelisted EXIF fields and the date taken, but not GPS", async () => {
    const photo = await uploadOne(await makeImage({ exif: true }), "meta.jpg");
    expect(photo.metadata).toEqual({
      camera: "ACME X1",
      lens: "50mm Test",
      exposure: "1/250s",
      aperture: "f/2.8",
      iso: 400,
      focalLength: "50mm",
    });
    expect(photo.takenAt).toBe("2025-06-01T12:30:00.000Z");
    expect(JSON.stringify(photo)).not.toMatch(/gps|latitude|longitude/i);
  });

  it("falls back to the upload time when there is no EXIF date, and allows editing it", async () => {
    site.clock.advance(DAY);
    const uploadedAt = new Date(site.clock.now()).toISOString();
    const photo = await uploadOne(await makeImage(), "nodate.jpg");
    expect(photo.takenAt.slice(0, 13)).toBe(uploadedAt.slice(0, 13));
    expect(photo.metadata).toEqual({});

    const res = await admin.postWithCsrf("/admin/photos/" + photo.id + "/taken-at", {
      taken_at: "2024-01-02T03:04",
    });
    expect(res.status).toBe(302);
    const edited = (await listPhotos()).find((p) => p.id === photo.id)!;
    expect(edited.takenAt).toBe("2024-01-02T03:04:00.000Z");

    const bad = await admin.postWithCsrf("/admin/photos/" + photo.id + "/taken-at", {
      taken_at: "yesterday-ish",
    });
    expect(bad.status).toBe(400);
    expect((await listPhotos()).find((p) => p.id === photo.id)!.takenAt).toBe("2024-01-02T03:04:00.000Z");
  });
});

describe("states in the Library", () => {
  it("shows Failed with a message when processing cannot decode the file", async () => {
    const res = await admin.upload([{ name: "broken.jpg", data: await makeTruncatedJpeg() }], { json: true });
    const { results } = (await res.json()) as UploadResults;
    expect(results[0]!.status).toBe("accepted");
    const [photo] = await waitForSettled([results[0]!.photoId!]);
    expect(photo!.state).toBe("failed");
    expect(photo!.error).toBeTruthy();
    expect(photo!.derivatives).toBeNull();
    const html = await (await admin.get("/admin")).text();
    expect(html).toContain("broken.jpg");
    expect(html).toContain("Failed");
  });

  it("lists Photos with their state and thumbnails on the admin Library page", async () => {
    const photo = await uploadOne(await makeImage(), "listed.jpg");
    const html = await (await admin.get("/admin")).text();
    expect(html).toContain("listed.jpg");
    expect(html).toContain("Ready");
    expect(html).toContain(photo.derivatives!.thumb.jpeg);
    expect(html).toContain('enctype="multipart/form-data"');
  });

  it("reports Processing before the work finishes", async () => {
    const res = await admin.upload(
      [{ name: "queued.jpg", data: await makeImage({ width: 4000, height: 3000 }) }],
      { json: true },
    );
    const id = ((await res.json()) as UploadResults).results[0]!.photoId!;
    const first = (await listPhotos()).find((p) => p.id === id)!;
    expect(["processing", "ready"]).toContain(first.state);
    expect((await waitForSettled([id]))[0]!.state).toBe("ready");
  });
});
