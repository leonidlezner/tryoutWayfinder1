import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { makeImage, makeTruncatedJpeg } from "./harness/images.js";

let site: TestSite;
let admin: Browser;
const id: Record<string, string> = {};
let tripAlbum = "";

async function add(name: string, data?: Buffer): Promise<string> {
  const res = await admin.upload([{ name, data: data ?? (await makeImage()) }], { json: true, allowDuplicates: true });
  const photoId = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 30));
  }
  return photoId;
}
async function publish(key: string, caption: string, alt: string, visibility = "public"): Promise<void> {
  const path = `/admin/photos/${id[key]}/post`;
  await admin.postWithCsrf(path, { caption, alt_text: alt, visibility }, path);
}
/** Filenames of what the Library shows for these filters, in the order shown. */
async function find(query: Record<string, string> = {}): Promise<string[]> {
  const qs = new URLSearchParams(query).toString();
  const res = await admin.getJson<{ photos: { filename: string }[] }>(`/admin/photos${qs ? `?${qs}` : ""}`);
  return res.photos.map((p) => p.filename).sort();
}

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  id.beach = await add("sunset-beach.jpg");
  id.harbour = await add("harbour.jpg");
  id.trip = await add("unposted-trip.jpg");
  id.plain = await add("plain.jpg");
  id.odd = await add("100%_odd.jpg");
  id.bad = await add("broken.jpg", await makeTruncatedJpeg());
  await publish("beach", "Golden hour #Sunset", "A beach at dusk");
  await publish("harbour", "Boats #harbour", "Fishing boats at SUNSET", "unlisted");
  const res = await admin.postWithCsrf("/admin/albums", { title: "Trip" }, "/admin/albums");
  tripAlbum = res.headers.get("location")!.split("/").pop()!;
  await admin.postWithCsrf(`/admin/albums/${tripAlbum}/photos`, { photo_ids: [id.beach, id.trip].join(",") }, `/admin/albums/${tripAlbum}`);
  await admin.postWithCsrf("/admin/albums", { title: "Other" }, "/admin/albums");
});
afterAll(async () => site.stop());

const ALL = ["100%_odd.jpg", "broken.jpg", "harbour.jpg", "plain.jpg", "sunset-beach.jpg", "unposted-trip.jpg"];

describe("the Library filters", () => {
  it("show everything with no filters, and the same as before for JSON", async () => {
    expect(await find()).toEqual(ALL);
    expect(await find({ q: "", album: "", tag: "", state: "", posted: "" })).toEqual(ALL);
  });

  it("search the file name, the caption and the alt text, ignoring case", async () => {
    expect(await find({ q: "BEACH" })).toEqual(["sunset-beach.jpg"]); // file name
    expect(await find({ q: "golden hour" })).toEqual(["sunset-beach.jpg"]); // caption
    expect(await find({ q: "fishing" })).toEqual(["harbour.jpg"]); // alt text
    expect(await find({ q: "sunset" })).toEqual(["harbour.jpg", "sunset-beach.jpg"]); // name, caption and alt, once each
    expect(await find({ q: "nothing like this" })).toEqual([]);
  });

  it("treat what is typed as plain text: LIKE wildcards and quotes are not special", async () => {
    expect(await find({ q: "%" })).toEqual(["100%_odd.jpg"]);
    expect(await find({ q: "_" })).toEqual(["100%_odd.jpg"]);
    expect(await find({ q: "100%_" })).toEqual(["100%_odd.jpg"]);
    expect(await find({ q: "' OR 1=1 --" })).toEqual([]);
    expect(await find({ q: "\\" })).toEqual([]);
  });

  it("narrow to an album", async () => {
    expect(await find({ album: tripAlbum })).toEqual(["sunset-beach.jpg", "unposted-trip.jpg"]);
    const other = (await admin.getJson<{ albums: { id: string; title: string }[] }>("/admin/albums")).albums.find((a) => a.title === "Other")!;
    expect(await find({ album: other.id })).toEqual([]);
    expect(await find({ album: "no-such-album" })).toEqual([]);
  });

  it("narrow to a tag, with or without the #, whatever the case", async () => {
    expect(await find({ tag: "sunset" })).toEqual(["sunset-beach.jpg"]);
    expect(await find({ tag: "#SUNSET" })).toEqual(["sunset-beach.jpg"]);
    expect(await find({ tag: "harbour" })).toEqual(["harbour.jpg"]); // Unlisted posts count: this is the owner's view
    expect(await find({ tag: "unused" })).toEqual([]);
  });

  it("narrow to a state, and ignore a state that does not exist", async () => {
    expect(await find({ state: "failed" })).toEqual(["broken.jpg"]);
    expect(await find({ state: "ready" })).toEqual(ALL.filter((n) => n !== "broken.jpg"));
    expect(await find({ state: "processing" })).toEqual([]);
    expect(await find({ state: "bogus" })).toEqual(ALL);
  });

  it("narrow to posted or not posted", async () => {
    expect(await find({ posted: "posted" })).toEqual(["harbour.jpg", "sunset-beach.jpg"]);
    expect(await find({ posted: "unposted" })).toEqual(["100%_odd.jpg", "broken.jpg", "plain.jpg", "unposted-trip.jpg"]);
    expect(await find({ posted: "whatever" })).toEqual(ALL);
  });

  it("combine, all of them at once", async () => {
    expect(await find({ album: tripAlbum, posted: "unposted" })).toEqual(["unposted-trip.jpg"]);
    expect(await find({ album: tripAlbum, posted: "posted" })).toEqual(["sunset-beach.jpg"]);
    expect(await find({ q: "sunset", posted: "posted", tag: "harbour" })).toEqual(["harbour.jpg"]);
    expect(await find({ q: "sunset", album: tripAlbum, state: "ready", tag: "sunset", posted: "posted" })).toEqual(["sunset-beach.jpg"]);
    expect(await find({ q: "sunset", album: tripAlbum, tag: "harbour" })).toEqual([]);
  });

  it("keep the filters in the page: values filled in, a count, and the text escaped", async () => {
    const html = await (await admin.get(`/admin?q=${encodeURIComponent('"><script>x</script>')}&state=ready&posted=posted`)).text();
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain('value="&#34;&#62;&#60;script&#62;x&#60;/script&#62;"');
    expect(html).toMatch(/<option value="ready" selected>/);
    expect(html).toMatch(/<option value="posted" selected>/);
    expect(html).toContain("No photos match these filters");
    const some = await (await admin.get(`/admin?album=${tripAlbum}`)).text();
    expect(some).toMatch(/Showing 2 of 6 photos/);
    expect(some).toContain("unposted-trip.jpg");
    expect(some).not.toContain("plain.jpg");
    expect((await (await admin.get("/admin")).text())).toMatch(/Showing 6 of 6 photos/);
  });

  it("need the owner like the rest of the Library", async () => {
    expect((await new Browser(site).get("/admin?q=beach")).status).toBe(302);
  });

  it("use only SQL: no search engine library and no full-text tables", async () => {
    const { readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).filter((d) => /lunr|flexsearch|minisearch|meili|typesense|elastic|algolia|fuse/i.test(d))).toEqual([]);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(`${site.dataDir}/app.sqlite`, { readOnly: true });
    const virtual = db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%VIRTUAL TABLE%'").all();
    db.close();
    expect(virtual).toEqual([]);
  });
});
