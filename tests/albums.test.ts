import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

type Json = Record<string, any>;
const AP = { accept: "application/activity+json" };

let site: TestSite;
let admin: Browser;
const ph: Record<string, string> = {};

async function upload(key: string, takenAt: string): Promise<void> {
  const res = await admin.upload([{ name: `${key}.jpg`, data: await makeImage() }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  expect((await admin.postWithCsrf(`/admin/photos/${id}/taken-at`, { taken_at: takenAt }, "/admin")).status).toBe(302);
  ph[key] = id;
}

interface AlbumJson {
  id: string;
  slug: string;
  title: string;
  description: string;
  defaultTag: string;
  cover: string | null;
  manualOrder: boolean;
  photos: { id: string }[];
}
const albums = async () => (await admin.getJson<{ albums: { id: string; slug: string; title: string; photoCount: number }[] }>("/admin/albums")).albums;
const album = (id: string) => admin.getJson<AlbumJson>(`/admin/albums/${id}`);
const order = async (id: string) => (await album(id)).photos.map((p) => Object.entries(ph).find(([, v]) => v === p.id)![0]);
const create = async (title: string, description = "") => {
  const res = await admin.postWithCsrf("/admin/albums", { title, description }, "/admin/albums");
  expect(res.status).toBe(302);
  return res.headers.get("location")!.split("/").pop()!;
};
const add = (id: string, ...keys: string[]) =>
  admin.postWithCsrf(`/admin/albums/${id}/photos`, { photo_ids: keys.map((k) => ph[k]!).join(",") }, `/admin/albums/${id}`);
const edit = async (id: string, form: Record<string, string>) =>
  admin.postWithCsrf(`/admin/albums/${id}`, { description: (await album(id)).description, ...form }, `/admin/albums/${id}`);
const page = async (path: string) => {
  const res = await site.fetch(path, { redirect: "manual" });
  return { status: res.status, html: await res.text(), location: res.headers.get("location") };
};
const pos = (html: string, key: string) => html.indexOf(`/photos/${ph[key]}`);

let bob: FediverseServer;
let trip: string;

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  await upload("a", "2024-03-01T10:00"); // oldest
  await upload("b", "2024-05-01T10:00");
  await upload("c", "2024-07-01T10:00");
  await upload("d", "2024-09-01T10:00"); // newest
  const key = async () => ((await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;
  bob = await startFediverseServer("bob", key);
  expect((await bob.follow(site)).status).toBe(202);
  await bob.waitFor((d) => d.activity.type === "Accept");
});
afterAll(async () => {
  await bob.close();
  await site.stop();
});

describe("managing albums", () => {
  it("needs the owner and a CSRF token", async () => {
    expect((await new Browser(site).get("/admin/albums")).status).toBe(302);
    expect((await admin.post("/admin/albums", { title: "No token" })).status).toBe(403);
    expect(await albums()).toEqual([]);
  });

  it("creates an album with a title and optional description, with a slug made from the title", async () => {
    expect((await admin.postWithCsrf("/admin/albums", { title: "  " }, "/admin/albums")).status).toBe(400);
    trip = await create("Summer Trip 2024!", "Two weeks away");
    const a = await album(trip);
    expect(a).toMatchObject({ title: "Summer Trip 2024!", description: "Two weeks away", slug: "summer-trip-2024", cover: null, photos: [] });
    const second = await create("Summer trip 2024");
    expect((await album(second)).slug).toBe("summer-trip-2024-2");
    expect((await albums()).map((x) => x.title)).toEqual(expect.arrayContaining(["Summer Trip 2024!", "Summer trip 2024"]));
    expect((await admin.postWithCsrf(`/admin/albums/${second}/delete`, {}, "/admin/albums")).status).toBe(302);
  });

  it("adds photos, orders them by date taken, and lets one photo be in many albums", async () => {
    expect((await add(trip, "c", "a", "d")).status).toBe(302);
    expect(await order(trip)).toEqual(["a", "c", "d"]);
    const other = await create("Favourites");
    await add(other, "c", "b");
    expect(await order(other)).toEqual(["b", "c"]);
    expect(await order(trip)).toEqual(["a", "c", "d"]);
    await add(trip, "a"); // adding twice changes nothing
    expect(await order(trip)).toEqual(["a", "c", "d"]);
    expect((await album(trip)).manualOrder).toBe(false);
  });

  it("reorders by hand, and goes back to date order on request", async () => {
    const ids = (...k: string[]) => k.map((x) => ph[x]).join(",");
    expect((await admin.postWithCsrf(`/admin/albums/${trip}/order`, { order: ids("d", "a", "c") }, `/admin/albums/${trip}`)).status).toBe(302);
    expect(await order(trip)).toEqual(["d", "a", "c"]);
    expect((await album(trip)).manualOrder).toBe(true);
    // A photo added later goes to the end of a hand-ordered album.
    await add(trip, "b");
    expect(await order(trip)).toEqual(["d", "a", "c", "b"]);
    expect((await admin.postWithCsrf(`/admin/albums/${trip}/photos/${ph.c}/move`, { direction: "up" }, `/admin/albums/${trip}`)).status).toBe(302);
    expect(await order(trip)).toEqual(["d", "c", "a", "b"]);
    expect((await admin.postWithCsrf(`/admin/albums/${trip}/photos/${ph.d}/move`, { direction: "down" }, `/admin/albums/${trip}`)).status).toBe(302);
    expect(await order(trip)).toEqual(["c", "d", "a", "b"]);
    // Moving the first one up is harmless.
    await admin.postWithCsrf(`/admin/albums/${trip}/photos/${ph.c}/move`, { direction: "up" }, `/admin/albums/${trip}`);
    expect(await order(trip)).toEqual(["c", "d", "a", "b"]);
    expect((await admin.postWithCsrf(`/admin/albums/${trip}/order/reset`, {}, `/admin/albums/${trip}`)).status).toBe(302);
    expect(await order(trip)).toEqual(["a", "b", "c", "d"]);
    expect((await album(trip)).manualOrder).toBe(false);
  });

  it("uses the first photo as the cover unless one is chosen, and only members can be the cover", async () => {
    const a = await album(trip);
    expect(a.cover).toBe(ph.a);
    expect((await edit(trip, { title: a.title, description: a.description, slug: a.slug, default_tag: "", cover: ph.c! })).status).toBe(302);
    expect((await album(trip)).cover).toBe(ph.c);
    const other = (await albums()).find((x) => x.title === "Favourites")!;
    expect((await edit(other.id, { title: "Favourites", slug: other.slug, default_tag: "", cover: ph.a! })).status).toBe(400);
    await edit(trip, { title: a.title, description: a.description, slug: a.slug, default_tag: "", cover: "" });
    expect((await album(trip)).cover).toBe(ph.a);
  });

  it("removes photos from an album without deleting them, and forgets deleted photos", async () => {
    const tmp = await create("Temporary");
    await add(tmp, "a", "b");
    expect((await admin.postWithCsrf(`/admin/albums/${tmp}/photos/${ph.a}/remove`, {}, `/admin/albums/${tmp}`)).status).toBe(302);
    expect(await order(tmp)).toEqual(["b"]);
    expect((await admin.getJson<{ photos: { id: string }[] }>("/admin/photos")).photos.some((p) => p.id === ph.a)).toBe(true);
    await upload("gone", "2024-01-01T10:00");
    await add(tmp, "gone");
    await admin.postWithCsrf(`/admin/photos/${ph.gone}/delete`, { confirm: "delete" }, `/admin/photos/${ph.gone}/delete`);
    expect(await order(tmp)).toEqual(["b"]);
    await admin.postWithCsrf(`/admin/albums/${tmp}/delete`, {}, "/admin/albums");
  });

  it("checks the default hashtag", async () => {
    const a = await album(trip);
    const bad = await edit(trip, { title: a.title, slug: a.slug, default_tag: "two words", cover: "" });
    expect(bad.status).toBe(400);
    expect((await edit(trip, { title: a.title, slug: a.slug, default_tag: "#Summer", cover: "" })).status).toBe(302);
    expect((await album(trip)).defaultTag).toBe("Summer");
  });
});

describe("slugs", () => {
  it("can be edited, and the old address redirects with 301", async () => {
    const a = await album(trip);
    expect((await page(`/albums/${a.slug}`)).status).toBe(200);
    expect((await edit(trip, { title: a.title, slug: "italy-2024", default_tag: "Summer", cover: "" })).status).toBe(302);
    const old = await page(`/albums/${a.slug}`);
    expect(old.status).toBe(301);
    expect(old.location).toBe("/albums/italy-2024");
    expect((await page("/albums/italy-2024")).status).toBe(200);
    // Renamed twice: every older address still leads to the current one.
    await edit(trip, { title: a.title, slug: "italy", default_tag: "Summer", cover: "" });
    expect((await page(`/albums/${a.slug}`)).location).toBe("/albums/italy");
    expect((await page("/albums/italy-2024")).location).toBe("/albums/italy");
  });

  it("must be tidy and not taken, including by another album's old address", async () => {
    const other = (await albums()).find((x) => x.title === "Favourites")!;
    for (const slug of ["Has Spaces", "ünï", "", "italy", "-x", "a".repeat(80)]) {
      expect((await edit(other.id, { title: "Favourites", slug, default_tag: "", cover: "" })).status, slug).toBe(400);
    }
    expect((await edit(other.id, { title: "Favourites", slug: "summer-trip-2024", default_tag: "", cover: "" })).status).toBe(400);
    expect((await edit(other.id, { title: "Favourites", slug: "favs", default_tag: "", cover: "" })).status).toBe(302);
    // The owner may take an old address of their own album back.
    const a = await album(trip);
    expect((await edit(trip, { title: a.title, slug: "summer-trip-2024", default_tag: "Summer", cover: "" })).status).toBe(302);
    expect((await page("/albums/summer-trip-2024")).status).toBe(200);
  });
});

describe("the public pages", () => {
  it("list albums on an overview, with a link from every page", async () => {
    const o = await page("/albums");
    expect(o.status).toBe(200);
    expect(o.html).toContain("Summer Trip 2024!");
    expect(o.html).toContain("Favourites");
    expect(o.html).toContain('href="/albums/summer-trip-2024"');
    expect((await page("/")).html).toContain('href="/albums"');
  });

  it("show an album's photos in order with its title and description", async () => {
    const a = await page("/albums/summer-trip-2024");
    expect(a.html).toContain("<h1>Summer Trip 2024!</h1>");
    expect(a.html).toContain("Two weeks away");
    const at = ["a", "b", "c", "d"].map((k) => pos(a.html, k));
    expect(at.every((n) => n > -1)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    await admin.postWithCsrf(`/admin/albums/${trip}/order`, { order: [ph.d, ph.c, ph.b, ph.a].join(",") }, `/admin/albums/${trip}`);
    const reversed = await page("/albums/summer-trip-2024");
    expect(pos(reversed.html, "d")).toBeLessThan(pos(reversed.html, "a"));
    await admin.postWithCsrf(`/admin/albums/${trip}/order/reset`, {}, `/admin/albums/${trip}`);
  });

  it("hide albums with nothing to show, and escape their text", async () => {
    const empty = await create("<b>Empty</b> one");
    expect((await page("/albums")).html).not.toContain("Empty");
    expect((await page(`/albums/${(await album(empty)).slug}`)).status).toBe(200);
    await edit(empty, { title: "<img src=x onerror=alert(1)>", description: "", slug: "xss", default_tag: "", cover: "" });
    await add(empty, "b");
    const html = (await page("/albums")).html;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&#60;img src=x");
    await admin.postWithCsrf(`/admin/albums/${empty}/delete`, {}, "/admin/albums");
    expect((await page("/albums/xss")).status).toBe(404);
  });

  it("answer 404 for an unknown album, and for a deleted one", async () => {
    expect((await page("/albums/nope")).status).toBe(404);
  });
});

describe("photos without a Post", () => {
  it("have a public page without interactions when they are in an album", async () => {
    const r = await page(`/photos/${ph.a}`);
    expect(r.status).toBe(200);
    expect(r.html).toContain(`/media/`);
    expect(r.html).not.toMatch(/Replies|class="reactions"|application\/activity\+json/);
    expect(r.html).toContain("Taken");
  });

  it("are not public when they are in no album and have no Post, and again once taken out of the last album", async () => {
    await upload("loner", "2024-02-02T10:00");
    expect((await page(`/photos/${ph.loner}`)).status).toBe(404);
    const solo = await create("Solo");
    await add(solo, "loner");
    expect((await page(`/photos/${ph.loner}`)).status).toBe(200);
    await admin.postWithCsrf(`/admin/albums/${solo}/photos/${ph.loner}/remove`, {}, `/admin/albums/${solo}`);
    expect((await page(`/photos/${ph.loner}`)).status).toBe(404);
    await admin.postWithCsrf(`/admin/albums/${solo}/delete`, {}, "/admin/albums");
  });

  it("do not appear in the Stream, whether or not they are in an album", async () => {
    expect((await page("/")).html).not.toContain(`/photos/${ph.a}`);
  });

  it("keep their interactions when they also have a Post", async () => {
    const path = `/admin/photos/${ph.d}/post`;
    await admin.postWithCsrf(path, { caption: "Posted one", alt_text: "alt", visibility: "public" }, path);
    const r = await page(`/photos/${ph.d}`);
    expect(r.status).toBe(200);
    expect(r.html).toContain("Posted one");
    expect(r.html).toContain("application/activity+json");
    expect((await page("/")).html).toContain(`/photos/${ph.d}`);
  });
});

describe("albums stay on the web", () => {
  it("never federate: nothing is sent to followers, and albums have no ActivityPub form", async () => {
    await new Promise((r) => setTimeout(r, 600)); // earlier Posts are still being delivered
    const before = bob.received.length;
    const fed = await create("Not for the fediverse");
    await add(fed, "b", "c");
    await edit(fed, { title: "Not for the fediverse 2", slug: "not-fed", default_tag: "x", cover: "" });
    await admin.postWithCsrf(`/admin/albums/${fed}/delete`, {}, "/admin/albums");
    await new Promise((r) => setTimeout(r, 600));
    expect(bob.received.length).toBe(before);
  });
});

describe("the default hashtag", () => {
  it("is suggested in the composer for a photo in an album that has one", async () => {
    const html = await (await admin.get(`/admin/photos/${ph.b}/post`)).text();
    expect(html).toMatch(/Suggested hashtags?[^<]*<[^>]*>[^<]*#Summer/);
  });

  it("is not suggested when the photo is in no such album, or once the caption already has it", async () => {
    await upload("plain", "2024-01-05T10:00");
    expect(await (await admin.get(`/admin/photos/${ph.plain}/post`)).text()).not.toContain("Suggested hashtag");
    const path = `/admin/photos/${ph.b}/post`;
    await admin.postWithCsrf(path, { caption: "Hello #summer", alt_text: "alt", visibility: "public" }, path);
    expect(await (await admin.get(path)).text()).not.toContain("Suggested hashtag");
  });
});

describe("deleting an album", () => {
  it("removes the album and its addresses but keeps the photos, which stay public through other albums", async () => {
    expect((await admin.postWithCsrf(`/admin/albums/${trip}/delete`, {}, "/admin/albums")).status).toBe(302);
    expect((await page("/albums/summer-trip-2024")).status).toBe(404);
    expect((await page("/albums/italy")).status).toBe(404);
    expect((await admin.getJson<{ photos: { id: string }[] }>("/admin/photos")).photos.some((p) => p.id === ph.a)).toBe(true);
    expect((await page(`/photos/${ph.a}`)).status).toBe(404); // a was only in the deleted album
    expect((await page(`/photos/${ph.c}`)).status).toBe(200); // c is also in Favourites
  });
});

describe("the public stylesheet", () => {
  it("is addressed by a hash of its content, so a changed style is never hidden by a cached copy", async () => {
    const { createHash } = await import("node:crypto");
    const html = (await page("/albums")).html;
    const href = /<link rel="stylesheet" href="(\/static\/site\.css\?v=([0-9a-f]{10}))">/.exec(html);
    expect(href).not.toBeNull();
    const css = await site.fetch(href![1]!);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("cache-control")).toContain("immutable");
    expect(createHash("sha256").update(await css.text()).digest("hex").slice(0, 10)).toBe(href![2]);
    // The plain address still works, but is not cached for long.
    expect((await site.fetch("/static/site.css")).headers.get("cache-control")).not.toContain("immutable");
  });
});
