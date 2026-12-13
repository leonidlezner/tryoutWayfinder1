import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { makeHeic, makeImage, makeTruncatedJpeg } from "../harness/images.js";
import { apiOwner, expect, signIn, test, trackErrors, withSite } from "./helpers.js";

const holder = withSite();

const row = (page: Page, filename: string) => page.getByRole("row").filter({ hasText: filename });

async function upload(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[], duplicates = false) {
  await page.goto(holder.site.baseUrl + "/admin");
  await page.locator('input[name="files"]').setInputFiles(files);
  if (duplicates) await page.getByLabel("Upload duplicates anyway").check();
  await page.getByRole("button", { name: "Upload", exact: true }).click();
}

/** The Library does not update itself; a person presses reload until the photo has been processed. */
async function waitForState(page: Page, filename: string, state: "Ready" | "Failed") {
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin");
    await expect(row(page, filename)).toContainText(state, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await signIn(page, holder.site);
});

test("uploading shows a result for every file, then the photo becomes Ready with a working thumbnail", async ({ page }) => {
  const errors = trackErrors(page);
  await upload(page, [
    { name: "harbour.jpg", mimeType: "image/jpeg", buffer: await makeImage({ exif: true }) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("these are not pixels") },
  ]);
  const results = page.getByRole("region", { name: "Upload results" });
  await expect(results).toContainText("harbour.jpg: accepted, processing");
  await expect(results).toContainText("notes.txt: rejected. Not a readable image.");
  await expect(page.getByRole("table")).not.toContainText("notes.txt");

  await waitForState(page, "harbour.jpg", "Ready");
  const thumb = row(page, "harbour.jpg").locator("img");
  await expect(thumb).toBeVisible();
  expect(await thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(errors).toEqual([]);
});

test("an identical file is skipped with an explanation, unless the owner asks for duplicates", async ({ page }) => {
  const data = await makeImage({ fixed: true });
  const file = { name: "same.jpg", mimeType: "image/jpeg", buffer: data };
  await upload(page, [file]);
  await waitForState(page, "same.jpg", "Ready");
  await upload(page, [{ ...file, name: "same-again.jpg" }]);
  await expect(page.getByRole("region", { name: "Upload results" })).toContainText(
    'same-again.jpg: skipped as a duplicate. Identical to the existing photo "same.jpg"',
  );
  await expect(row(page, "same-again.jpg")).toHaveCount(0);

  await upload(page, [{ ...file, name: "same-on-purpose.jpg" }], true);
  await expect(page.getByRole("region", { name: "Upload results" })).toContainText("same-on-purpose.jpg: accepted");
});

test("a HEIC photo from a phone is accepted and processed like any other", async ({ page }) => {
  await upload(page, [{ name: "IMG_2041.HEIC", mimeType: "image/heic", buffer: makeHeic() }]);
  await waitForState(page, "IMG_2041.HEIC", "Ready");
});

test("a photo that cannot be processed shows its error and can be retried after the cause is fixed", async ({ page }) => {
  await upload(page, [{ name: "broken.jpg", mimeType: "image/jpeg", buffer: await makeTruncatedJpeg() }]);
  await waitForState(page, "broken.jpg", "Failed");
  await expect(row(page, "broken.jpg").locator(".error")).not.toBeEmpty();

  // Put a good file where the broken one was stored, then retry.
  const api = await apiOwner(holder.site);
  const photos = (await api.getJson<{ photos: { id: string; filename: string }[] }>("/admin/photos")).photos;
  const id = photos.find((p) => p.filename === "broken.jpg")!.id;
  writeFileSync(join(holder.site.dataDir, "originals", id), await makeImage({ width: 640, height: 480 }));
  await row(page, "broken.jpg").getByRole("button", { name: "Retry" }).click();
  await waitForState(page, "broken.jpg", "Ready");
  await expect(row(page, "broken.jpg").getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("the date taken can be corrected and stays corrected", async ({ page }) => {
  await upload(page, [{ name: "undated.jpg", mimeType: "image/jpeg", buffer: await makeImage() }]);
  await waitForState(page, "undated.jpg", "Ready");
  const date = row(page, "undated.jpg").getByLabel("Date taken (UTC)");
  await date.fill("2023-04-05T06:07");
  await row(page, "undated.jpg").getByRole("button", { name: "Save" }).click();
  await expect(row(page, "undated.jpg").getByLabel("Date taken (UTC)")).toHaveValue("2023-04-05T06:07");
  await page.reload();
  await expect(row(page, "undated.jpg").getByLabel("Date taken (UTC)")).toHaveValue("2023-04-05T06:07");
});

test("deleting a photo asks first, explains what goes, and can be cancelled", async ({ page }) => {
  await upload(page, [{ name: "doomed.jpg", mimeType: "image/jpeg", buffer: await makeImage() }]);
  await waitForState(page, "doomed.jpg", "Ready");

  await row(page, "doomed.jpg").getByRole("link", { name: "Delete…" }).click();
  await expect(page.getByRole("heading", { name: "Delete photo?" })).toBeVisible();
  await expect(page.getByText("permanently deleted")).toBeVisible();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(row(page, "doomed.jpg")).toBeVisible();

  await row(page, "doomed.jpg").getByRole("link", { name: "Delete…" }).click();
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(row(page, "doomed.jpg")).toHaveCount(0);
});
