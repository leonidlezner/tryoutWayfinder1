import { expect, OWNER, ownerContext, signIn, test, withSite } from "./helpers.js";

const holder = withSite();
const NEW_PASSWORD = "amber falcon meadow 4411";

test("changing the password asks for the current one, keeps this browser signed in and signs the others out", async ({ page, browser }) => {
  const { site } = holder;
  const other = await ownerContext(browser, site);
  await signIn(page, site);
  await page.getByRole("link", { name: "Account" }).click();
  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();

  const form = page.locator("form", { has: page.getByRole("heading", { name: "Change password" }) });
  await form.getByLabel("Current password").fill("this is not the password");
  await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel("New password again").fill(NEW_PASSWORD);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toContainText("Your current password is not right.");

  await form.getByLabel("Current password").fill(OWNER.password);
  await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel("New password again").fill("something else entirely");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toContainText("not the same");

  await form.getByLabel("Current password").fill(OWNER.password);
  await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel("New password again").fill(NEW_PASSWORD);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();

  await page.goto(site.baseUrl + "/admin"); // still signed in here
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await other.page.goto(site.baseUrl + "/admin"); // signed out there
  await expect(other.page).toHaveURL(/\/admin\/login$/);
  await other.context.close();
});

test("the email address can be changed with the password, and is shown afterwards", async ({ page }) => {
  await signIn(page, holder.site, NEW_PASSWORD);
  await page.goto(holder.site.baseUrl + "/admin/account");
  await expect(page.getByText(OWNER.email)).toBeVisible();
  const form = page.locator("form", { has: page.getByRole("heading", { name: "Email address" }) });
  await form.getByLabel("New email address").fill("new-address@example.com");
  await form.getByLabel("Current password").fill("wrong wrong wrong 1");
  await form.getByRole("button", { name: "Change email address" }).click();
  await expect(page.getByRole("alert")).toContainText("Your current password is not right.");
  await form.getByLabel("New email address").fill("new-address@example.com");
  await form.getByLabel("Current password").fill(NEW_PASSWORD);
  await form.getByRole("button", { name: "Change email address" }).click();
  await expect(page.getByText("new-address@example.com")).toBeVisible();
});

test("the sessions page lists every sign-in, can end one, and can end them all", async ({ page, browser }) => {
  const { site } = holder;
  const other = await (async () => {
    const context = await browser.newContext();
    const p = await context.newPage();
    await signIn(p, site, NEW_PASSWORD);
    await expect(p.getByRole("heading", { name: "Library" })).toBeVisible();
    return { context, page: p };
  })();
  await signIn(page, site, NEW_PASSWORD);
  await page.getByRole("link", { name: "Sessions" }).click();
  await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
  await expect(page.getByText("(this session)")).toHaveCount(1);

  const revokeButtons = page.getByRole("button", { name: "Revoke" });
  const before = await revokeButtons.count();
  expect(before).toBeGreaterThanOrEqual(1);
  await revokeButtons.first().click();
  await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(before - 1);
  await expect(page.getByText("(this session)")).toHaveCount(1);

  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(page).toHaveURL(/\/admin\/login$/);
  await other.page.goto(site.baseUrl + "/admin");
  await expect(other.page).toHaveURL(/\/admin\/login$/);
  await other.context.close();
});
