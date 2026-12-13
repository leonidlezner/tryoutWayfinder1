import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { makeImage, makeTruncatedJpeg } from "./harness/images.js";

interface PostJson {
  id: string;
  caption: string;
  altText: string;
  decorative: boolean;
  visibility: "public" | "unlisted";
  postedAt: string;
  tags: string[];
}
interface PhotoJson {
  id: string;
  filename: string;
  state: "processing" | "ready" | "failed";
  post: PostJson | null;
  derivatives: null | { thumb: { jpeg: string }; display: { jpeg: string; webp: string } };
}

let site: TestSite;
let admin: Browser;

const photos = async () => (await admin.getJson<{ photos: PhotoJson[] }>("/admin/photos")).photos;
const photo = async (id: string) => (await photos()).find((p) => p.id === id)!;

async function waitReady(ids: string[]): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const all = await photos();
    const mine = all.filter((p) => ids.includes(p.id));
    if (mine.length === ids.length && mine.every((p) => p.state !== "processing")) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("not settled");
}

async function upload(name: string, data?: Buffer): Promise<string> {
  const res = await admin.upload([{ name, data: data ?? (await makeImage({ exif: true })) }], {
    json: true,
    allowDuplicates: true,
  });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  await waitReady([id]);
  return id;
}

const postPath = (id: string) => `/admin/photos/${id}/post`;
const publish = (id: string, form: Record<string, string>) => admin.postWithCsrf(postPath(id), form, postPath(id));

async function stream(query = ""): Promise<string> {
  return (await site.fetch("/" + query)).text();
}

beforeAll(async () => {
  site = await startTestSite({ pageSize: 2 });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
});
afterAll(async () => {
  await site.stop();
});

describe("composer rules", () => {
  it("requires a signed-in owner", async () => {
    const id = await upload("anon.jpg");
    const anon = new Browser(site);
    expect((await anon.get(postPath(id))).status).toBe(302);
    expect((await anon.post(postPath(id), { caption: "x", alt_text: "y", visibility: "public" })).status).toBe(403);
    expect((await photo(id)).post).toBeNull();
  });

  it("shows the composer for a Ready photo", async () => {
    const id = await upload("compose.jpg");
    const res = await admin.get(postPath(id));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('name="caption"');
    expect(html).toContain('name="alt_text"');
    expect(html).toContain('name="decorative"');
    expect(html).toContain('name="visibility"');
  });

  it("refuses to post without alt text unless marked decorative", async () => {
    const id = await upload("alt.jpg");
    const missing = await publish(id, { caption: "No alt", alt_text: "   ", visibility: "public" });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toMatch(/alt text/i);
    expect((await photo(id)).post).toBeNull();

    const decorative = await publish(id, { caption: "Decorative", alt_text: "", decorative: "on", visibility: "public" });
    expect(decorative.status).toBe(302);
    const post = (await photo(id)).post!;
    expect(post.decorative).toBe(true);
    expect(post.altText).toBe("");
    const page = await (await site.fetch(`/photos/${id}`)).text();
    expect(page).toMatch(/<img[^>]*alt=""/);
  });

  it("validates lengths and visibility", async () => {
    const id = await upload("limits.jpg");
    expect((await publish(id, { caption: "x", alt_text: "a".repeat(1001), visibility: "public" })).status).toBe(400);
    expect((await publish(id, { caption: "x".repeat(2001), alt_text: "ok", visibility: "public" })).status).toBe(400);
    expect((await publish(id, { caption: "x", alt_text: "ok", visibility: "followers" })).status).toBe(400);
    expect((await photo(id)).post).toBeNull();
  });

  it("only allows posting Ready photos", async () => {
    const res = await admin.upload([{ name: "broken.jpg", data: await makeTruncatedJpeg() }], { json: true });
    const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
    await waitReady([id]);
    expect((await photo(id)).state).toBe("failed");
    const attempt = await admin.post(postPath(id), { _csrf: await admin.csrfToken(), caption: "x", alt_text: "y", visibility: "public" });
    expect(attempt.status).toBe(409);
    expect((await photo(id)).post).toBeNull();
  });

  it("rejects posts without a CSRF token", async () => {
    const id = await upload("csrf.jpg");
    const res = await admin.post(postPath(id), { caption: "x", alt_text: "y", visibility: "public" });
    expect(res.status).toBe(403);
    expect((await photo(id)).post).toBeNull();
  });
});

describe("tags", () => {
  it("parses hashtags case-insensitively, ignoring numbers-only and mid-word hashes", async () => {
    const id = await upload("tags.jpg");
    await publish(id, {
      caption: "Evening #Sunset and #sunset again, #Golden_Hour, #123, #日本 but end#nottag and C#",
      alt_text: "Sunset",
      visibility: "public",
    });
    expect((await photo(id)).post!.tags).toEqual(["sunset", "golden_hour", "日本"]);
  });

  it("re-parses tags when the caption is edited", async () => {
    const id = await upload("tags2.jpg");
    await publish(id, { caption: "first #One", alt_text: "a", visibility: "public" });
    expect((await photo(id)).post!.tags).toEqual(["one"]);
    await publish(id, { caption: "now #Two #three", alt_text: "a", visibility: "public" });
    expect((await photo(id)).post!.tags).toEqual(["two", "three"]);
  });
});

describe("public Stream and Photo page", () => {
  it("lists Public posts newest first, hides Unlisted ones, and works without JavaScript", async () => {
    const a = await upload("a.jpg");
    const b = await upload("b.jpg");
    const c = await upload("c.jpg");
    await publish(a, { caption: "first-post", alt_text: "alt A", visibility: "public" });
    await publish(b, { caption: "hidden-post", alt_text: "alt B", visibility: "unlisted" });
    await publish(c, { caption: "latest-post", alt_text: "alt C", visibility: "public" });

    const res = await site.fetch("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toMatch(/<script(?![^>]*application\/ld\+json)/i); // no code; the JSON-LD data block is not code
    expect(html).not.toMatch(/ style=/i);
    const posOfC = html.indexOf(`/photos/${c}`);
    const posOfA = html.indexOf(`/photos/${a}`);
    expect(posOfC).toBeGreaterThan(-1);
    expect(posOfA).toBeGreaterThan(posOfC);
    expect(html).not.toContain(`/photos/${b}`);
    expect(html).toContain('alt="alt C"');
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("serves the Photo page with caption, camera details, and the large image", async () => {
    const id = await upload("page.jpg");
    await publish(id, { caption: "Harbour at dawn #Harbour", alt_text: "Boats in a harbour", visibility: "public" });
    const res = await site.fetch(`/photos/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    const html = await res.text();
    expect(html).toContain("Harbour at dawn #Harbour");
    expect(html).toContain('alt="Boats in a harbour"');
    for (const detail of ["ACME X1", "50mm Test", "1/250s", "f/2.8", "400", "50mm", "1 June 2025"]) {
      expect(html).toContain(detail);
    }
    expect(html).not.toMatch(/gps|latitude|longitude/i);
    const derivatives = (await photo(id)).derivatives!;
    expect(html).toContain(derivatives.display.jpeg);
    expect(html).toContain(derivatives.display.webp);
    expect(html).not.toMatch(/<script(?![^>]*application\/ld\+json)/i); // no code; the JSON-LD data block is not code
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("escapes captions so they cannot inject markup", async () => {
    const id = await upload("xss.jpg");
    await publish(id, { caption: `<script>alert(1)</script> "quoted" & <b>bold</b>`, alt_text: `"><img src=x>`, visibility: "public" });
    const html = await (await site.fetch(`/photos/${id}`)).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).not.toContain('alt=""><img');
    expect(html).toContain("&#60;script&#62;");
  });

  it("serves Unlisted posts by direct link only, marked noindex", async () => {
    const id = await upload("unlisted.jpg");
    await publish(id, { caption: "quiet one", alt_text: "alt", visibility: "unlisted" });
    const res = await site.fetch(`/photos/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(await res.text()).toContain('name="robots" content="noindex');
    expect(await stream()).not.toContain(id);
  });

  it("does not expose photos that have no Post", async () => {
    const id = await upload("private.jpg");
    expect((await site.fetch(`/photos/${id}`)).status).toBe(404);
    expect((await site.fetch(`/photos/not-a-real-id`)).status).toBe(404);
  });

  it("paginates the Stream with plain numbered links", async () => {
    const all = (await photos()).filter((p) => p.post?.visibility === "public").length;
    const pages = Math.ceil(all / 2);
    expect(pages).toBeGreaterThanOrEqual(3);
    const first = await stream();
    expect(first).toContain('href="/?page=2"');
    expect(first).not.toContain('href="/?page=0"');
    const last = await stream(`?page=${pages}`);
    expect(last).not.toContain(`href="/?page=${pages + 1}"`);
    expect((await site.fetch(`/?page=${pages + 1}`)).status).toBe(404);
    expect((await site.fetch(`/?page=abc`)).status).toBe(404);
    expect((await site.fetch(`/?page=0`)).status).toBe(404);
  });
});

describe("editing", () => {
  it("changes caption, alt text and visibility without moving the post in the Stream", async () => {
    const id = await upload("edit.jpg");
    await publish(id, { caption: "before", alt_text: "alt before", visibility: "public" });
    const before = (await photo(id)).post!;
    await publish(id, { caption: "after #edited", alt_text: "alt after", visibility: "public" });
    const after = (await photo(id)).post!;
    expect(after.id).toBe(before.id);
    expect(after.postedAt).toBe(before.postedAt);
    expect(after.caption).toBe("after #edited");
    const html = await (await site.fetch(`/photos/${id}`)).text();
    expect(html).toContain("after #edited");
    expect(html).toContain('alt="alt after"');

    await publish(id, { caption: "after #edited", alt_text: "alt after", visibility: "unlisted" });
    expect(await stream()).not.toContain(id);
    expect((await site.fetch(`/photos/${id}`)).status).toBe(200);
  });
});

describe("deleting", () => {
  it("deleting a Post keeps the Photo in the Library", async () => {
    const id = await upload("delpost.jpg");
    await publish(id, { caption: "to remove", alt_text: "alt", visibility: "public" });
    expect((await site.fetch(`/photos/${id}`)).status).toBe(200);
    const res = await admin.postWithCsrf(`${postPath(id)}/delete`, {}, postPath(id));
    expect(res.status).toBe(302);
    const p = await photo(id);
    expect(p).toBeTruthy();
    expect(p.state).toBe("ready");
    expect(p.post).toBeNull();
    expect((await site.fetch(`/photos/${id}`)).status).toBe(404);
    expect(await stream()).not.toContain(id);
  });

  it("re-posting after deleting a Post gives the Post a new identity", async () => {
    const id = await upload("repost.jpg");
    await publish(id, { caption: "one", alt_text: "alt", visibility: "public" });
    const first = (await photo(id)).post!.id;
    await admin.postWithCsrf(`${postPath(id)}/delete`, {}, postPath(id));
    await publish(id, { caption: "two", alt_text: "alt", visibility: "public" });
    expect((await photo(id)).post!.id).not.toBe(first);
  });

  it("asks for confirmation before deleting a Photo and explains the consequences", async () => {
    const id = await upload("confirm.jpg");
    await publish(id, { caption: "doomed", alt_text: "alt", visibility: "public" });
    const page = await (await admin.get(`/admin/photos/${id}/delete`)).text();
    expect(page).toMatch(/permanently/i);
    expect(page).toMatch(/post/i);
    // A bare POST without the confirmation value does nothing.
    const bare = await admin.postWithCsrf(`/admin/photos/${id}/delete`, {}, `/admin/photos/${id}/delete`);
    expect(bare.status).toBe(400);
    expect(await photo(id)).toBeTruthy();
  });

  it("deleting a Photo removes its Post, files and URLs, and the old URL says Gone", async () => {
    const data = await makeImage({ width: 500, height: 400 });
    const id = await upload("goner.jpg", data);
    await publish(id, { caption: "bye", alt_text: "alt", visibility: "public" });
    const derivatives = (await photo(id)).derivatives!;
    const originalsBefore = readdirSync(join(site.dataDir, "originals"));
    expect(originalsBefore).toContain(id);

    const res = await admin.postWithCsrf(`/admin/photos/${id}/delete`, { confirm: "delete" }, `/admin/photos/${id}/delete`);
    expect(res.status).toBe(302);
    expect((await photos()).find((p) => p.id === id)).toBeUndefined();
    expect((await site.fetch(`/photos/${id}`)).status).toBe(410);
    expect(await stream()).not.toContain(id);
    expect((await site.fetch(derivatives.display.jpeg)).status).toBe(404);
    expect((await site.fetch(derivatives.thumb.jpeg)).status).toBe(404);
    expect(existsSync(join(site.dataDir, "originals", id))).toBe(false);
  });

  it("keeps derivative files that another Photo still uses", async () => {
    const data = await makeImage({ width: 640, height: 480 });
    const one = await upload("twin1.jpg", data);
    const two = await upload("twin2.jpg", data);
    const shared = (await photo(two)).derivatives!.display.jpeg;
    expect((await photo(one)).derivatives!.display.jpeg).toBe(shared);
    await admin.postWithCsrf(`/admin/photos/${one}/delete`, { confirm: "delete" }, `/admin/photos/${one}/delete`);
    expect((await site.fetch(shared)).status).toBe(200);
  });
});

describe("Library", () => {
  it("shows post status and actions per photo", async () => {
    const id = await upload("library.jpg");
    await publish(id, { caption: "x", alt_text: "alt", visibility: "unlisted" });
    const html = await (await admin.get("/admin")).text();
    expect(html).toContain(`/admin/photos/${id}/post`);
    expect(html).toContain(`/admin/photos/${id}/delete`);
    expect(html).toMatch(/Unlisted/);
  });
});
