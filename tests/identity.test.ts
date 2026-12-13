import { createPublicKey } from "node:crypto";
import { Note, Person } from "@fedify/vocab";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Browser,
  createOwner,
  signedGet,
  startTestSite,
  type TestSite,
} from "./harness/app.js";
import { makeImage } from "./harness/images.js";

const AP = { accept: "application/activity+json" };
const HTML = { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" };

type Json = Record<string, any>;

/** Fedify compacts the Public audience IRI; remote servers treat all three spellings as the same thing. */
const PUBLIC_FORMS = ["as:Public", "Public", "https://www.w3.org/ns/activitystreams#Public"];
const addressedPublic = (v: unknown) => [v].flat().some((x) => PUBLIC_FORMS.includes(String(x)));

let site: TestSite;
let admin: Browser;

const getJson = async (path: string, headers: Record<string, string> = AP): Promise<{ status: number; body: Json }> => {
  const res = await site.fetch(path, { headers });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
};
const actor = async () => (await getJson("/users/ansel")).body;

async function upload(name: string): Promise<string> {
  const res = await admin.upload([{ name, data: await makeImage({ exif: true }) }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const photos = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos;
    if (photos.find((p) => p.id === id)!.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return id;
}
async function postPhoto(id: string, form: Record<string, string>): Promise<void> {
  const path = `/admin/photos/${id}/post`;
  expect((await admin.postWithCsrf(path, form, path)).status).toBe(302);
}
const postOf = async (photoId: string) =>
  (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((p) => p.id === photoId)!.post!;

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
});
afterAll(async () => {
  await site.stop();
});

describe("WebFinger and the actor", () => {
  it("resolves the Handle through WebFinger to the actor", async () => {
    const res = await site.fetch("/.well-known/webfinger?resource=acct:ansel@photos.test", {
      headers: { accept: "application/jrd+json" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.subject).toBe("acct:ansel@photos.test");
    const self = body.links.find((l: Json) => l.rel === "self");
    expect(self).toMatchObject({ href: "https://photos.test/users/ansel", type: "application/activity+json" });
  });

  it("does not answer for other users or other hosts", async () => {
    for (const resource of ["acct:nobody@photos.test", "acct:ansel@elsewhere.test"]) {
      const res = await site.fetch(`/.well-known/webfinger?resource=${resource}`);
      expect(res.status).toBe(404);
    }
  });

  it("serves the actor to a remote server's signed request", async () => {
    const url = site.baseUrl + "/users/ansel";
    const res = await fetch(url, signedGet(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/activity\+json|ld\+json/);
    const body = (await res.json()) as Json;
    expect(body.id).toBe("https://photos.test/users/ansel");
  });

  it("describes a Person with the Handle, inbox and keys", async () => {
    const a = await actor();
    expect(a.type).toBe("Person");
    expect(a.preferredUsername).toBe("ansel");
    expect(a.inbox).toBe("https://photos.test/users/ansel/inbox");
    expect(a.endpoints?.sharedInbox).toBe("https://photos.test/inbox");
    expect(a.manuallyApprovesFollowers).toBe(false);
    expect(a.publicKey.owner).toBe("https://photos.test/users/ansel");
    expect(a.publicKey.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(() => createPublicKey(a.publicKey.publicKeyPem)).not.toThrow();
    const methods = [a.assertionMethod].flat();
    expect(methods.length).toBeGreaterThanOrEqual(1);
  });

  it("is valid ActivityPub that a Fedify-based server can parse, with a usable public key", async () => {
    const parsed = await Person.fromJsonLd(await actor());
    expect(parsed.preferredUsername?.toString()).toBe("ansel");
    expect(parsed.inboxId?.href).toBe("https://photos.test/users/ansel/inbox");
    const key = await parsed.getPublicKey();
    expect(key?.ownerId?.href).toBe("https://photos.test/users/ansel");
    expect(key?.publicKey?.algorithm.name).toBe("RSASSA-PKCS1-v1_5");
  });

  it("answers 404 for an unknown actor, as AP and as HTML", async () => {
    expect((await getJson("/users/nobody")).status).toBe(404);
    expect((await site.fetch("/users/nobody", { headers: HTML })).status).toBe(404);
  });
});

describe("keys", () => {
  it("are generated once and survive restarts", async () => {
    const first = (await actor()).publicKey.publicKeyPem;
    expect((await actor()).publicKey.publicKeyPem).toBe(first);
    await site.restart();
    expect((await actor()).publicKey.publicKeyPem).toBe(first);
  });

  it("are not available before an owner exists", async () => {
    const empty = await startTestSite({ hostname: "empty.test" });
    try {
      const res = await empty.fetch("/users/ansel", { headers: AP });
      expect(res.status).toBe(404);
    } finally {
      await empty.stop();
    }
  });
});

describe("NodeInfo", () => {
  it("is discoverable and minimal, with no usage statistics", async () => {
    const wellKnown = (await (await site.fetch("/.well-known/nodeinfo")).json()) as Json;
    const link = wellKnown.links.find((l: Json) => String(l.rel).endsWith("/schema/2.1"));
    expect(link.href).toBe("https://photos.test/nodeinfo/2.1");
    const res = await site.fetch("/nodeinfo/2.1");
    expect(res.status).toBe(200);
    const info = (await res.json()) as Json;
    expect(info.version).toBe("2.1");
    expect(info.software.name).toMatch(/^[a-z0-9-]+$/);
    expect(info.protocols).toEqual(["activitypub"]);
    expect(info.openRegistrations).toBe(false);
    expect(info.usage.localPosts).toBeUndefined();
    expect(info.usage.localComments).toBeUndefined();
    expect(info.usage.users).toEqual({});
    expect(JSON.stringify(info)).not.toMatch(/ansel|owner@/);
  });
});

describe("profile", () => {
  it("defaults to the fediverse name, discoverable and indexable", async () => {
    const a = await actor();
    expect(a.name).toBe("ansel");
    expect(a.discoverable).toBe(true);
    expect(a.indexable).toBe(true);
  });

  it("requires the owner to sign in", async () => {
    expect((await new Browser(site).get("/admin/profile")).status).toBe(302);
    const res = await new Browser(site).post("/admin/profile", { display_name: "Hacker" });
    expect(res.status).toBe(403);
  });

  it("shows edits in the actor document", async () => {
    const res = await admin.postMultipart("/admin/profile", {
      display_name: "Ansel A.",
      bio: "Photographs of <b>quiet</b> places.\n\nSecond paragraph.",
      link1_label: "Portfolio",
      link1_url: "https://example.org/portfolio",
      link2_label: "Mastodon",
      link2_url: "https://mastodon.example/@ansel",
    });
    expect(res.status).toBe(302);
    const a = await actor();
    expect(a.name).toBe("Ansel A.");
    expect(a.summary).toBe("<p>Photographs of &#60;b&#62;quiet&#60;/b&#62; places.</p><p>Second paragraph.</p>");
    const fields = [a.attachment].flat().filter(Boolean);
    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({ type: "PropertyValue", name: "Portfolio" });
    expect(fields[0].value).toContain('rel="me');
    expect(fields[0].value).toContain('href="https://example.org/portfolio"');
  });

  it("lets the owner turn off discoverable and indexable", async () => {
    await admin.postMultipart("/admin/profile", { display_name: "Ansel A." });
    const a = await actor();
    expect(a.discoverable).toBe(false);
    expect(a.indexable).toBe(false);
    await admin.postMultipart("/admin/profile", { display_name: "Ansel A.", discoverable: "on", indexable: "on" });
    expect((await actor()).discoverable).toBe(true);
  });

  it("stores an avatar and a header image and publishes their URLs", async () => {
    const res = await admin.postMultipart(
      "/admin/profile",
      { display_name: "Ansel A.", discoverable: "on", indexable: "on" },
      [
        { field: "avatar", name: "me.png", data: await makeImage({ width: 800, height: 600, format: "png" }) },
        { field: "header", name: "banner.jpg", data: await makeImage({ width: 3000, height: 1000 }) },
      ],
    );
    expect(res.status).toBe(302);
    const a = await actor();
    expect(a.icon.url).toMatch(/^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
    expect(a.image.url).toMatch(/^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
    const sharp = (await import("sharp")).default;
    const avatar = await site.fetch(new URL(a.icon.url).pathname);
    expect(avatar.status).toBe(200);
    const am = await sharp(Buffer.from(await avatar.arrayBuffer())).metadata();
    expect([am.width, am.height]).toEqual([400, 400]);
    const header = await site.fetch(new URL(a.image.url).pathname);
    const hm = await sharp(Buffer.from(await header.arrayBuffer())).metadata();
    expect([hm.width, hm.height]).toEqual([1500, 500]);
  });

  it("keeps the existing images when a later edit does not upload new ones", async () => {
    const before = (await actor()).icon.url;
    await admin.postMultipart("/admin/profile", { display_name: "Renamed", discoverable: "on", indexable: "on" });
    expect((await actor()).icon.url).toBe(before);
    await admin.postMultipart("/admin/profile", {
      display_name: "Renamed",
      discoverable: "on",
      indexable: "on",
      remove_avatar: "on",
    });
    expect((await actor()).icon).toBeUndefined();
  });

  it("validates input", async () => {
    const bad = async (fields: Record<string, string>) =>
      (await admin.postMultipart("/admin/profile", { display_name: "Ansel", ...fields })).status;
    expect(await bad({ display_name: "x".repeat(101) })).toBe(400);
    expect(await bad({ bio: "x".repeat(501) })).toBe(400);
    expect(await bad({ link1_url: "javascript:alert(1)", link1_label: "x" })).toBe(400);
    expect(await bad({ link1_url: "https://ok.example", link1_label: "" })).toBe(400);
    expect(await bad({ link1_url: "not a url", link1_label: "x" })).toBe(400);
    const notImage = await admin.postMultipart("/admin/profile", { display_name: "Ansel" }, [
      { field: "avatar", name: "x.png", data: Buffer.from("nope") },
    ]);
    expect(notImage.status).toBe(400);
    expect((await actor()).name).not.toBe("x".repeat(101));
  });
});

describe("rel=me verification of profile links", () => {
  async function waitChecked(label: string): Promise<{ label: string; url: string; verified: boolean; checked: boolean }> {
    for (let i = 0; i < 100; i++) {
      const { links } = await admin.getJson<{ links: { label: string; url: string; verified: boolean; checked: boolean }[] }>("/admin/profile");
      const found = links.find((l) => l.label === label);
      if (found?.checked) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("link was not checked");
  }

  it("marks a link verified when the page links back with rel=me", async () => {
    site.remote.respondWith("/about-good", 200,
      '<html><body><a rel="me nofollow" href="https://photos.test/users/ansel">my photos</a></body></html>', "text/html");
    site.remote.respondWith("/about-bad", 200, '<html><body><a href="https://photos.test/users/ansel">no rel</a></body></html>', "text/html");
    site.remote.respondWith("/about-other", 200, '<html><link rel="me" href="https://elsewhere.test/users/someone"></html>', "text/html");
    const res = await admin.postMultipart("/admin/profile", {
      display_name: "Ansel",
      discoverable: "on",
      indexable: "on",
      link1_label: "Good",
      link1_url: `${site.remote.origin}/about-good`,
      link2_label: "Bad",
      link2_url: `${site.remote.origin}/about-bad`,
      link3_label: "Other",
      link3_url: `${site.remote.origin}/about-other`,
    });
    expect(res.status).toBe(302);
    expect((await waitChecked("Good")).verified).toBe(true);
    expect((await waitChecked("Bad")).verified).toBe(false);
    expect((await waitChecked("Other")).verified).toBe(false);
  });

  it("shows verified links on the public profile page with rel=me", async () => {
    const html = await (await site.fetch("/users/ansel", { headers: HTML })).text();
    expect(html).toMatch(new RegExp(`<a[^>]*rel="me[^"]*"[^>]*href="${site.remote.origin}/about-good"`));
    expect(html).toContain("Verified");
  });

  it("can be re-checked on demand", async () => {
    site.remote.respondWith("/about-bad", 200,
      '<html><a rel="me" href="https://photos.test/users/ansel/">now links back</a></html>', "text/html");
    expect((await admin.postWithCsrf("/admin/profile/verify", {}, "/admin/profile")).status).toBe(302);
    for (let i = 0; i < 100; i++) {
      const { links } = await admin.getJson<{ links: { label: string; verified: boolean }[] }>("/admin/profile");
      if (links.find((l) => l.label === "Bad")?.verified) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("link was not re-verified");
  });

  it("never contacts private network addresses by default", async () => {
    const strict = await startTestSite({ hostname: "strict.test", allowPrivateNetworks: false });
    try {
      expect(createOwner(strict).status).toBe(0);
      const b = new Browser(strict);
      expect((await b.login()).status).toBe(302);
      strict.remote.respondWith("/me", 200, '<a rel="me" href="https://strict.test/users/ansel">x</a>', "text/html");
      const before = strict.remote.received.length;
      await b.postMultipart("/admin/profile", {
        display_name: "Ansel",
        link1_label: "Local",
        link1_url: `${strict.remote.origin}/me`,
      });
      let link: { checked: boolean; verified: boolean } | undefined;
      for (let i = 0; i < 100 && !link?.checked; i++) {
        link = (await b.getJson<{ links: { checked: boolean; verified: boolean }[] }>("/admin/profile")).links[0];
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(link).toMatchObject({ checked: true, verified: false });
      expect(strict.remote.received.length).toBe(before);
    } finally {
      await strict.stop();
    }
  });
});

describe("the same URL serves HTML or ActivityPub", () => {
  it("serves a profile page at the actor URL", async () => {
    const res = await site.fetch("/users/ansel", { headers: HTML });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("@ansel@photos.test");
    expect(html).toContain("<h1>Ansel</h1>");
    expect(html).toContain('rel="alternate" type="application/activity+json" href="https://photos.test/users/ansel"');
    expect(html).not.toMatch(/<script(?![^>]*application\/ld\+json)/i); // no code; the JSON-LD data block is not code
  });

  it("shows the Handle in the site header", async () => {
    const html = await (await site.fetch("/", { headers: HTML })).text();
    expect(html).toContain('href="/users/ansel"');
    expect(html).toContain("@ansel@photos.test");
  });

  it("serves a Post as an HTML photo page or as an ActivityPub Note", async () => {
    const photoId = await upload("note.jpg");
    await postPhoto(photoId, { caption: "Harbour at dawn #Harbour #Dawn", alt_text: "Boats at anchor", visibility: "public" });
    const post = await postOf(photoId);
    const url = `/posts/${post.id}`;

    const note = await getJson(url);
    expect(note.status).toBe(200);
    expect(note.body).toMatchObject({
      type: "Note",
      id: `https://photos.test/posts/${post.id}`,
      attributedTo: "https://photos.test/users/ansel",
      url: `https://photos.test/photos/${photoId}`,
    });
    expect(note.body.content).toContain("Harbour at dawn");
    const attachment = [note.body.attachment].flat()[0];
    expect(attachment).toMatchObject({ type: "Image", mediaType: "image/jpeg", name: "Boats at anchor" });
    expect(attachment.url).toMatch(/^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
    const tags = [note.body.tag].flat();
    expect(tags.map((t: Json) => t.name)).toEqual(["#Harbour", "#Dawn"]);
    expect(tags[0]).toMatchObject({ type: "Hashtag", href: "https://photos.test/tags/harbour" });
    expect(addressedPublic(note.body.to)).toBe(true);

    const parsedNote = await Note.fromJsonLd(note.body);
    expect(parsedNote.attributionId?.href).toBe("https://photos.test/users/ansel");
    const parsedTags: string[] = [];
    for await (const tag of parsedNote.getTags()) parsedTags.push(tag.name?.toString() ?? "");
    expect(parsedTags).toEqual(["#Harbour", "#Dawn"]);

    const html = await site.fetch(url, { headers: HTML });
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    const page = await html.text();
    expect(page).toContain("Harbour at dawn");

    const photoPage = await (await site.fetch(`/photos/${photoId}`, { headers: HTML })).text();
    expect(photoPage).toContain(
      `<link rel="alternate" type="application/activity+json" href="https://photos.test/posts/${post.id}">`,
    );
  });

  it("addresses Unlisted Posts to followers with Public in cc", async () => {
    const photoId = await upload("quiet.jpg");
    await postPhoto(photoId, { caption: "quiet", alt_text: "alt", visibility: "unlisted" });
    const { body } = await getJson(`/posts/${(await postOf(photoId)).id}`);
    expect(addressedPublic(body.cc)).toBe(true);
    expect(addressedPublic(body.to)).toBe(false);
  });

  it("marks decorative photos without alt text on the attachment", async () => {
    const photoId = await upload("deco.jpg");
    await postPhoto(photoId, { caption: "", alt_text: "", decorative: "on", visibility: "public" });
    const { body } = await getJson(`/posts/${(await postOf(photoId)).id}`);
    expect([body.attachment].flat()[0].name).toBeUndefined();
  });
});

describe("opaque, permanent IDs", () => {
  it("keeps a Post's ID when it is edited, and never reuses it after delete and re-post", async () => {
    const photoId = await upload("ids.jpg");
    await postPhoto(photoId, { caption: "first", alt_text: "alt", visibility: "public" });
    const first = (await postOf(photoId)).id;
    expect(first).toMatch(/^[A-Za-z0-9_-]{12}$/);
    await postPhoto(photoId, { caption: "edited", alt_text: "alt", visibility: "public" });
    expect((await postOf(photoId)).id).toBe(first);
    const edited = await getJson(`/posts/${first}`);
    expect(edited.body.content).toContain("edited");
    expect(edited.body.id).not.toMatch(/ids|edited|first|jpg/i);

    await admin.postWithCsrf(`/admin/photos/${photoId}/post/delete`, {}, `/admin/photos/${photoId}/post`);
    expect((await getJson(`/posts/${first}`)).status).toBe(410);
    await postPhoto(photoId, { caption: "again", alt_text: "alt", visibility: "public" });
    const second = (await postOf(photoId)).id;
    expect(second).not.toBe(first);
    expect((await getJson(`/posts/${first}`)).status).toBe(410);
  });
});
