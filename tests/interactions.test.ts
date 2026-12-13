import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

type Json = Record<string, any>;
const AP = { accept: "application/activity+json" };
const CONTEXT = "https://www.w3.org/ns/activitystreams";
const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";

let site: TestSite;
let admin: Browser;
let bob: FediverseServer;
let carol: FediverseServer;
let counter = 0;
const next = () => ++counter;

const ourActor = "https://photos.test/users/ansel";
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

interface Posted {
  photoId: string;
  postId: string;
  noteId: string;
}
async function newPost(visibility: "public" | "unlisted" = "public"): Promise<Posted> {
  const photoId = await upload(`p${next()}.jpg`);
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption: "A photo", alt_text: "alt", visibility }, path);
  const post = (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((p) => p.id === photoId)!.post!;
  return { photoId, postId: post.id, noteId: `https://photos.test/posts/${post.id}` };
}

const page = async (photoId: string) => (await site.fetch(`/photos/${photoId}`)).text();
async function pageHas(photoId: string, test: (html: string) => boolean, timeoutMs = 6000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const html = await page(photoId);
    if (test(html)) return html;
    if (Date.now() - start > timeoutMs) throw new Error("page never reached the expected state:\n" + html.slice(html.indexOf("<main>")));
    await new Promise((r) => setTimeout(r, 50));
  }
}
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

const handleOf = (s: FediverseServer, name: string) => `@${name}@${new URL(s.origin).host}`;

const like = (s: FediverseServer, object: string, id = `${s.origin}/likes/${next()}`): Json => ({
  "@context": CONTEXT, id, type: "Like", actor: s.actorId, object,
});
const boost = (s: FediverseServer, object: string, id = `${s.origin}/boosts/${next()}`): Json => ({
  "@context": CONTEXT, id, type: "Announce", actor: s.actorId, object, to: [PUBLIC],
});
const undo = (s: FediverseServer, inner: Json): Json => ({
  "@context": CONTEXT, id: `${s.origin}/undo/${next()}`, type: "Undo", actor: s.actorId, object: inner,
});
function noteJson(s: FediverseServer, name: string, replyTo: string | null, content: string, extra: Json = {}): Json {
  const id = extra.id ?? `${s.origin}/notes/${next()}`;
  return {
    id,
    type: "Note",
    attributedTo: `${s.origin}/users/${name}`,
    inReplyTo: replyTo,
    content,
    url: id.replace("/notes/", "/@notes/"),
    published: new Date().toISOString(),
    to: [PUBLIC],
    cc: [`${s.origin}/users/${name}/followers`, ourActor],
    ...extra,
  };
}
const create = (s: FediverseServer, note: Json, extra: Json = {}): Json => ({
  "@context": CONTEXT, id: `${note.id}/activity`, type: "Create", actor: s.actorId,
  to: note.to, cc: note.cc, object: note, ...extra,
});
const reply = (s: FediverseServer, replyTo: string, content: string, extra: Json = {}) =>
  noteJson(s, "bob", replyTo, content, extra);

async function send(s: FediverseServer, activity: Json): Promise<void> {
  const res = await s.deliver(site, activity);
  expect(res.status).toBe(202);
}

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  bob = await startFediverseServer("bob", actorKeyPem);
  carol = await startFediverseServer("carol", actorKeyPem);
});
afterAll(async () => {
  await bob.close();
  await carol.close();
  await site.stop();
});

describe("likes", () => {
  it("are counted and listed by handle, once per account, and can be undone", async () => {
    const p = await newPost();
    const first = like(bob, p.noteId);
    await send(bob, first);
    let html = await pageHas(p.photoId, (h) => h.includes("<strong>1</strong> like"));
    expect(html).toContain(handleOf(bob, "bob"));
    await send(bob, like(bob, p.noteId)); // the same account liking again changes nothing
    await send(carol, { ...like(carol, p.noteId), actor: carol.actorId });
    html = await pageHas(p.photoId, (h) => h.includes("<strong>2</strong> likes"));
    expect(html).toContain(handleOf(carol, "carol"));
    await send(bob, undo(bob, first));
    html = await pageHas(p.photoId, (h) => h.includes("<strong>1</strong> like") && !h.includes(handleOf(bob, "bob")));
    expect(html).toContain(handleOf(carol, "carol"));
  });

  it("are ignored when they are not about one of our Posts", async () => {
    const p = await newPost();
    await send(bob, like(bob, "https://photos.test/posts/doesnotexist"));
    await send(bob, like(bob, "https://elsewhere.test/notes/1"));
    await settle();
    expect(await page(p.photoId)).not.toMatch(/<strong>\d+<\/strong> like/);
  });

  it("show on Unlisted posts too", async () => {
    const p = await newPost("unlisted");
    await send(bob, like(bob, p.noteId));
    await pageHas(p.photoId, (h) => h.includes("<strong>1</strong> like"));
  });
});

describe("boosts", () => {
  it("are counted and listed separately from likes, and can be undone", async () => {
    const p = await newPost();
    const b = boost(bob, p.noteId);
    await send(bob, b);
    const html = await pageHas(p.photoId, (h) => h.includes("<strong>1</strong> boost"));
    expect(html).not.toMatch(/<strong>\d+<\/strong> like/);
    expect(html).toContain(handleOf(bob, "bob"));
    await send(bob, undo(bob, b));
    await pageHas(p.photoId, (h) => !h.includes("boost"));
  });
});

describe("replies", () => {
  it("are shown as plain text with the author and a link to the original", async () => {
    const p = await newPost();
    const note = reply(bob, p.noteId, '<p>Lovely light, <a href="https://photos.test/users/ansel" class="u-url mention">@<span>ansel</span></a>! :blobcat:</p><p>Second line<br>third</p>');
    await send(bob, create(bob, note));
    const html = await pageHas(p.photoId, (h) => h.includes("Lovely light"));
    expect(html).toContain("Lovely light, @ansel! :blobcat:");
    expect(html).toContain("Second line");
    expect(html).toContain(handleOf(bob, "bob"));
    expect(html).toContain(`href="${note.url}"`);
    expect(html).not.toMatch(/<span>ansel<\/span>/);
  });

  it("are sanitised: markup, scripts and remote media never reach the page", async () => {
    const p = await newPost();
    const evil =
      '<p>hi <script>alert(1)</script><style>p{display:none}</style><b>bold</b> &lt;i&gt;x&lt;/i&gt; ' +
      '<img src="http://evil.example/track.png" onerror="alert(2)"><a href="javascript:alert(3)">click</a> &amp; &#128512;</p>';
    const note = reply(bob, p.noteId, evil, {
      attachment: [{ type: "Image", mediaType: "image/png", url: `${bob.origin}/media/big.png`, name: "remote" }],
    });
    await send(bob, create(bob, note));
    const html = await pageHas(p.photoId, (h) => h.includes("hi "));
    const replies = html.slice(html.indexOf('class="replies"'));
    expect(replies).not.toContain("<script");
    expect(replies).not.toContain("alert(");
    expect(replies).not.toContain("display:none");
    expect(replies).not.toMatch(/<b>|<i>|<img[^>]*evil|onerror|javascript:/);
    expect(replies).toContain("bold");
    expect(replies).toContain("&#60;i&#62;x&#60;/i&#62;");
    expect(replies).toContain("😀");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain(bob.origin + "/media/");
    await settle(300);
    expect(bob.strayGets.filter((g) => g.includes("/media/") || g.includes("track"))).toEqual([]);
  });

  it("thread under the reply they answer", async () => {
    const p = await newPost();
    const top = reply(bob, p.noteId, "<p>top level</p>");
    await send(bob, create(bob, top));
    await pageHas(p.photoId, (h) => h.includes("top level"));
    const child = noteJson(carol, "carol", top.id, "<p>child answer</p>");
    await send(carol, create(carol, child));
    const grandchild = reply(bob, child.id, "<p>grandchild answer</p>");
    await pageHas(p.photoId, (h) => h.includes("child answer"));
    await send(bob, create(bob, grandchild));
    const html = await pageHas(p.photoId, (h) => h.includes("grandchild answer"));
    const a = html.indexOf("top level");
    const b = html.indexOf("child answer");
    const c = html.indexOf("grandchild answer");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    // Each deeper reply sits inside one more nested list.
    const between = (from: number, to: number) => (html.slice(from, to).match(/<ol/g) ?? []).length;
    expect(between(a, b)).toBeGreaterThanOrEqual(1);
    expect(between(b, c)).toBeGreaterThanOrEqual(1);
  });

  it("only the right audiences are shown: public and unlisted yes, followers-only and direct no", async () => {
    const p = await newPost();
    const pub = reply(bob, p.noteId, "<p>PUBLIC-REPLY</p>");
    const unl = reply(bob, p.noteId, "<p>UNLISTED-REPLY</p>", { to: [`${bob.origin}/users/bob/followers`], cc: [PUBLIC, ourActor] });
    const fol = reply(bob, p.noteId, "<p>FOLLOWERS-ONLY-REPLY</p>", { to: [`${bob.origin}/users/bob/followers`], cc: [ourActor] });
    const dm = reply(bob, p.noteId, "<p>DIRECT-REPLY</p>", { to: [ourActor], cc: [] });
    const nothing = reply(bob, p.noteId, "<p>NO-AUDIENCE-REPLY</p>", { to: [], cc: [] });
    for (const n of [fol, dm, nothing, pub, unl]) await send(bob, create(bob, n));
    const html = await pageHas(p.photoId, (h) => h.includes("PUBLIC-REPLY") && h.includes("UNLISTED-REPLY"));
    for (const hidden of ["FOLLOWERS-ONLY-REPLY", "DIRECT-REPLY", "NO-AUDIENCE-REPLY"]) expect(html).not.toContain(hidden);
  });

  it("are ignored when they answer something that is not ours", async () => {
    const p = await newPost();
    await send(bob, create(bob, reply(bob, "https://elsewhere.test/notes/9", "<p>STRANGER-THREAD</p>")));
    await send(bob, create(bob, reply(bob, `${p.noteId}-nope`, "<p>MISSING-POST</p>")));
    await send(bob, create(bob, noteJson(bob, "bob", null, "<p>NOT-A-REPLY</p>")));
    await settle();
    const html = await page(p.photoId);
    for (const s of ["STRANGER-THREAD", "MISSING-POST", "NOT-A-REPLY"]) expect(html).not.toContain(s);
  });

  it("cannot be forged: the note must come from the signing actor and its own origin", async () => {
    const p = await newPost();
    // Either the server's signature layer (401) or our own checks (202, then dropped) may refuse a forgery;
    // what matters is that the forged content never appears.
    const refused = [202, 401];
    // Signed by bob, but the note claims to be written by carol.
    expect(refused).toContain((await bob.deliver(site, create(bob, noteJson(carol, "carol", p.noteId, "<p>FORGED-AUTHOR</p>")))).status);
    // Signed by bob, but the note lives on another server's origin.
    expect(refused).toContain(
      (await bob.deliver(site, create(bob, noteJson(bob, "bob", p.noteId, "<p>FORGED-ORIGIN</p>", { id: "https://elsewhere.test/notes/77" })))).status,
    );
    // Signed by carol, naming bob as the actor of the activity: rejected by signature checks.
    const res = await carol.deliver(site, create(bob, noteJson(bob, "bob", p.noteId, "<p>IMPERSONATED</p>")));
    expect(res.status).toBe(401);
    await send(bob, create(bob, reply(bob, p.noteId, "<p>GENUINE</p>")));
    const html = await pageHas(p.photoId, (h) => h.includes("GENUINE"));
    for (const s of ["FORGED-AUTHOR", "FORGED-ORIGIN", "IMPERSONATED"]) expect(html).not.toContain(s);
  });

  it("mirror remote edits silently", async () => {
    const p = await newPost();
    const note = reply(bob, p.noteId, "<p>first wording</p>");
    await send(bob, create(bob, note));
    await pageHas(p.photoId, (h) => h.includes("first wording"));
    const edited = { ...note, content: "<p>second wording</p>", updated: new Date().toISOString() };
    await send(bob, { "@context": CONTEXT, id: `${note.id}#update-1`, type: "Update", actor: bob.actorId, to: note.to, cc: note.cc, object: edited });
    const html = await pageHas(p.photoId, (h) => h.includes("second wording"));
    expect(html).not.toContain("first wording");
    expect(html).not.toMatch(/edited/i);
  });

  it("ignore edits that are not from the author", async () => {
    const p = await newPost();
    const note = reply(bob, p.noteId, "<p>original words</p>");
    await send(bob, create(bob, note));
    await pageHas(p.photoId, (h) => h.includes("original words"));
    const hijack = { ...note, attributedTo: carol.actorId, content: "<p>HIJACKED</p>" };
    await send(carol, { "@context": CONTEXT, id: `${carol.origin}/u/1`, type: "Update", actor: carol.actorId, to: note.to, object: hijack });
    await settle();
    const html = await page(p.photoId);
    expect(html).toContain("original words");
    expect(html).not.toContain("HIJACKED");
  });

  it("mirror remote deletes, keeping replies to the deleted one in place", async () => {
    const p = await newPost();
    const top = reply(bob, p.noteId, "<p>about to vanish</p>");
    await send(bob, create(bob, top));
    await pageHas(p.photoId, (h) => h.includes("about to vanish"));
    const child = noteJson(carol, "carol", top.id, "<p>survivor</p>");
    await send(carol, create(carol, child));
    await pageHas(p.photoId, (h) => h.includes("survivor"));

    // Someone else cannot delete it.
    await send(carol, { "@context": CONTEXT, id: `${carol.origin}/d/1`, type: "Delete", actor: carol.actorId, object: top.id });
    await settle(400);
    expect(await page(p.photoId)).toContain("about to vanish");

    await send(bob, { "@context": CONTEXT, id: `${top.id}#delete`, type: "Delete", actor: bob.actorId, object: { id: top.id, type: "Tombstone" } });
    const html = await pageHas(p.photoId, (h) => !h.includes("about to vanish"));
    expect(html).toContain("survivor");
    expect(html).not.toMatch(/deleted|removed/i);
  });
});

describe("lifecycle", () => {
  it("interactions disappear with their Post and do not come back when the photo is posted again", async () => {
    const p = await newPost();
    await send(bob, like(bob, p.noteId));
    await send(bob, create(bob, reply(bob, p.noteId, "<p>soon gone</p>")));
    await pageHas(p.photoId, (h) => h.includes("soon gone") && h.includes("<strong>1</strong> like"));
    const path = `/admin/photos/${p.photoId}/post`;
    await admin.postWithCsrf(`${path}/delete`, {}, path);
    await admin.postWithCsrf(path, { caption: "again", alt_text: "alt", visibility: "public" }, path);
    const html = await page(p.photoId);
    expect(html).not.toContain("soon gone");
    expect(html).not.toMatch(/<strong>\d+<\/strong> like/);
  });

  it("a remote account that deletes itself takes its replies and reactions with it", async () => {
    const p = await newPost();
    await send(carol, like(carol, p.noteId));
    await send(carol, create(carol, noteJson(carol, "carol", p.noteId, "<p>carol was here</p>")));
    await pageHas(p.photoId, (h) => h.includes("carol was here"));
    await send(carol, { "@context": CONTEXT, id: `${carol.origin}/delete-self`, type: "Delete", actor: carol.actorId, object: carol.actorId });
    const html = await pageHas(p.photoId, (h) => !h.includes("carol was here"));
    expect(html).not.toMatch(/<strong>\d+<\/strong> like/);
  });
});
