import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { makeImage } from "./harness/images.js";

let site: TestSite;
let admin: Browser;
const ids: Record<string, string> = {};

async function post(key: string, caption: string, visibility = "public"): Promise<string> {
  const res = await admin.upload([{ name: `${key}.jpg`, data: await makeImage() }], { json: true, allowDuplicates: true });
  const photoId = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption, alt_text: "alt", visibility }, path);
  ids[key] = photoId;
  return photoId;
}
const page = async (path: string) => {
  const res = await site.fetch(path);
  return { status: res.status, type: res.headers.get("content-type") ?? "", html: await res.text(), res };
};
const order = (html: string, keys: string[]) => keys.map((k) => html.indexOf(`/photos/${ids[k]}`));

beforeAll(async () => {
  site = await startTestSite({ pageSize: 2 });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  await post("a", "First #Sunset over the bay");
  await post("b", "Second #sunset again");
  await post("c", "Third #SUNSET and #Harbour");
  await post("hidden", "Unlisted #sunset", "unlisted");
  await post("other", "Something #harbour only");
});
afterAll(async () => site.stop());

describe("tag pages", () => {
  it("list only Public Posts with the tag, newest first, paginated", async () => {
    const p1 = await page("/tags/sunset");
    expect(p1.status).toBe(200);
    const [c, b] = order(p1.html, ["c", "b"]) as [number, number];
    expect(c).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(c);
    expect(p1.html).not.toContain(`/photos/${ids.a}`);
    expect(p1.html).not.toContain(`/photos/${ids.hidden}`);
    expect(p1.html).not.toContain(`/photos/${ids.other}`);
    expect(p1.html).toContain('aria-label="Pages"');
    const p2 = await page("/tags/sunset?page=2");
    expect(p2.html).toContain(`/photos/${ids.a}`);
    expect(p2.html).not.toContain(`/photos/${ids.c}`);
    expect((await page("/tags/sunset?page=3")).status).toBe(404);
  });

  it("are case-insensitive, with the most recent casing shown", async () => {
    for (const url of ["/tags/Sunset", "/tags/SUNSET"]) {
      const r = await page(url);
      expect(r.status).toBe(200);
      expect(r.html).toContain(`/photos/${ids.c}`);
    }
    const r = await page("/tags/sunset");
    expect(r.html).toContain("<h1>#SUNSET</h1>");
    expect(r.html).toContain('<link rel="canonical" href="https://photos.test/tags/sunset">');
  });

  it("answer 404 for unknown tags and for tags used only by unlisted Posts", async () => {
    expect((await page("/tags/nothing")).status).toBe(404);
    await post("solo", "Only #quiet here", "unlisted");
    expect((await page("/tags/quiet")).status).toBe(404);
    expect((await page("/tags/quiet/feed.atom")).status).toBe(404);
  });

  it("have no index page", async () => {
    expect((await page("/tags")).status).toBe(404);
    expect((await page("/tags/")).status).toBe(404);
  });

  it("are linked from hashtags in captions on the photo page", async () => {
    const r = await page(`/photos/${ids.c}`);
    expect(r.html).toContain('<a href="/tags/sunset" rel="tag">#SUNSET</a>');
    expect(r.html).toContain('<a href="/tags/harbour" rel="tag">#Harbour</a>');
  });

  it("escape caption text on the photo page", async () => {
    await post("xss", "<script>alert(1)</script> #safe");
    const r = await page(`/photos/${ids.xss}`);
    expect(r.html).not.toContain("<script>alert(1)");
    expect(r.html).toContain("&#60;script&#62;");
  });

  it("have an Atom feed with only Public Posts, advertised on the page", async () => {
    const tag = await page("/tags/sunset");
    expect(tag.html).toContain('<link rel="alternate" type="application/atom+xml" href="/tags/sunset/feed.atom">');
    const feed = await page("/tags/sunset/feed.atom");
    expect(feed.status).toBe(200);
    expect(feed.type).toContain("application/atom+xml");
    expect(feed.html).toContain("<feed");
    expect(feed.html).toContain(`https://photos.test/photos/${ids.a}`);
    expect(feed.html).toContain(`https://photos.test/photos/${ids.c}`);
    expect(feed.html).not.toContain(ids.hidden!);
    expect(feed.html).not.toContain(ids.other!);
    expect(feed.html).toContain("#SUNSET");
  });
});
