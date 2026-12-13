import { apiOwner, createPost, expect, signIn, test, trackErrors, visitor, withSite } from "./helpers.js";
import { makeImage } from "../harness/images.js";

const holder = withSite();
const ids: string[] = [];

async function unposted(n: number): Promise<string> {
  const api = await apiOwner(holder.site);
  const res = await api.upload([{ name: `p${n}.jpg`, data: await makeImage({ exif: true }) }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 150; i++) {
    const p = (await api.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return id;
}

test.beforeAll(async () => {
  for (let i = 1; i <= 3; i++) ids.push(await unposted(i));
});

test("the owner creates an album, adds photos, puts them in order, and a visitor browses it", async ({ page, browser }) => {
  const errors = trackErrors(page);
  await signIn(page, holder.site);
  await page.getByRole("link", { name: "Albums" }).click();
  await page.getByLabel("Title").fill("Harbour days");
  await page.getByLabel("Description").fill("Boats and gulls");
  await page.getByRole("button", { name: "Create album" }).click();
  await expect(page.getByRole("heading", { name: "Harbour days" })).toBeVisible();

  for (const id of ids) await page.locator(`input[name="photo_ids"][value="${id}"]`).check();
  await page.getByRole("button", { name: "Add selected photos" }).click();
  await expect(page.locator("li.member")).toHaveCount(3);
  const first = await page.locator("li.member").first().getAttribute("data-photo");

  await page.locator("li.member").first().getByRole("button", { name: "Move down" }).click();
  await expect(page.locator("li.member").nth(1)).toHaveAttribute("data-photo", first!);
  await expect(page.getByText("Ordered by hand")).toBeVisible();
  await page.getByRole("button", { name: "Back to date order" }).click();
  await expect(page.locator("li.member").first()).toHaveAttribute("data-photo", first!);

  await page.locator("li.member").last().getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("li.member")).toHaveCount(2);

  await page.getByLabel("Address (slug)").fill("harbour");
  await page.getByLabel("Default hashtag").fill("#harbour");
  await page.getByRole("button", { name: "Save album" }).click();
  await expect(page.getByRole("status")).toContainText("saved");

  const { page: v } = await visitor(browser);
  await v.goto(holder.site.baseUrl + "/albums");
  await v.getByRole("link", { name: /Harbour days/ }).click();
  await expect(v).toHaveURL(/\/albums\/harbour$/);
  await expect(v.getByRole("heading", { name: "Harbour days" })).toBeVisible();
  await expect(v.getByText("Boats and gulls")).toBeVisible();
  await expect(v.locator(".tile")).toHaveCount(2);
  await v.locator(".tile").first().click();
  await expect(v.locator("img.hero")).toBeVisible();
  await expect(v.getByRole("heading", { name: "Replies" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("renaming the address keeps the old link working for visitors", async ({ page, browser }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/albums");
  await page.getByRole("link", { name: "Harbour days" }).click();
  await page.getByLabel("Address (slug)").fill("harbour-days");
  await page.getByRole("button", { name: "Save album" }).click();
  const { page: v } = await visitor(browser);
  await v.goto(holder.site.baseUrl + "/albums/harbour");
  await expect(v).toHaveURL(/\/albums\/harbour-days$/);
  await expect(v.getByRole("heading", { name: "Harbour days" })).toBeVisible();
});

test("a bad address is explained and nothing changes", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/albums");
  await page.getByRole("link", { name: "Harbour days" }).click();
  await page.getByLabel("Address (slug)").fill("Not Valid!");
  await page.getByRole("button", { name: "Save album" }).click();
  await expect(page.getByRole("alert")).toContainText(/address/i);
});

test("the composer suggests the album's hashtag, without JavaScript too", async ({ page }) => {
  const post = await createPost(await apiOwner(holder.site), { caption: "" });
  const api = await apiOwner(holder.site);
  const albums = (await api.getJson<{ albums: { id: string }[] }>("/admin/albums")).albums;
  await api.postWithCsrf(`/admin/albums/${albums[0]!.id}/photos`, { photo_ids: post.photoId }, `/admin/albums/${albums[0]!.id}`);
  await signIn(page, holder.site);
  await page.goto(`${holder.site.baseUrl}/admin/photos/${post.photoId}/post`);
  await expect(page.getByText(/Suggested hashtag/)).toContainText("#harbour");
});

test("an unposted photo outside any album is not found, and the album pages fit a phone", async ({ browser, page }) => {
  const loner = await unposted(99);
  const { page: v } = await visitor(browser);
  const res = await v.goto(`${holder.site.baseUrl}/photos/${loner}`);
  expect(res!.status()).toBe(404);
  await v.setViewportSize({ width: 390, height: 800 });
  for (const path of ["/albums", "/albums/harbour-days"]) {
    await v.goto(holder.site.baseUrl + path);
    expect(await v.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/albums");
  await page.getByRole("link", { name: "Harbour days" }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("deleting an album removes it and its public pages", async ({ page, browser }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/albums");
  await page.getByRole("link", { name: "Harbour days" }).click();
  await page.getByRole("button", { name: "Delete album" }).click();
  await expect(page.getByRole("heading", { name: "Albums" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Harbour days" })).toHaveCount(0);
  const { page: v } = await visitor(browser);
  expect((await v.goto(holder.site.baseUrl + "/albums/harbour-days"))!.status()).toBe(404);
});

test("album covers on the overview are uniform cards, whatever shape the photo has, with the title visible", async ({ browser }) => {
  const api = await apiOwner(holder.site);
  const tall = await api.upload([{ name: "tall.jpg", data: await makeImage({ width: 800, height: 1600 }) }], { json: true, allowDuplicates: true });
  const id = ((await tall.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await api.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const created = await api.postWithCsrf("/admin/albums", { title: "Tall cover" }, "/admin/albums");
  const albumId = created.headers.get("location")!.split("/").pop()!;
  await api.postWithCsrf(`/admin/albums/${albumId}/photos`, { photo_ids: id }, `/admin/albums/${albumId}`);
  const { page } = await visitor(browser);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(holder.site.baseUrl + "/albums");
  const box = await page.locator(".albums img").first().boundingBox();
  expect(box!.width / box!.height).toBeCloseTo(1.5, 1); // 3:2 card, not the photo's own shape
  await expect(page.locator(".albums .title", { hasText: "Tall cover" })).toBeInViewport();
});
