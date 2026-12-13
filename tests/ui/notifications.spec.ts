import { create, note } from "../harness/activities.js";
import { startFediverseServer, type FediverseServer } from "../harness/fediverse.js";
import { apiOwner, createPost, expect, MINUTE, OWNER, signIn, startTestSiteFor, test, withSite, type MadePost } from "./helpers.js";

const holder = withSite();
const HOUR = 60 * MINUTE;
let newbie: FediverseServer;
let post: MadePost;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const decode = (raw: string) =>
  raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
async function later(ms: number) {
  holder.site.clock.advance(ms);
  await sleep(200);
}
/** Incoming activities are processed through a queue; wait until the reply is really in the inbox. */
async function landed(text: string) {
  const api = await apiOwner(holder.site);
  await expect
    .poll(async () => (await api.getJson<{ held: { text: string }[] }>("/admin/inbox?peek=1")).held.some((h) => h.text.includes(text)))
    .toBe(true);
}
const heldReply = (text: string) => create(newbie, note(newbie, "newbie", post.noteId, `<p>${text}</p>`));

test.beforeAll(async () => {
  const { site } = holder;
  const key = async () =>
    ((await (await fetch(site.baseUrl + "/users/ansel", { headers: { accept: "application/activity+json" } })).json()) as { publicKey: { publicKeyPem: string } }).publicKey.publicKeyPem;
  newbie = await startFediverseServer("newbie", key, { published: new Date(Date.now() - 24 * HOUR).toISOString() });
  post = await createPost(await apiOwner(site), { caption: "A photograph", alt: "alt" });
  await sleep(250);
});
test.afterAll(async () => {
  await newbie.close();
});

test("the Account page has an email notifications section whose settings are remembered", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/account");
  const section = page.locator("form", { has: page.getByRole("heading", { name: "Email notifications" }) });
  await expect(section.getByLabel("Email me about new activity")).toBeChecked();
  await expect(section.getByLabel("New followers")).not.toBeChecked();
  await expect(section.getByLabel("Replies to my photos")).not.toBeChecked();
  await expect(section.getByLabel("Mentions")).toBeChecked();
  await expect(section.getByLabel("Replies waiting for my approval")).toBeChecked();
  await expect(section).toContainText("at most one email an hour");

  await section.getByLabel("New followers").check();
  await section.getByLabel("Replies waiting for my approval").uncheck();
  await section.getByRole("button", { name: "Save notification settings" }).click();
  await expect(page.getByRole("status")).toContainText("Notification settings saved");
  await page.reload();
  await expect(section.getByLabel("New followers")).toBeChecked();
  await expect(section.getByLabel("Replies waiting for my approval")).not.toBeChecked();

  // Back to the defaults for the tests that follow.
  await section.getByLabel("New followers").uncheck();
  await section.getByLabel("Replies waiting for my approval").check();
  await section.getByRole("button", { name: "Save notification settings" }).click();
  await expect(section.getByLabel("Replies waiting for my approval")).toBeChecked();
});

test("the link in the email takes a signed-out owner through sign-in to the inbox, where the waiting reply is", async ({ page }) => {
  const { site } = holder;
  const before = site.smtp.messages.length;
  expect((await newbie.deliver(site, heldReply("WAITING-FOR-YOU"))).status).toBe(202);
  await landed("WAITING-FOR-YOU");
  await later(6 * MINUTE); // the email waits a few minutes so a burst of news goes out together
  await expect.poll(() => site.smtp.messages.length).toBeGreaterThan(before);
  const text = decode(site.smtp.messages.at(-1)!.data);
  expect(text).toMatch(/1 reply waiting for your approval/);
  expect(text).not.toContain("WAITING-FOR-YOU");
  const link = /https:\/\/photos\.test(\/admin\/inbox)/.exec(text)![1]!;

  await page.goto(site.baseUrl + link); // not signed in
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Username").fill(OWNER.username);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/inbox$/);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(page.locator(".mod-reply", { hasText: "WAITING-FOR-YOU" })).toBeVisible();
});

test("when the mail server is down a banner says so on every admin page, and goes when mail flows again", async ({ page }) => {
  const { site } = holder;
  await signIn(page, site);
  await later(2 * HOUR);
  site.smtp.failing = true;
  const attempts = site.smtp.attempts;
  expect((await newbie.deliver(site, heldReply("HELD-DURING-OUTAGE"))).status).toBe(202);
  await landed("HELD-DURING-OUTAGE");
  await later(6 * MINUTE);
  await expect.poll(() => site.smtp.attempts).toBeGreaterThan(attempts);
  await page.goto(site.baseUrl + "/admin");
  await expect(page.getByText("Notification emails are failing")).toHaveCount(0); // retries are still coming

  for (const wait of [70_000, 5 * MINUTE + 10_000, 15 * MINUTE + 10_000]) await later(wait);
  for (const path of ["/admin", "/admin/inbox", "/admin/account"]) {
    await page.goto(site.baseUrl + path);
    const banner = page.getByRole("alert").filter({ hasText: "Notification emails are failing" });
    await expect(banner).toBeVisible();
    await expect(banner.getByRole("link", { name: "Check the settings" })).toHaveAttribute("href", "/admin/account");
  }
  // The inbox itself is complete.
  await page.goto(site.baseUrl + "/admin/inbox");
  await expect(page.locator(".mod-reply", { hasText: "HELD-DURING-OUTAGE" })).toBeVisible();

  const sent = site.smtp.messages.length;
  site.smtp.failing = false;
  await later(61 * MINUTE);
  await expect.poll(() => site.smtp.messages.length).toBeGreaterThan(sent);
  await page.goto(site.baseUrl + "/admin");
  await expect(page.getByText("Notification emails are failing")).toHaveCount(0);
});

test("the notification settings and the banner fit a phone", async ({ page }) => {
  const { site } = holder;
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, site);
  await later(2 * HOUR);
  site.smtp.failing = true;
  const attempts = site.smtp.attempts;
  expect((await newbie.deliver(site, heldReply("PHONE-OUTAGE"))).status).toBe(202);
  await landed("PHONE-OUTAGE");
  await later(6 * MINUTE);
  await expect.poll(() => site.smtp.attempts).toBeGreaterThan(attempts);
  for (const wait of [70_000, 5 * MINUTE + 10_000, 15 * MINUTE + 10_000]) await later(wait);
  for (const path of ["/admin/account", "/admin"]) {
    await page.goto(site.baseUrl + path);
    await expect(page.getByRole("alert").filter({ hasText: "Notification emails are failing" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  site.smtp.failing = false;
});

test("a site without email says so on the Account page and never shows the banner", async ({ page }) => {
  const bare = await startTestSiteFor({ hostname: "bare.test", smtp: "none" });
  try {
    await signIn(page, bare);
    await page.goto(bare.baseUrl + "/admin/account");
    const section = page.locator("form", { has: page.getByRole("heading", { name: "Email notifications" }) });
    await expect(section).toContainText("not set up to send email");
    await expect(page.getByText("Notification emails are failing")).toHaveCount(0);
  } finally {
    await bare.stop();
  }
});
