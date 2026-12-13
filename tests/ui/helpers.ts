import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createOwner, OWNER, startTestSite, type TestSite } from "../harness/app.js";

export { expect, test, OWNER };
export type { TestSite };

type SiteOptions = Parameters<typeof startTestSite>[0];

/** One fresh site (own database, fake SMTP, fake remote) per spec file, with the owner already created. */
/** A second, short-lived site with its own owner, for the one test that needs a different setup. */
export async function startTestSiteFor(options: SiteOptions): Promise<TestSite> {
  const site = await startTestSite(options);
  const created = createOwner(site);
  if (created.status !== 0) throw new Error(created.stderr);
  return site;
}

export function withSite(options: SiteOptions = {}): { site: TestSite } {
  const holder = {} as { site: TestSite };
  test.beforeAll(async () => {
    holder.site = await startTestSite(options);
    const created = createOwner(holder.site);
    if (created.status !== 0) throw new Error(created.stderr);
  });
  test.afterAll(async () => {
    await holder.site.stop();
  });
  return holder;
}

export async function signIn(page: Page, site: TestSite, password = OWNER.password): Promise<void> {
  await page.goto(site.baseUrl + "/admin/login");
  await page.getByLabel("Username").fill(OWNER.username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** A signed-in owner in their own browser context, so several sessions can coexist. */
export async function ownerContext(browser: Browser, site: TestSite): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, site);
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  return { context, page };
}

/** A visitor with no cookies and, optionally, JavaScript switched off. */
export async function visitor(browser: Browser, opts: { javaScript?: boolean } = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ javaScriptEnabled: opts.javaScript ?? true });
  return { context, page: await context.newPage() };
}

import { Browser as ApiBrowser } from "../harness/app.js";
import { makeImage } from "../harness/images.js";

export { ApiBrowser };

/** Console errors and uncaught exceptions on a page, including Content-Security-Policy violations. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  return errors;
}

/** The harness's HTTP client, signed in as the owner: used to set things up quickly without clicking. */
export async function apiOwner(site: TestSite, password = OWNER.password): Promise<ApiBrowser> {
  const api = new ApiBrowser(site);
  const res = await api.login(OWNER.username, password);
  if (res.status !== 302) throw new Error(`API sign-in failed: ${res.status}`);
  return api;
}

export interface MadePost {
  photoId: string;
  postId: string;
  noteId: string;
}

let photoCounter = 0;

/** Uploads a photo and posts it, through the API. */
export async function createPost(
  api: ApiBrowser,
  opts: { caption?: string; alt?: string; visibility?: "public" | "unlisted"; exif?: boolean } = {},
): Promise<MadePost> {
  const data = await makeImage({ exif: opts.exif ?? true });
  const res = await api.upload([{ name: `seed-${++photoCounter}.jpg`, data }], { json: true, allowDuplicates: true });
  const photoId = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 150; i++) {
    const p = (await api.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const path = `/admin/photos/${photoId}/post`;
  await api.postWithCsrf(
    path,
    { caption: opts.caption ?? "A photograph", alt_text: opts.alt ?? "A test photograph", visibility: opts.visibility ?? "public" },
    path,
  );
  const post = (await api.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find(
    (x) => x.id === photoId,
  )!.post!;
  return { photoId, postId: post.id, noteId: `https://photos.test/posts/${post.id}` };
}

/** The most recent password-reset link in the fake mailbox, as a path on the site. */
export function latestResetLink(site: TestSite): string {
  const decode = (raw: string) =>
    raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const links = site.smtp.messages.flatMap((m) =>
    [...decode(m.data).matchAll(/https:\/\/[^/\s]+(\/admin\/reset\/[A-Za-z0-9_-]+)/g)].map((x) => x[1]!),
  );
  if (!links.length) throw new Error("no reset email was sent");
  return links.at(-1)!;
}

export const MINUTE = 60 * 1000;
