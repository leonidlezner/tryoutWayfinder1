import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { makeImage } from "./harness/images.js";

let site: TestSite;
let admin: Browser;
let photoId = "";

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  await admin.login();
  const res = await admin.upload([{ name: "a.jpg", data: await makeImage() }], { json: true, allowDuplicates: true });
  photoId = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption: "c #t", alt_text: "alt", visibility: "public" }, path);
});
afterAll(async () => site.stop());

const PUBLIC_PAGES = ["/", "/albums", () => `/photos/${photoId}`, "/tags/t", "/users/ansel", "/albums/none"];
const ADMIN_PAGES = ["/admin", "/admin/account", "/admin/inbox", "/admin/albums", "/admin/profile", "/admin/followers", "/admin/sessions"];

/** Every stylesheet, script or image-file reference to a static path in the page. */
const staticRefs = (html: string) =>
  [...html.matchAll(/(?:href|src)="((?:\/admin)?\/static\/[^"]+)"/g)].map((m) => m[1]!);

describe("static files carry a version, so a cached copy can never hide an update", () => {
  it("every page links its static files with a hash of their content, which the file really has", async () => {
    const seen = new Set<string>();
    for (const page of PUBLIC_PAGES) {
      const path = typeof page === "function" ? page() : page;
      const html = await (await site.fetch(path)).text();
      const refs = staticRefs(html);
      expect(refs.length, path).toBeGreaterThan(0);
      refs.forEach((r) => seen.add(r));
    }
    for (const path of ADMIN_PAGES) {
      const res = await admin.get(path);
      const refs = staticRefs(await res.text());
      expect(refs.length, path).toBeGreaterThan(0);
      refs.forEach((r) => seen.add(r));
    }
    const login = staticRefs(await (await new Browser(site).get("/admin/login")).text());
    expect(login.length).toBeGreaterThan(0);
    login.forEach((r) => seen.add(r));

    expect(seen.size).toBeGreaterThanOrEqual(2); // the public and the admin stylesheet
    for (const ref of seen) {
      const m = /^(\S+?)\?v=([0-9a-f]{10})$/.exec(ref);
      expect(m, `${ref} has no version`).not.toBeNull();
      const res = await admin.get(ref);
      expect(res.status, ref).toBe(200);
      const body = await res.text();
      expect(createHash("sha256").update(body).digest("hex").slice(0, 10), ref).toBe(m![2]);
      expect(res.headers.get("cache-control"), ref).toContain("immutable");
    }
  });

  it("the versioned public file may be kept for a year; the unversioned address is short-lived", async () => {
    const html = await (await site.fetch("/")).text();
    const ref = staticRefs(html).find((r) => r.startsWith("/static/"))!;
    expect((await site.fetch(ref)).headers.get("cache-control")).toContain("max-age=31536000");
    expect((await site.fetch(ref.split("?")[0]!)).headers.get("cache-control")).not.toContain("immutable");
    // A made-up or stale version does not get the long lifetime.
    expect((await site.fetch("/static/site.css?v=0000000000")).headers.get("cache-control")).not.toContain("immutable");
  });

  it("admin pages themselves are still never cached", async () => {
    for (const path of ["/admin", "/admin/account"]) expect((await admin.get(path)).headers.get("cache-control"), path).toBe("no-store");
  });

  it("pictures are named after their content and cached forever", async () => {
    const html = await (await site.fetch(`/photos/${photoId}`)).text();
    const media = [...html.matchAll(/\/media\/([0-9a-f]{32})\.(jpg|webp)/g)];
    expect(media.length).toBeGreaterThan(0);
    for (const m of media) {
      const res = await site.fetch(m[0]);
      expect(res.headers.get("cache-control")).toContain("immutable");
    }
  });
});
