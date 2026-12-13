import { apiOwner, createPost, expect, signIn, test, withSite } from "./helpers.js";
import { makeImage } from "../harness/images.js";

const holder = withSite();
let tripId = "";

test.beforeAll(async () => {
  const api = await apiOwner(holder.site);
  const beach = await createPost(api, { caption: "Golden hour #sunset", alt: "A beach at dusk" });
  await createPost(api, { caption: "Boats #harbour", alt: "Fishing boats" });
  const res = await api.upload([{ name: "draft-only.jpg", data: await makeImage() }], { json: true, allowDuplicates: true });
  const draft = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  const created = await api.postWithCsrf("/admin/albums", { title: "Trip" }, "/admin/albums");
  tripId = created.headers.get("location")!.split("/").pop()!;
  await api.postWithCsrf(`/admin/albums/${tripId}/photos`, { photo_ids: [beach.photoId, draft].join(",") }, `/admin/albums/${tripId}`);
  for (let i = 0; i < 100; i++) {
    const photos = (await api.getJson<{ photos: { state: string }[] }>("/admin/photos")).photos;
    if (photos.every((p) => p.state !== "processing")) break;
    await new Promise((r) => setTimeout(r, 40));
  }
});

const rows = (page: import("@playwright/test").Page) => page.locator("table tbody tr");

test("the filter bar narrows the Library, filters combine, and Clear brings everything back", async ({ page }) => {
  await signIn(page, holder.site);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText("Showing 3 of 3 photos")).toBeVisible();

  await page.getByLabel("Search").fill("dusk");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByText("Showing 1 of 3 photos")).toBeVisible();
  await expect(page).toHaveURL(/q=dusk/);

  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(rows(page)).toHaveCount(3);

  await page.getByLabel("Album").selectOption({ label: "Trip" });
  await page.getByLabel("Posted").selectOption("unposted");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("draft-only.jpg");
  // The chosen values stay in the form after filtering.
  await expect(page.getByLabel("Album")).toHaveValue(tripId);
  await expect(page.getByLabel("Posted")).toHaveValue("unposted");

  await page.getByLabel("Posted").selectOption("");
  await page.getByLabel("Tag").fill("#Sunset");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByLabel("Tag")).toHaveValue("#Sunset");
});

test("nothing matching says so, the keyboard works, and the bar fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, holder.site);
  await page.getByLabel("Search").fill("zzz-nothing");
  await page.getByLabel("Search").press("Enter"); // submit from the keyboard
  await expect(page.getByText("No photos match these filters")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Clear filters" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("the state filter finds failed photos, and a filtered Library still uploads", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin?state=failed");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByLabel("State")).toHaveValue("failed");
  await expect(page.getByRole("button", { name: "Upload", exact: true })).toBeVisible();
});
