import { expect, latestResetLink, MINUTE, OWNER, signIn, test, withSite } from "./helpers.js";

const holder = withSite();
const NEW_PASSWORD = "amber falcon meadow 4411";

test.describe("signing in and out", () => {
  test("an anonymous visitor to the admin is sent to the sign-in page", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin");
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  test("a wrong password shows one plain error and keeps the owner out", async ({ page }) => {
    await signIn(page, holder.site, "definitely not the password");
    await expect(page.getByRole("alert")).toHaveText("Invalid username or password.");
    await expect(page).toHaveURL(/\/admin\/login$/);
    await page.goto(holder.site.baseUrl + "/admin");
    await expect(page).toHaveURL(/\/admin\/login$/);
  });

  test("the right password opens the Library with the three tabs, and Sign out closes it", async ({ page }) => {
    await signIn(page, holder.site);
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
    const nav = page.getByRole("navigation");
    for (const tab of ["Library", "Albums", "Inbox"]) await expect(nav.getByRole("link", { name: tab })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    await page.goto(holder.site.baseUrl + "/admin");
    await expect(page).toHaveURL(/\/admin\/login$/);
  });

  test("the admin pages load without browser errors or policy violations", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await signIn(page, holder.site);
    for (const path of ["/admin", "/admin/albums", "/admin/inbox", "/admin/replies", "/admin/blocks", "/admin/followers", "/admin/profile", "/admin/account", "/admin/sessions"]) {
      await page.goto(holder.site.baseUrl + path);
      await expect(page.getByRole("heading").first()).toBeVisible();
      // The stylesheet is applied: the page is not left in the browser's default styling.
      const family = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      expect(family).toMatch(/system-ui|sans-serif/);
    }
    expect(errors).toEqual([]);
  });
});

test.describe("password re-entry for sensitive actions", () => {
  test("a domain block asks for the password after five minutes, then carries on where it was", async ({ page }) => {
    await signIn(page, holder.site);
    holder.site.clock.advance(6 * MINUTE);
    await page.goto(holder.site.baseUrl + "/admin/blocks");
    await page.getByLabel("Domain").fill("spam.example");
    await page.getByRole("button", { name: "Block domain" }).click();

    await expect(page.getByRole("heading", { name: "Confirm your password" })).toBeVisible();
    await page.getByLabel("Password").fill("not the password at all");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("alert")).toHaveText("That is not your password.");

    await page.getByLabel("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "Blocked accounts and domains" })).toBeVisible();
    await expect(page.getByLabel("Domain")).toHaveValue("spam.example");
    await page.getByRole("button", { name: "Block domain" }).click();
    await expect(page.getByRole("cell", { name: "spam.example" })).toBeVisible();
    await page.getByRole("button", { name: "Unblock" }).click();
    await expect(page.getByText("Nothing is blocked.")).toBeVisible();
  });
});

test.describe("forgotten password", () => {
  test("a reset link from the email lets the owner choose a new password, once", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await page.getByLabel("Email address of the owner").fill(OWNER.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

    await expect.poll(() => holder.site.smtp.messages.length).toBeGreaterThan(0);
    const link = latestResetLink(holder.site);
    await page.goto(holder.site.baseUrl + link);
    await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();

    // Too short: the browser itself refuses to submit, so the owner is told on the spot.
    await page.getByLabel("New password", { exact: true }).fill("short");
    await page.getByLabel("New password again").fill("short");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByLabel("New password", { exact: true })).toHaveJSProperty("validity.tooShort", true);
    await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();

    // Long enough but far too common: the server explains.
    await page.getByLabel("New password", { exact: true }).fill("passwordpassword");
    await page.getByLabel("New password again").fill("passwordpassword");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("alert")).toContainText("too common");

    await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("New password again").fill("something different entirely");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("alert")).toContainText("not the same");

    await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("New password again").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL(/\/admin\/login\?reset/);
    await expect(page.getByRole("status")).toContainText("Your password was changed");

    await page.goto(holder.site.baseUrl + link);
    await expect(page.getByRole("heading", { name: "Link expired" })).toBeVisible();

    await signIn(page, holder.site, NEW_PASSWORD);
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  });

  test("repeated wrong passwords lead to a polite wait message instead of a lock-out", async ({ page }) => {
    for (let i = 0; i < 4; i++) {
      await signIn(page, holder.site, `wrong guess number ${i}`);
    }
    await expect(page.getByRole("alert")).toContainText("Too many attempts");
    holder.site.clock.advance(60 * MINUTE);
    await signIn(page, holder.site, NEW_PASSWORD);
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  });
});
