import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type Delivery, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

type Json = Record<string, any>;
const AP = { accept: "application/activity+json" };
const PUBLIC_FORMS = ["as:Public", "Public", "https://www.w3.org/ns/activitystreams#Public"];
const hasPublic = (v: unknown) => [v].flat().some((x) => PUBLIC_FORMS.includes(String(x)));

let site: TestSite;
let admin: Browser;
let bob: FediverseServer;

const actorKeyPem = async () =>
  ((await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;

async function upload(name: string): Promise<string> {
  const res = await admin.upload([{ name, data: await makeImage({ exif: true }) }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return id;
}
const postPath = (id: string) => `/admin/photos/${id}/post`;
async function publish(photoId: string, form: Record<string, string>): Promise<void> {
  expect((await admin.postWithCsrf(postPath(photoId), form, postPath(photoId))).status).toBe(302);
}
const postOf = async (photoId: string) =>
  (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((p) => p.id === photoId)!.post;
const followers = async () =>
  (await admin.getJson<{ followers: { actorId: string; handle: string }[] }>("/admin/followers")).followers;

const isCreate = (d: Delivery) => d.activity.type === "Create";
const verified = (d: Delivery) => {
  expect(d.signatureValid, "HTTP signature").toBe(true);
  expect(d.digestValid, "Digest header").toBe(true);
  expect(d.keyId).toBe("https://photos.test/users/ansel#main-key");
};

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  bob = await startFediverseServer("bob", actorKeyPem);
});
afterAll(async () => {
  await bob.close();
  await site.stop();
});

describe("following", () => {
  it("rejects a Follow that is not signed", async () => {
    const res = await fetch(`${site.baseUrl}/users/ansel/inbox`, {
      method: "POST",
      headers: { "content-type": "application/activity+json" },
      body: JSON.stringify({ "@context": "https://www.w3.org/ns/activitystreams", id: `${bob.origin}/f/x`, type: "Follow", actor: bob.actorId, object: "https://photos.test/users/ansel" }),
    });
    expect(res.status).toBe(401);
    expect(await followers()).toHaveLength(0);
  });

  it("accepts a signed Follow, answers with a signed Accept, and lists the follower", async () => {
    const res = await bob.follow(site, { id: `${bob.origin}/follows/first` });
    expect(res.status).toBe(202);
    const accept = await bob.waitFor((d) => d.activity.type === "Accept");
    verified(accept);
    expect(accept.activity.actor).toBe("https://photos.test/users/ansel");
    const followed = typeof accept.activity.object === "string" ? accept.activity.object : accept.activity.object.id;
    expect(followed).toBe(`${bob.origin}/follows/first`);
    const list = await followers();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ actorId: bob.actorId });
    expect(list[0]!.handle).toBe(`@bob@${new URL(bob.origin).host}`);
  });

  it("lists followers on the admin page", async () => {
    const html = await (await admin.get("/admin/followers")).text();
    expect(html).toContain(`@bob@${new URL(bob.origin).host}`);
    expect((await new Browser(site).get("/admin/followers")).status).toBe(302);
  });

  it("exposes the followers collection to other servers", async () => {
    const col = (await (await site.fetch("/users/ansel/followers", { headers: AP })).json()) as Json;
    expect(col.totalItems).toBe(1);
  });

  it("treats a repeated Follow as the same follower", async () => {
    const before = bob.ofType("Accept").length;
    expect((await bob.follow(site, { id: `${bob.origin}/follows/second` })).status).toBe(202);
    for (let i = 0; i < 100 && bob.ofType("Accept").length === before; i++) await new Promise((r) => setTimeout(r, 40));
    expect(bob.ofType("Accept").length).toBe(before + 1);
    expect(await followers()).toHaveLength(1);
  });

  it("ignores a Follow aimed at someone else", async () => {
    const other = await startFediverseServer("carol", actorKeyPem);
    try {
      expect((await other.follow(site, { object: "https://photos.test/users/nobody" })).status).toBe(202);
      expect(await other.quietFor((d) => d.activity.type === "Accept")).toBe(true);
      expect((await followers()).map((f) => f.actorId)).not.toContain(other.actorId);
    } finally {
      await other.close();
    }
  });
});

describe("publishing Posts", () => {
  let photoId: string;
  let postId: string;

  it("delivers a Create with a single Note and Image to followers", async () => {
    photoId = await upload("harbour.jpg");
    await publish(photoId, { caption: "Harbour at dawn #Harbour #Dawn", alt_text: "Boats at anchor", visibility: "public" });
    postId = (await postOf(photoId))!.id;
    const d = await bob.waitFor(isCreate);
    verified(d);
    const a = d.activity;
    expect(a.actor).toBe("https://photos.test/users/ansel");
    expect(a.id).toContain(`https://photos.test/posts/${postId}`);
    expect(hasPublic(a.to)).toBe(true);
    const note = a.object as Json;
    expect(note).toMatchObject({ type: "Note", id: `https://photos.test/posts/${postId}`, attributedTo: "https://photos.test/users/ansel" });
    expect(note.url).toBe(`https://photos.test/photos/${photoId}`);
    expect(note.content).toContain("Harbour at dawn");
    expect(note.content).toContain('rel="tag"');
    const images = [note.attachment].flat();
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ type: "Image", mediaType: "image/jpeg", name: "Boats at anchor" });
    expect(images[0].url).toMatch(/^https:\/\/photos\.test\/media\/[0-9a-f]{32}\.jpg$/);
    expect([note.tag].flat().map((t: Json) => [t.type, t.name])).toEqual([["Hashtag", "#Harbour"], ["Hashtag", "#Dawn"]]);
  });

  it("delivers an Update when the Post is edited", async () => {
    await publish(photoId, { caption: "Harbour at dawn, edited #Harbour", alt_text: "Boats at anchor", visibility: "public" });
    const d = await bob.waitFor((x) => x.activity.type === "Update" && x.activity.object?.type === "Note");
    verified(d);
    expect(d.activity.object.id).toBe(`https://photos.test/posts/${postId}`);
    expect(d.activity.object.content).toContain("edited");
    expect(d.activity.object.updated).toBeTruthy();
  });

  it("maps Unlisted to followers-only addressing with Public in cc", async () => {
    const id = await upload("quiet.jpg");
    await publish(id, { caption: "quiet one", alt_text: "alt", visibility: "unlisted" });
    const post = (await postOf(id))!;
    const d = await bob.waitFor((x) => isCreate(x) && x.activity.object?.id === `https://photos.test/posts/${post.id}`);
    expect(hasPublic(d.activity.to)).toBe(false);
    expect(hasPublic(d.activity.cc)).toBe(true);
    expect(hasPublic(d.activity.object.to)).toBe(false);
    expect(hasPublic(d.activity.object.cc)).toBe(true);
  });

  it("delivers a Delete when the Post is deleted, and then serves a Tombstone", async () => {
    const res = await admin.postWithCsrf(`${postPath(photoId)}/delete`, {}, postPath(photoId));
    expect(res.status).toBe(302);
    const d = await bob.waitFor((x) => x.activity.type === "Delete" && JSON.stringify(x.activity.object).includes(postId));
    verified(d);
    expect(d.activity.actor).toBe("https://photos.test/users/ansel");

    const ap = await site.fetch(`/posts/${postId}`, { headers: AP });
    expect(ap.status).toBe(410);
    const body = (await ap.json()) as Json;
    expect(body.type).toBe("Tombstone");
    expect(body.id).toBe(`https://photos.test/posts/${postId}`);
    expect(["Note", "as:Note"]).toContain(body.formerType);
    const html = await site.fetch(`/posts/${postId}`, { headers: { accept: "text/html" } });
    expect(html.status).toBe(410);
  });

  it("delivers a Delete when a posted Photo is deleted", async () => {
    const id = await upload("doomed.jpg");
    await publish(id, { caption: "doomed", alt_text: "alt", visibility: "public" });
    const post = (await postOf(id))!;
    await bob.waitFor((x) => isCreate(x) && x.activity.object?.id === `https://photos.test/posts/${post.id}`);
    const res = await admin.postWithCsrf(`/admin/photos/${id}/delete`, { confirm: "delete" }, `/admin/photos/${id}/delete`);
    expect(res.status).toBe(302);
    await bob.waitFor((x) => x.activity.type === "Delete" && JSON.stringify(x.activity.object).includes(post.id));
    const ap = await site.fetch(`/posts/${post.id}`, { headers: AP });
    expect(ap.status).toBe(410);
  });

  it("sends nothing for Photos that are not posted", async () => {
    const before = bob.received.length;
    const id = await upload("private.jpg");
    await admin.postWithCsrf(`/admin/photos/${id}/taken-at`, { taken_at: "2024-01-02T03:04" }, "/admin");
    await new Promise((r) => setTimeout(r, 800));
    expect(bob.received.length).toBe(before);
    expect((await site.fetch(`/posts/${id}`, { headers: AP })).status).toBe(404);
  });
});

describe("profile changes", () => {
  it("delivers an Update of the actor to followers", async () => {
    const res = await admin.postMultipart("/admin/profile", {
      display_name: "Ansel Federated",
      bio: "Now with followers",
      discoverable: "on",
      indexable: "on",
    });
    expect(res.status).toBe(302);
    const d = await bob.waitFor((x) => x.activity.type === "Update" && x.activity.object?.type === "Person");
    verified(d);
    expect(d.activity.object).toMatchObject({ id: "https://photos.test/users/ansel", name: "Ansel Federated" });
  });
});

describe("unfollowing", () => {
  it("stops deliveries after an Undo of the Follow", async () => {
    expect((await bob.unfollow(site, `${bob.origin}/follows/second`)).status).toBe(202);
    for (let i = 0; i < 100 && (await followers()).length > 0; i++) await new Promise((r) => setTimeout(r, 40));
    expect(await followers()).toHaveLength(0);
    const before = bob.received.length;
    const id = await upload("after.jpg");
    await publish(id, { caption: "after unfollow", alt_text: "alt", visibility: "public" });
    await new Promise((r) => setTimeout(r, 800));
    expect(bob.received.length).toBe(before);
  });
});

beforeEach(() => undefined);
