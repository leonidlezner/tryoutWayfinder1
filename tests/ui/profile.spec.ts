import { makeImage } from "../harness/images.js";
import { expect, signIn, test, trackErrors, visitor, withSite } from "./helpers.js";

const holder = withSite();

test("the owner fills in the profile and it appears on the public profile page, with a verified link", async ({ page, browser }) => {
  const { site } = holder;
  site.remote.respondWith("/about", 200, '<html><a rel="me" href="https://photos.test/users/ansel">my photos</a></html>', "text/html");
  site.remote.respondWith("/other", 200, "<html><p>no link back here</p></html>", "text/html");
  await signIn(page, site);
  await page.getByRole("link", { name: "Profile" }).click();
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
  await expect(page.getByText("@ansel@photos.test").first()).toBeVisible();

  await page.getByLabel("Display name").fill("Ansel Adams-Ish");
  await page.locator('textarea[name="bio"]').fill("Photographs of quiet places.\n\nSecond paragraph <b>not bold</b>.");
  await page.locator('input[name="avatar"]').setInputFiles({ name: "me.png", mimeType: "image/png", buffer: await makeImage({ width: 900, height: 600, format: "png" }) });
  await page.locator('input[name="header"]').setInputFiles({ name: "banner.jpg", mimeType: "image/jpeg", buffer: await makeImage({ width: 3000, height: 900 }) });
  await page.locator('input[name="link1_label"]').fill("Home");
  await page.locator('input[name="link1_url"]').fill(`${site.remote.origin}/about`);
  await page.locator('input[name="link2_label"]').fill("Elsewhere");
  await page.locator('input[name="link2_url"]').fill(`${site.remote.origin}/other`);
  await page.getByRole("button", { name: "Save profile" }).click();

  // The links are checked in the background; "Check links again" is there for impatient owners.
  await expect(async () => {
    await page.goto(site.baseUrl + "/admin/profile");
    await expect(page.locator(".link-row").nth(0)).toContainText("Verified", { timeout: 1000 });
    await expect(page.locator(".link-row").nth(1)).toContainText("Not verified", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.locator('input[name="display_name"]')).toHaveValue("Ansel Adams-Ish");
  await expect(page.locator(".profile-img.avatar")).toBeVisible();

  const { page: guest, context } = await visitor(browser, { javaScript: false });
  const errors = trackErrors(guest);
  await guest.goto(site.baseUrl + "/users/ansel");
  await expect(guest.getByRole("heading", { name: "Ansel Adams-Ish" })).toBeVisible();
  await expect(guest.getByText("@ansel@photos.test").first()).toBeVisible();
  await expect(guest.getByText("Second paragraph <b>not bold</b>.")).toBeVisible(); // shown as text, never as markup
  await expect(guest.locator("a[rel~=me]").first()).toHaveAttribute("href", `${site.remote.origin}/about`);
  await expect(guest.getByText("Verified")).toHaveCount(1);
  for (const img of await guest.locator("img.avatar, img.banner").all()) {
    expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  }
  await expect(guest.locator('link[rel="alternate"][type="application/activity+json"]')).toHaveAttribute("href", "https://photos.test/users/ansel");
  await expect(guest.getByRole("link", { name: "@ansel@photos.test" })).toBeVisible(); // the handle in the site header
  expect(errors).toEqual([]);
  await context.close();
});

test("invalid profile input is explained and nothing is lost", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/profile");
  await page.getByLabel("Display name").fill("Kept name");
  await page.locator('input[name="link3_label"]').fill("Bad");
  await page.locator('input[name="link3_url"]').fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("alert")).toContainText("must be a web address starting with https:// or http://");
  await expect(page.getByLabel("Display name")).toHaveValue("Kept name");
  await expect(page.locator('input[name="link3_url"]')).toHaveValue("javascript:alert(1)");

  await page.locator('input[name="link3_url"]').fill("");
  await page.locator('input[name="link3_label"]').fill("");
  await page.locator('input[name="avatar"]').setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("alert")).toContainText("not a readable image");
});
