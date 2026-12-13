import type { Page } from "@playwright/test";
import { makeImage } from "../harness/images.js";
import { apiOwner, createPost, expect, signIn, test, trackErrors, visitor, withSite } from "./helpers.js";

const holder = withSite({ pageSize: 2 });
const row = (page: Page, filename: string) => page.getByRole("row").filter({ hasText: filename });

test.describe("the owner posts a photo", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, holder.site);
  });

  test("alt text is required unless the photo is marked decorative, and the error says why", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin");
    await page.locator('input[name="files"]').setInputFiles([{ name: "needs-alt.jpg", mimeType: "image/jpeg", buffer: await makeImage() }]);
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(async () => {
      await page.goto(holder.site.baseUrl + "/admin");
      await expect(row(page, "needs-alt.jpg")).toContainText("Ready", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });

    await row(page, "needs-alt.jpg").getByRole("link", { name: "Post…" }).click();
    await expect(page.getByRole("heading", { name: "Post photo" })).toBeVisible();
    await page.locator('textarea[name="caption"]').fill("Morning light #harbour");
    await page.getByRole("button", { name: "Publish post" }).click();
    await expect(page.getByRole("alert")).toContainText("Alt text is required");
    // What was typed is still there.
    await expect(page.locator('textarea[name="caption"]')).toHaveValue("Morning light #harbour");

    await page.getByLabel("This photo is decorative and needs no alt text").check();
    await page.getByRole("button", { name: "Publish post" }).click();
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
    await expect(row(page, "needs-alt.jpg")).toContainText("Public");
  });

  test("a post can be edited and unlisted, and the Library reflects it", async ({ page }) => {
    const api = await apiOwner(holder.site);
    await createPost(api, { caption: "first wording", alt: "alt text" });
    await page.goto(holder.site.baseUrl + "/admin");
    const posted = page.getByRole("row").filter({ hasText: "Public" }).first();
    await posted.getByRole("link", { name: "Edit post" }).click();
    await expect(page.getByRole("heading", { name: "Edit post" })).toBeVisible();
    await page.locator('textarea[name="caption"]').fill("second wording");
    await page.getByLabel(/Unlisted/).check();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("row").filter({ hasText: "Unlisted" }).first()).toBeVisible();
  });
});

test.describe("a visitor with JavaScript switched off", () => {
  test("browses the Stream, opens a photo and finds its details", async ({ browser }) => {
    const api = await apiOwner(holder.site);
    const post = await createPost(api, { caption: "Harbour at dawn #harbour", alt: "Boats at anchor in a calm harbour" });
    const { page, context } = await visitor(browser, { javaScript: false });
    const errors = trackErrors(page);

    await page.goto(holder.site.baseUrl + "/");
    await expect(page).toHaveTitle(/photos\.test/);
    const tile = page.locator(`a.tile[href="/photos/${post.photoId}"]`);
    await expect(tile.getByRole("img")).toHaveAttribute("alt", "Boats at anchor in a calm harbour");
    expect(await tile.getByRole("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    await tile.click();
    await expect(page).toHaveURL(new RegExp(`/photos/${post.photoId}$`));
    await expect(page.getByText("Harbour at dawn #harbour")).toBeVisible();
    const hero = page.locator("img.hero");
    await expect(hero).toHaveAttribute("alt", "Boats at anchor in a calm harbour");
    expect(await hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const details = page.getByRole("complementary");
    await expect(details).toContainText("Camera");
    await expect(details).toContainText("ACME X1");
    await expect(details).toContainText("1 June 2025");
    await expect(details).not.toContainText(/gps|latitude|longitude/i);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("an unlisted photo is not in the Stream but opens from its link, and tells search engines to stay away", async ({ browser }) => {
    const api = await apiOwner(holder.site);
    const post = await createPost(api, { caption: "for friends only", visibility: "unlisted" });
    const { page, context } = await visitor(browser, { javaScript: false });
    await page.goto(holder.site.baseUrl + "/");
    await expect(page.locator(`a.tile[href="/photos/${post.photoId}"]`)).toHaveCount(0);
    await page.goto(holder.site.baseUrl + `/photos/${post.photoId}`);
    await expect(page.getByText("for friends only")).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await context.close();
  });

  test("the Stream is split into pages with plain Newer and Older links", async ({ browser }) => {
    const api = await apiOwner(holder.site);
    for (let i = 1; i <= 3; i++) await createPost(api, { caption: `extra ${i}` });
    const { page, context } = await visitor(browser, { javaScript: false });
    await page.goto(holder.site.baseUrl + "/");
    await expect(page.locator("a.tile")).toHaveCount(2);
    await expect(page.getByRole("link", { name: "Newer" })).toHaveCount(0);
    await page.getByRole("link", { name: "Older" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByRole("link", { name: "Newer" })).toBeVisible();
    await page.getByRole("link", { name: "Newer" }).click();
    await expect(page).toHaveURL(/\/$/);
    await context.close();
  });

  test("a deleted photo's address says it is gone, not just missing", async ({ browser, page }) => {
    const api = await apiOwner(holder.site);
    const post = await createPost(api, { caption: "short lived" });
    await signIn(page, holder.site);
    await page.goto(holder.site.baseUrl + `/admin/photos/${post.photoId}/delete`);
    await page.getByRole("button", { name: "Delete permanently" }).click();

    const { page: visitorPage, context } = await visitor(browser, { javaScript: false });
    const response = await visitorPage.goto(holder.site.baseUrl + `/photos/${post.photoId}`);
    expect(response!.status()).toBe(410);
    await expect(visitorPage.getByRole("heading", { name: "Gone" })).toBeVisible();
    await visitorPage.goto(holder.site.baseUrl + "/photos/aaaaaaaaaaaa");
    await expect(visitorPage.getByRole("heading", { name: "Not found" })).toBeVisible();
    await context.close();
  });

  test("keyboard only: Tab reaches the first photo and Enter opens it", async ({ browser }) => {
    const { page, context } = await visitor(browser, { javaScript: false });
    await page.goto(holder.site.baseUrl + "/");
    await page.keyboard.press("Tab"); // site name
    await page.keyboard.press("Tab"); // Stream
    for (let i = 0; i < 4; i++) {
      const onTile = await page.evaluate(() => document.activeElement?.classList.contains("tile") ?? false);
      if (onTile) break;
      await page.keyboard.press("Tab");
    }
    await expect(page.locator("a.tile:focus")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/photos\/[A-Za-z0-9_-]{12}$/);
    await context.close();
  });
});
