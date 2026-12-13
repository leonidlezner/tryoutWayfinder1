import type { Page } from "@playwright/test";
import { create, like, note, OUR_ACTOR, nextId } from "../harness/activities.js";
import { startFediverseServer, type FediverseServer } from "../harness/fediverse.js";
import { apiOwner, createPost, expect, MINUTE, OWNER, signIn, test, trackErrors, visitor, withSite, type MadePost } from "./helpers.js";

const holder = withSite();
let bob: FediverseServer; // an established account
let newbie: FediverseServer; // an account created yesterday
let post: MadePost;

const ownerKey = async () =>
  ((await (await fetch(holder.site.baseUrl + "/users/ansel", { headers: { accept: "application/activity+json" } })).json()) as { publicKey: { publicKeyPem: string } }).publicKey.publicKeyPem;
const reply = (s: FediverseServer, name: string, text: string, extra = {}) => note(s, name, post.noteId, `<p>${text}</p>`, extra);
const send = async (s: FediverseServer, activity: object) => expect((await s.deliver(holder.site, activity)).status).toBe(202);
const publicPage = (page: Page) => page.goto(holder.site.baseUrl + `/photos/${post.photoId}`);

test.beforeAll(async () => {
  bob = await startFediverseServer("bob", ownerKey);
  newbie = await startFediverseServer("newbie", ownerKey, { published: new Date(Date.now() - 24 * 60 * MINUTE).toISOString() });
  post = await createPost(await apiOwner(holder.site), { caption: "A photograph", alt: "alt" });
});
test.afterAll(async () => {
  await bob.close();
  await newbie.close();
});

test("likes, boosts and replies from other servers appear on the photo page as readable, safe text", async ({ browser }) => {
  await send(bob, like(bob, post.noteId));
  await send(bob, create(bob, reply(bob, "bob", 'Lovely <script>alert(1)</script><b>light</b> <img src="http://evil.example/x.png"> :blobcat:')));
  const { page, context } = await visitor(browser, { javaScript: false });
  const errors = trackErrors(page);
  await expect(async () => {
    await publicPage(page);
    await expect(page.locator(".replies")).toContainText("Lovely", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.locator(".reactions")).toContainText("1 like");
  await expect(page.locator(".reactions a")).toContainText(/@bob@127\.0\.0\.1:\d+/);
  const thread = page.locator(".replies");
  await expect(thread).toContainText(/Lovely light\s+:blobcat:/);
  await expect(thread.locator("script, b, img")).toHaveCount(0);
  await expect(page.locator('img[src*="evil.example"]')).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});

test("a reply from a brand-new account is held: the badge shows, the reason is explained, and Approve publishes it", async ({ page, browser }) => {
  await send(newbie, create(newbie, reply(newbie, "newbie", "HELD-BY-NEWNESS")));
  await signIn(page, holder.site);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin");
    await expect(page.getByRole("navigation").locator(".badge")).toHaveText("1", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });

  const guest = await visitor(browser);
  await publicPage(guest.page);
  await expect(guest.page.getByText("HELD-BY-NEWNESS")).toHaveCount(0);

  await page.getByRole("link", { name: /Inbox/ }).click();
  await expect(page.getByRole("heading", { name: "Needs review (1)" })).toBeVisible();
  const held = page.locator(".mod-reply", { hasText: "HELD-BY-NEWNESS" });
  await expect(held).toContainText("under 7 days old");
  await expect(held).toContainText("Held");
  await expect(page.getByRole("navigation").locator(".badge")).toHaveCount(0); // reading the inbox cleared the badge

  await held.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { name: "Needs review (0)" })).toBeVisible();
  await publicPage(guest.page);
  await expect(guest.page.getByText("HELD-BY-NEWNESS")).toBeVisible();
  await guest.context.close();
});

test("Hide takes a reply off the site, and Show again brings it back", async ({ page, browser }) => {
  await send(bob, create(bob, reply(bob, "bob", "TO-BE-HIDDEN")));
  await signIn(page, holder.site);
  const guest = await visitor(browser);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/replies");
    await expect(page.locator(".mod-reply", { hasText: "TO-BE-HIDDEN" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  const item = () => page.locator(".mod-reply", { hasText: "TO-BE-HIDDEN" });
  await item().getByRole("button", { name: "Hide" }).click();
  await expect(item()).toContainText("Hidden");
  await publicPage(guest.page);
  await expect(guest.page.getByText("TO-BE-HIDDEN")).toHaveCount(0);
  await item().getByRole("button", { name: "Show again" }).click();
  await expect(item()).toContainText("Shown");
  await publicPage(guest.page);
  await expect(guest.page.getByText("TO-BE-HIDDEN")).toBeVisible();
  await guest.context.close();
});

test("careful mode holds every reply until the owner switches it off", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/inbox");
  await page.getByLabel(/Careful mode/).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel(/Careful mode/)).toBeChecked();
  await send(bob, create(bob, reply(bob, "bob", "HELD-BY-CAREFUL-MODE")));
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/inbox");
    await expect(page.locator(".mod-reply", { hasText: "HELD-BY-CAREFUL-MODE" })).toContainText("Careful mode is on", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await page.getByLabel(/Careful mode/).uncheck();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel(/Careful mode/)).not.toBeChecked();
});

test("the owner can answer a reply, and the answer joins the thread", async ({ page, browser }) => {
  await send(bob, create(bob, reply(bob, "bob", "QUESTION-FOR-OWNER")));
  await signIn(page, holder.site);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/replies");
    await expect(page.locator(".mod-reply", { hasText: "QUESTION-FOR-OWNER" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  const item = page.locator(".mod-reply", { hasText: "QUESTION-FOR-OWNER" });
  await item.getByLabel(/Reply as @ansel@photos\.test/).fill("Thank you, glad you like it.");
  await item.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator(".mod-reply", { hasText: "Thank you, glad you like it." })).toContainText("you");

  const guest = await visitor(browser);
  await publicPage(guest.page);
  await expect(guest.page.locator(".replies")).toContainText("Thank you, glad you like it.");
  await expect(guest.page.locator(".replies")).toContainText("@ansel@photos.test");
  await bob.waitFor((d) => d.activity.type === "Create" && String(d.activity.object?.content).includes("Thank you"));
  await guest.context.close();
});

test("a mention appears in the Inbox only, never on a public page", async ({ page, browser }) => {
  const mention = note(bob, "bob", null, "<p>MENTION-ONLY-IN-INBOX hello @ansel</p>", {
    tag: [{ type: "Mention", href: OUR_ACTOR }],
    to: [OUR_ACTOR],
    cc: [],
  });
  await send(bob, create(bob, mention));
  await signIn(page, holder.site);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/inbox");
    await expect(page.getByText("MENTION-ONLY-IN-INBOX")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  const guest = await visitor(browser);
  for (const path of ["/", `/photos/${post.photoId}`, "/users/ansel"]) {
    await guest.page.goto(holder.site.baseUrl + path);
    await expect(guest.page.getByText("MENTION-ONLY-IN-INBOX")).toHaveCount(0);
  }
  await guest.context.close();
});

test("a new follower shows up in the Inbox and on the Followers page", async ({ page }) => {
  expect((await bob.follow(holder.site)).status).toBe(202);
  await signIn(page, holder.site);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/followers");
    await expect(page.getByRole("table")).toContainText(/@bob@127\.0\.0\.1:\d+/, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await page.goto(holder.site.baseUrl + "/admin/inbox");
  await expect(page.getByRole("heading", { name: "Followers" })).toBeVisible();
  await expect(page.locator(".feed").last()).toContainText(/@bob@127\.0\.0\.1:\d+ follows you|follows you/);
});

test("blocking an account removes what it left; blocking a domain asks for the password when it has been a while", async ({ page, browser }) => {
  await send(newbie, create(newbie, reply(newbie, "newbie", "BLOCK-THIS-AUTHOR")));
  await signIn(page, holder.site);
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/replies");
    await expect(page.locator(".mod-reply", { hasText: "BLOCK-THIS-AUTHOR" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  const host = new URL(newbie.origin).host;
  await page.locator(".mod-reply", { hasText: "BLOCK-THIS-AUTHOR" }).getByRole("button", { name: "Block account" }).click();
  await page.goto(holder.site.baseUrl + "/admin/replies");
  await expect(page.locator(".mod-reply", { hasText: "BLOCK-THIS-AUTHOR" })).toHaveCount(0);
  await page.goto(holder.site.baseUrl + "/admin/blocks");
  await expect(page.getByRole("table")).toContainText("Account");
  await page.getByRole("button", { name: "Unblock" }).click();
  await expect(page.getByText("Nothing is blocked.")).toBeVisible();

  // A domain block from a reply row: the password prompt appears when the last confirmation is old.
  await send(newbie, create(newbie, reply(newbie, "newbie", "BLOCK-THIS-DOMAIN")));
  await expect(async () => {
    await page.goto(holder.site.baseUrl + "/admin/replies");
    await expect(page.locator(".mod-reply", { hasText: "BLOCK-THIS-DOMAIN" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  holder.site.clock.advance(6 * MINUTE);
  await page.locator(".mod-reply", { hasText: "BLOCK-THIS-DOMAIN" }).getByRole("button", { name: `Block ${host}` }).click();
  await expect(page.getByRole("heading", { name: "Confirm your password" })).toBeVisible();
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Domain")).toHaveValue(host);
  await page.getByRole("button", { name: "Block domain" }).click();
  await expect(page.getByRole("cell", { name: host })).toBeVisible();

  const guest = await visitor(browser);
  await publicPage(guest.page);
  await expect(guest.page.getByText("BLOCK-THIS-DOMAIN")).toHaveCount(0);
  await guest.context.close();
  void nextId;
});
