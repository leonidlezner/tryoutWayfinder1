import { apiOwner, createPost, expect, test, trackErrors, visitor, withSite, type MadePost } from "./helpers.js";

const holder = withSite();
let posts: MadePost[] = [];
let unlisted: MadePost;
let albumSlug = "";

test.beforeAll(async () => {
  const api = await apiOwner(holder.site);
  for (let i = 1; i <= 3; i++) posts.push(await createPost(api, { caption: `Harbour ${i} #harbour`, alt: `Harbour view ${i}` }));
  unlisted = await createPost(api, { caption: "Hidden #harbour", visibility: "unlisted" });
  const res = await api.postWithCsrf("/admin/albums", { title: "Coast", description: "Along the coast" }, "/admin/albums");
  const id = res.headers.get("location")!.split("/").pop()!;
  await api.postWithCsrf(`/admin/albums/${id}/photos`, { photo_ids: [posts[0]!.photoId, unlisted.photoId].join(",") }, `/admin/albums/${id}`);
  albumSlug = (await api.getJson<{ slug: string }>(`/admin/albums/${id}`)).slug;
});

/** The browser's own XML parser: a parse error means a feed reader would choke too. */
async function parseXml(page: import("@playwright/test").Page, url: string) {
  const text = await (await page.request.get(url)).text();
  return page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    return {
      error: doc.querySelector("parsererror")?.textContent ?? null,
      root: doc.documentElement.localName,
      entries: doc.getElementsByTagName("entry").length,
      locs: [...doc.getElementsByTagName("loc")].map((l) => l.textContent),
      text,
    };
  }, text);
}

test("a visitor's browser finds the Stream feed from the page and it parses, without the Unlisted Post", async ({ browser }) => {
  const { page } = await visitor(browser);
  const errors = trackErrors(page);
  await page.goto(holder.site.baseUrl + "/");
  const href = await page.locator('link[rel="alternate"][type="application/atom+xml"]').getAttribute("href");
  expect(href).toBe("/feed.atom");
  const feed = await parseXml(page, holder.site.baseUrl + href!);
  expect(feed.error).toBeNull();
  expect(feed.root).toBe("feed");
  expect(feed.entries).toBe(3);
  expect(feed.text).not.toContain(unlisted.photoId);
  expect(errors).toEqual([]);
});

test("the album page offers its own feed and a link preview", async ({ browser }) => {
  const { page } = await visitor(browser);
  await page.goto(`${holder.site.baseUrl}/albums/${albumSlug}`);
  await expect(page.locator('link[rel="alternate"][type="application/atom+xml"]')).toHaveAttribute("href", `/albums/${albumSlug}/feed.atom`);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", "Coast");
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", "Along the coast");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  const feed = await parseXml(page, `${holder.site.baseUrl}/albums/${albumSlug}/feed.atom`);
  expect(feed.error).toBeNull();
  expect(feed.entries).toBe(1); // the Unlisted Post in the album stays out
});

test("a photo page carries a preview and structured data that browsers and crawlers can read", async ({ browser }) => {
  const { page } = await visitor(browser);
  const errors = trackErrors(page);
  await page.goto(`${holder.site.baseUrl}/photos/${posts[1]!.photoId}`);
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute("content", "article");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute("content", "Harbour view 2");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noai/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://photos.test/photos/${posts[1]!.photoId}`);
  const data = await page.evaluate(() => JSON.parse(document.querySelector('script[type="application/ld+json"]')!.textContent!));
  expect(data["@type"]).toBe("ImageObject");
  expect(data.caption).toBe("Harbour 2 #harbour");
  expect(data.description).toBe("Harbour view 2");
  expect(errors).toEqual([]); // the data block is not blocked or flagged by the page's security policy
});

test("the sitemap lists public pages and the robots file turns AI crawlers away, in a browser", async ({ browser }) => {
  const { page } = await visitor(browser);
  const sitemap = await parseXml(page, holder.site.baseUrl + "/sitemap.xml");
  expect(sitemap.error).toBeNull();
  expect(sitemap.root).toBe("urlset");
  expect(sitemap.locs).toContain("https://photos.test/");
  expect(sitemap.locs).toContain(`https://photos.test/albums/${albumSlug}`);
  expect(sitemap.locs).toContain("https://photos.test/tags/harbour"); // three Public Posts
  expect(sitemap.locs).not.toContain(`https://photos.test/photos/${unlisted.photoId}`);

  await page.goto(holder.site.baseUrl + "/robots.txt");
  const robots = await page.locator("body").innerText();
  expect(robots).toContain("User-agent: GPTBot");
  expect(robots).toContain("Disallow: /admin");
  expect(robots).toContain("Sitemap: https://photos.test/sitemap.xml");
  expect(robots).not.toContain("Disallow: /users");
});

test("deleted content shows a Gone page and unknown addresses show Not found", async ({ browser }) => {
  const { page } = await visitor(browser);
  const api = await apiOwner(holder.site);
  const doomed = await createPost(api, { caption: "Short-lived" });
  await api.postWithCsrf(`/admin/photos/${doomed.photoId}/delete`, { confirm: "delete" }, `/admin/photos/${doomed.photoId}/delete`);
  const gone = await page.goto(`${holder.site.baseUrl}/photos/${doomed.photoId}`);
  expect(gone!.status()).toBe(410);
  await expect(page.getByRole("heading", { name: "Gone" })).toBeVisible();
  const missing = await page.goto(`${holder.site.baseUrl}/photos/doesnotexist`);
  expect(missing!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
});
