import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, signIn, test, withSite } from "./helpers.js";

const holder = withSite();
const DAY = 24 * 60 * 60 * 1000;

test("the Account page says whether backups are happening, and warns when they stop", async ({ page }) => {
  const { site } = holder;
  await signIn(page, site);
  await page.goto(site.baseUrl + "/admin/account");
  const section = page.getByRole("region", { name: "Backups" });
  await expect(section).toContainText("No backup has run yet");
  await expect(section.getByRole("alert")).toHaveCount(0);

  const res = site.cli(["backup", `--to=${mkdtempSync(join(tmpdir(), "ui-backup-"))}`]);
  expect(res.status, res.stderr).toBe(0);
  await page.reload();
  await expect(section).toContainText("Last backup");
  await expect(section).not.toContainText("overdue");

  site.clock.advance(3 * DAY);
  await page.reload();
  await expect(section.getByRole("alert")).toContainText("overdue");
});

test("the backups section fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/account");
  await expect(page.getByRole("region", { name: "Backups" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
