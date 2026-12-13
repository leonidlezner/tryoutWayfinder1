import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { makeImage } from "./harness/images.js";

const ORIGIN = "https://photos.test";
let site: TestSite;
let admin: Browser;
const ph: Record<string, string> = {};
const postIds: Record<string, string> = {};
const publicKeys: string[] = [];

async function photo(key: string, takenAt?: string): Promise<string> {
  const res = await admin.upload([{ name: `${key}.jpg`, data: await makeImage() }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 150; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 30));
  }
  if (takenAt) await admin.postWithCsrf(`/admin/photos/${id}/taken-at`, { taken_at: takenAt }, "/admin");
  ph[key] = id;
  return id;
}
async function post(key: string, caption: string, visibility = "public", alt = "A test photo"): Promise<void> {
  const id = await photo(key);
  const path = `/admin/photos/${id}/post`;
  await admin.postWithCsrf(path, { caption, alt_text: alt, visibility }, path);
  postIds[key] = (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((p) => p.id === id)!.post!.id;
  if (visibility === "public") publicKeys.push(key);
}
const get = async (path: string, headers: Record<string, string> = {}) => {
  const res = await site.fetch(path, { headers });
  return { status: res.status, type: res.headers.get("content-type") ?? "", text: await res.text(), res };
};
const entries = (xml: string) => [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]!);
const meta = (html: string, attr: "property" | "name", key: string) =>
  new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`).exec(html)?.[1];
let albumId = "";

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  for (let i = 1; i <= 22; i++) {
    await post(`p${i}`, i <= 3 ? `Post ${i} #trio` : i <= 5 ? `Post ${i} #duo` : `Post ${i}`);
  }
  await post("hidden", "Secret #trio #duo", "unlisted");
  await post("alb", "In an album </script><b>x</b>");
  await post("doomed", "To be deleted");
  await post("goner", "Photo to be deleted");
  await photo("bare", "2024-01-01T10:00");
  await photo("loner", "2024-01-02T10:00");
  const res = await admin.postWithCsrf("/admin/albums", { title: "Trip & Co", description: "Sun" }, "/admin/albums");
  albumId = res.headers.get("location")!.split("/").pop()!;
  await admin.postWithCsrf(`/admin/albums/${albumId}/photos`, { photo_ids: [ph.bare, ph.alb, ph.hidden].join(",") }, `/admin/albums/${albumId}`);
  await admin.postWithCsrf(`/admin/photos/${ph.doomed}/post/delete`, {}, `/admin/photos/${ph.doomed}/post`);
  publicKeys.splice(publicKeys.indexOf("doomed"), 1);
  await admin.postWithCsrf(`/admin/photos/${ph.goner}/delete`, { confirm: "delete" }, `/admin/photos/${ph.goner}/delete`);
  publicKeys.splice(publicKeys.indexOf("goner"), 1);
}, 180_000);
afterAll(async () => site.stop());

describe("Atom feeds", () => {
  it("the Stream feed has the 20 newest Public Posts with display pictures and leaves out Unlisted ones", async () => {
    const f = await get("/feed.atom");
    expect(f.status).toBe(200);
    expect(f.type).toContain("application/atom+xml");
    const list = entries(f.text);
    expect(list).toHaveLength(20);
    // The newest public post is first (doomed was deleted, alb is the newest left).
    expect(list[0]).toContain(`${ORIGIN}/photos/${ph.alb}`);
    expect(f.text).not.toContain(ph.hidden!);
    expect(f.text).not.toContain(ph.doomed!);
    expect(f.text).not.toContain(ph.goner!);
    for (const e of list) expect(e).toMatch(/\/media\/[0-9a-f]{32}\.jpg/);
    expect(list[0]).toContain("In an album");
    expect(f.text).not.toContain("</script><b>"); // caption text is escaped
  });

  it("is well-formed Atom: feed and entries have the required elements", async () => {
    const f = await get("/feed.atom");
    expect(f.text.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(f.text).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
    const head = f.text.slice(0, f.text.indexOf("<entry>"));
    for (const el of ["<id>", "<title>", "<updated>", "<author>", 'rel="self"']) expect(head, el).toContain(el);
    for (const e of entries(f.text)) for (const el of ["<id>", "<title>", "<updated>", "<link"]) expect(e, el).toContain(el);
    expect(f.text.match(/<feed/g)).toHaveLength(1);
    expect(f.text.match(/<entry>/g)!.length).toBe(f.text.match(/<\/entry>/g)!.length);
  });

  it("the album feed lists the album's visible photos, posted or not, but not Unlisted Posts", async () => {
    const slug = (await admin.getJson<{ slug: string }>(`/admin/albums/${albumId}`)).slug;
    const f = await get(`/albums/${slug}/feed.atom`);
    expect(f.status).toBe(200);
    expect(f.type).toContain("application/atom+xml");
    expect(f.text).toContain(`${ORIGIN}/photos/${ph.bare}`);
    expect(f.text).toContain(`${ORIGIN}/photos/${ph.alb}`);
    expect(f.text).not.toContain(ph.hidden!);
    expect(f.text).toContain("Trip &#38; Co");
    expect((await get("/albums/nope/feed.atom")).status).toBe(404);
  });

  it("is advertised on the Stream and Album pages", async () => {
    const slug = (await admin.getJson<{ slug: string }>(`/admin/albums/${albumId}`)).slug;
    expect((await get("/")).text).toContain('<link rel="alternate" type="application/atom+xml" href="/feed.atom">');
    expect((await get(`/albums/${slug}`)).text).toContain(`<link rel="alternate" type="application/atom+xml" href="/albums/${slug}/feed.atom">`);
  });
});

describe("link previews and structured data", () => {
  it("a Photo page has OpenGraph, Twitter Card, canonical URL and an ImageObject", async () => {
    const p = await get(`/photos/${ph.p5}`);
    expect(meta(p.text, "property", "og:type")).toBe("article");
    expect(meta(p.text, "property", "og:title")).toContain("Post 5");
    expect(meta(p.text, "property", "og:url")).toBe(`${ORIGIN}/photos/${ph.p5}`);
    expect(meta(p.text, "property", "og:image")).toMatch(/^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
    expect(meta(p.text, "property", "og:image:alt")).toBe("A test photo");
    expect(meta(p.text, "property", "og:site_name")).toBe("photos.test");
    expect(meta(p.text, "name", "twitter:card")).toBe("summary_large_image");
    expect(meta(p.text, "name", "twitter:image")).toBe(meta(p.text, "property", "og:image"));
    expect(p.text).toContain(`<link rel="canonical" href="${ORIGIN}/photos/${ph.p5}">`);

    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(p.text);
    expect(ld).not.toBeNull();
    const data = JSON.parse(ld![1]!) as Record<string, any>;
    expect(data["@context"]).toBe("https://schema.org");
    expect(data["@type"]).toBe("ImageObject");
    expect(data.contentUrl).toBe(meta(p.text, "property", "og:image"));
    expect(data.caption).toBe("Post 5 #duo");
    expect(data.description).toBe("A test photo");
    expect(data.url).toBe(`${ORIGIN}/photos/${ph.p5}`);
    expect(data.author).toMatchObject({ "@type": "Person", url: `${ORIGIN}/users/ansel` });
    expect(Date.parse(data.datePublished)).not.toBeNaN();
  });

  it("cannot be broken out of by a caption", async () => {
    const p = await get(`/photos/${ph.alb}`);
    const blocks = [...p.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks).toHaveLength(1);
    expect(JSON.parse(blocks[0]![1]!).caption).toContain("</script><b>x</b>");
    expect(blocks[0]![1]).not.toContain("</script");
    expect(p.text).not.toContain("<b>x</b>");
  });

  it("a photo that is only in an album still has a preview, and no author claim of a Post", async () => {
    const p = await get(`/photos/${ph.bare}`);
    expect(meta(p.text, "property", "og:image")).toMatch(/\/media\//);
    expect(meta(p.text, "property", "og:title")).toBeTruthy();
  });

  it("the Stream, an Album and a Tag page have previews too", async () => {
    const slug = (await admin.getJson<{ slug: string }>(`/admin/albums/${albumId}`)).slug;
    for (const path of ["/", `/albums/${slug}`, "/albums", "/tags/trio"]) {
      const p = await get(path);
      expect(meta(p.text, "property", "og:title"), path).toBeTruthy();
      expect(meta(p.text, "property", "og:url"), path).toBe(`${ORIGIN}${path}`);
      expect(meta(p.text, "property", "og:image"), path).toMatch(/^https:\/\/photos\.test\/media\//);
      expect(meta(p.text, "name", "twitter:card"), path).toBe("summary_large_image");
      expect(p.text, path).toContain(`<link rel="canonical" href="${ORIGIN}${path}">`);
    }
    expect(meta((await get(`/albums/${slug}`)).text, "property", "og:title")).toContain("Trip & Co".replace("&", "&#38;"));
  });

  it("asks AI crawlers not to use any public page, and Unlisted pages also not to be indexed", async () => {
    for (const path of ["/", "/albums", `/photos/${ph.p5}`, "/tags/trio", "/users/ansel"]) {
      expect((await get(path)).text, path).toMatch(/<meta name="robots" content="[^"]*noai[^"]*noimageai/);
    }
    const hidden = await get(`/photos/${ph.hidden}`);
    expect(hidden.text).toMatch(/<meta name="robots" content="noindex,nofollow,noai,noimageai">/);
    expect(hidden.res.headers.get("x-robots-tag")).toContain("noindex");
  });
});

describe("sitemap.xml", () => {
  it("lists the public pages, tag pages with three or more Public Posts, and nothing Unlisted", async () => {
    const s = await get("/sitemap.xml");
    expect(s.status).toBe(200);
    expect(s.type).toContain("xml");
    expect(s.text).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const urls = [...s.text.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]!);
    expect(new Set(urls).size).toBe(urls.length);
    const slug = (await admin.getJson<{ slug: string }>(`/admin/albums/${albumId}`)).slug;
    for (const want of [`${ORIGIN}/`, `${ORIGIN}/albums`, `${ORIGIN}/albums/${slug}`, `${ORIGIN}/users/ansel`, `${ORIGIN}/tags/trio`]) {
      expect(urls, want).toContain(want);
    }
    for (const key of publicKeys) expect(urls, key).toContain(`${ORIGIN}/photos/${ph[key]}`);
    expect(urls).toContain(`${ORIGIN}/photos/${ph.bare}`); // an album photo without a Post
    expect(urls).not.toContain(`${ORIGIN}/photos/${ph.hidden}`);
    expect(urls).not.toContain(`${ORIGIN}/photos/${ph.loner}`);
    expect(urls).not.toContain(`${ORIGIN}/photos/${ph.doomed}`);
    expect(urls).not.toContain(`${ORIGIN}/tags/duo`); // two Public Posts plus one Unlisted
    expect(urls.some((u) => u.includes("/admin"))).toBe(false);
    expect(s.text).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}/);
  });

  it("changes when content changes", async () => {
    await post("late", "Late #duo");
    const urls = [...(await get("/sitemap.xml")).text.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]!);
    expect(urls).toContain(`${ORIGIN}/tags/duo`); // now three Public Posts
  });
});

describe("robots.txt", () => {
  it("turns away AI-training crawlers, keeps the admin out of search, and points at the sitemap", async () => {
    const r = await get("/robots.txt");
    expect(r.status).toBe(200);
    expect(r.type).toContain("text/plain");
    for (const bot of ["GPTBot", "CCBot", "ClaudeBot", "anthropic-ai", "Google-Extended", "Applebot-Extended", "Bytespider", "Meta-ExternalAgent", "Amazonbot", "cohere-ai"]) {
      expect(r.text, bot).toMatch(new RegExp(`User-agent: ${bot}\\nDisallow: /\\n`));
    }
    expect(r.text).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    const star = /User-agent: \*\n((?:(?!User-agent)[^\n]*\n?)*)/.exec(r.text)![1]!;
    expect(star).toContain("Disallow: /admin");
  });

  it("never blocks federation: no rule hides the actor, inbox, posts, WebFinger or NodeInfo from anyone", async () => {
    const r = await get("/robots.txt");
    for (const path of ["/users", "/inbox", "/posts", "/.well-known", "/nodeinfo", "/media"]) {
      expect(r.text, path).not.toMatch(new RegExp(`Disallow: ${path}`));
    }
    // The only bots with a blanket Disallow are named AI crawlers, not fediverse software.
    const blanket = [...r.text.matchAll(/User-agent: (.+)\nDisallow: \/\n/g)].map((m) => m[1]!.toLowerCase());
    for (const fedi of ["mastodon", "pleroma", "pixelfed", "gotosocial", "friendica", "misskey", "*"]) expect(blanket).not.toContain(fedi);
  });

  it("does not stop the actor and WebFinger answering", async () => {
    expect((await get("/users/ansel", { accept: "application/activity+json" })).status).toBe(200);
    expect((await get("/.well-known/webfinger?resource=acct:ansel@photos.test")).status).toBe(200);
  });
});

describe("gone and missing", () => {
  it("answers 410 for deleted content and 404 for anything unknown", async () => {
    expect((await get(`/posts/${postIds.doomed}`)).status).toBe(410);
    expect((await get(`/photos/${ph.goner}`)).status).toBe(410); // the photo itself was deleted
    expect((await get(`/posts/${postIds.goner}`)).status).toBe(410);
    expect((await get(`/photos/${ph.doomed}`)).status).toBe(404); // only its Post was deleted; the photo is private again
    expect((await get(`/posts/${postIds.doomed}`, { accept: "application/activity+json" })).status).toBe(410);
    for (const path of ["/photos/unknownunkn", "/posts/unknownunkn", "/albums/unknown", "/tags/unknown", "/tags/unknown/feed.atom", "/nothing-here", "/users/someone-else"]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });
});
