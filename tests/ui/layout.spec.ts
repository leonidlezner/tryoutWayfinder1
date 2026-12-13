import { create, note } from "../harness/activities.js";
import { startFediverseServer, type FediverseServer } from "../harness/fediverse.js";
import { apiOwner, createPost, expect, signIn, test, visitor, withSite, type MadePost } from "./helpers.js";

// Layout bugs do not show up in text-based tests: these check what a person would see, in a real browser.
const holder = withSite();
let bob: FediverseServer;
let newbie: FediverseServer;
let post: MadePost;

test.beforeAll(async () => {
  const { site } = holder;
  const key = async () =>
    ((await (await fetch(site.baseUrl + "/users/ansel", { headers: { accept: "application/activity+json" } })).json()) as { publicKey: { publicKeyPem: string } }).publicKey.publicKeyPem;
  bob = await startFediverseServer("bob", key);
  newbie = await startFediverseServer("newbie", key, { published: new Date(Date.now() - 86_400_000).toISOString() });
  post = await createPost(await apiOwner(site), { caption: "Layout check", alt: "alt" });
  await createPost(await apiOwner(site), { caption: "Second", alt: "alt" });
  await bob.deliver(site, { "@context": "https://www.w3.org/ns/activitystreams", id: `${bob.origin}/l/1`, type: "Like", actor: bob.actorId, object: post.noteId });
  await bob.deliver(site, create(bob, note(bob, "bob", post.noteId, "<p>A visible reply</p>")));
  await newbie.deliver(site, create(newbie, note(newbie, "newbie", post.noteId, "<p>A held reply</p>")));
  await expect.poll(async () => (await apiOwner(site).then((a) => a.getJson<{ unread: number }>("/admin/inbox?peek=1"))).unread).toBeGreaterThan(0);
});
test.afterAll(async () => {
  await bob.close();
  await newbie.close();
});

test.describe("admin", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, holder.site);
  });

  test("the unread badge is drawn as a badge, not as loose text", async ({ page }) => {
    const badge = page.getByRole("navigation").locator(".badge");
    await expect(badge).toBeVisible();
    const style = await badge.evaluate((el) => {
      const s = getComputedStyle(el);
      return { background: s.backgroundColor, color: s.color, radius: s.borderTopLeftRadius };
    });
    expect(style.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(style.color).toBe("rgb(255, 255, 255)");
    expect(parseFloat(style.radius)).toBeGreaterThan(4);
  });

  test("the action links in the Library table sit inside their own row, as real table cells", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin");
    const rows = page.locator("tbody tr");
    expect(await rows.count()).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < (await rows.count()); i++) {
      const row = rows.nth(i);
      const cell = row.locator("td.actions");
      expect(await cell.evaluate((el) => getComputedStyle(el).display)).toBe("table-cell");
      const [rowBox, cellBox] = [await row.boundingBox(), await cell.boundingBox()];
      expect(Math.abs(cellBox!.y - rowBox!.y)).toBeLessThan(1);
      expect(Math.abs(cellBox!.height - rowBox!.height)).toBeLessThan(1);
    }
  });

  test("a held reply card is a tidy card: header on one line, no bar, no stretched spacing", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin/inbox?peek=1");
    const card = page.locator(".mod-reply").first();
    await expect(card).toBeVisible();
    const header = card.locator("header");
    const style = await header.evaluate((el) => {
      const s = getComputedStyle(el);
      return { border: s.borderBottomWidth, paddingLeft: s.paddingLeft, justify: s.justifyContent };
    });
    expect(style.border).toBe("0px");
    expect(parseFloat(style.paddingLeft)).toBeLessThan(8);
    expect(style.justify).not.toBe("space-between");
    // Name, handle and status sit together instead of being spread across the card.
    const [name, status] = [await header.locator("strong").boundingBox(), await header.locator(".state").boundingBox()];
    expect(status!.x - (name!.x + name!.width)).toBeLessThan(400);
  });

  test("the profile form keeps a visible gap between its two buttons", async ({ page }) => {
    await page.goto(holder.site.baseUrl + "/admin/profile");
    const save = await page.getByRole("button", { name: "Save profile" }).boundingBox();
    const check = await page.getByRole("button", { name: "Check links again" }).boundingBox();
    expect(check!.y - (save!.y + save!.height)).toBeGreaterThanOrEqual(8);
  });

  test("admin pages never need sideways scrolling on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const path of ["/admin", "/admin/inbox?peek=1", "/admin/profile", "/admin/account"]) {
      await page.goto(holder.site.baseUrl + path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("public site", () => {
  test("who liked a photo reads as one line of text, not as a spread-out flex row", async ({ browser }) => {
    const { page, context } = await visitor(browser, { javaScript: false });
    await expect(async () => {
      await page.goto(holder.site.baseUrl + `/photos/${post.photoId}`);
      await expect(page.locator(".reactions .who")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    const who = page.locator(".reactions .who");
    expect(await who.evaluate((el) => getComputedStyle(el).display)).toBe("block");
    const [label, link] = [
      await who.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el.firstChild!);
        const box = r.getBoundingClientRect();
        return { right: box.right };
      }),
      await who.locator("a").first().boundingBox(),
    ];
    expect(link!.x - label.right).toBeLessThan(8);
    await context.close();
  });

  test("public pages fit a phone without sideways scrolling, and photos never overflow", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false });
    const page = await context.newPage();
    for (const path of ["/", `/photos/${post.photoId}`, "/users/ansel"]) {
      await page.goto(holder.site.baseUrl + path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
    await context.close();
  });
});
