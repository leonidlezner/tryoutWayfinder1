import { apiOwner, createPost, expect, test, visitor, withSite } from "./helpers.js";

const holder = withSite({ pageSize: 2 });
const posts: Record<string, string> = {};

test.beforeAll(async () => {
  const api = await apiOwner(holder.site);
  posts.a = (await createPost(api, { caption: "Dawn #Mist" })).photoId;
  posts.b = (await createPost(api, { caption: "Noon #mist and #sun" })).photoId;
  posts.c = (await createPost(api, { caption: "Dusk #MIST" })).photoId;
  posts.u = (await createPost(api, { caption: "Secret #mist", visibility: "unlisted" })).photoId;
});

test("a hashtag in a caption leads to its tag page, which pages through newest first", async ({ browser }) => {
  const { page } = await visitor(browser);
  await page.goto(`${holder.site.baseUrl}/photos/${posts.b}`);
  await page.getByRole("link", { name: "#mist" }).click();
  await expect(page).toHaveURL(/\/tags\/mist$/);
  await expect(page.getByRole("heading", { name: "#MIST" })).toBeVisible();
  await expect(page.locator(".tile")).toHaveCount(2);
  await expect(page.locator(`a[href="/photos/${posts.u}"]`)).toHaveCount(0);
  await expect(page.locator(`a[href="/photos/${posts.a}"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "Older" }).click();
  await expect(page).toHaveURL(/\/tags\/mist\?page=2$/);
  await expect(page.locator(`a[href="/photos/${posts.a}"]`)).toBeVisible();
  await page.locator(".tile").first().click();
  await expect(page).toHaveURL(new RegExp(`/photos/${posts.a}$`));
});

test("a tag page works without JavaScript and an unknown tag says nothing is there", async ({ browser }) => {
  const { page } = await visitor(browser, { javaScript: false });
  await page.goto(`${holder.site.baseUrl}/tags/SUN`);
  await expect(page.locator(".tile")).toHaveCount(1);
  const res = await page.goto(`${holder.site.baseUrl}/tags/nope`);
  expect(res!.status()).toBe(404);
  await expect(page.getByText("There is nothing here.")).toBeVisible();
});
