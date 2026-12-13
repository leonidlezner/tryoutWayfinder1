import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTEXT, create, del, like, note, nextId, OUR_ACTOR, PUBLIC, type Json } from "./harness/activities.js";
import { Browser, createOwner, OWNER, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

const AP = { accept: "application/activity+json" };
const DAY = 24 * 60 * 60 * 1000;

let site: TestSite;
let admin: Browser;
let bob: FediverseServer; // an established account
let newbie: FediverseServer; // an account created yesterday
let ghost: FediverseServer; // a server that does not say when the account was created
let post: { photoId: string; noteId: string };

const keyPem = async () =>
  ((await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;

interface InboxJson {
  unread: number;
  carefulMode: boolean;
  held: { id: string; text: string; reason: string; handle: string; status: string }[];
  followers: { actorId: string; handle: string; unread: boolean }[];
  mentions: { id: string; handle: string; text: string; unread: boolean }[];
}
const inbox = () => admin.getJson<InboxJson>("/admin/inbox");
// Reading the inbox page marks it as read, so tests that care about the unread count check it first.
const unread = async () => (await admin.getJson<InboxJson>("/admin/inbox?peek=1")).unread;
const replies = () =>
  admin.getJson<{ replies: { id: string; status: string; text: string; handle: string; own: boolean }[] }>("/admin/replies");
const blocks = () => admin.getJson<{ blocks: { kind: string; value: string }[] }>("/admin/blocks");

async function upload(): Promise<string> {
  const res = await admin.upload([{ name: `m${nextId()}.jpg`, data: await makeImage() }], { json: true, allowDuplicates: true });
  const id = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === id)!;
    if (p.state !== "processing") break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return id;
}
async function newPost(): Promise<{ photoId: string; noteId: string }> {
  const photoId = await upload();
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption: "A photo", alt_text: "alt", visibility: "public" }, path);
  const p = (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!.post!;
  return { photoId, noteId: `https://photos.test/posts/${p.id}` };
}
const page = async () => (await site.fetch(`/photos/${post.photoId}`)).text();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 6000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - start > ms) throw new Error("timed out waiting; last value: " + JSON.stringify(v).slice(0, 600));
    await sleep(50);
  }
}
const deliver = async (s: FediverseServer, activity: Json) => expect((await s.deliver(site, activity)).status).toBe(202);
const replyTo = (s: FediverseServer, name: string, content: string, extra: Json = {}) =>
  note(s, name, post.noteId, content, extra);
const post_ = (path: string, form: Record<string, string>, tokenPage = "/admin/inbox") => admin.postWithCsrf(path, form, tokenPage);
const adminPage = async (path = "/admin") => (await admin.get(path)).text();

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  bob = await startFediverseServer("bob", keyPem);
  const yesterday = new Date(Date.now() - DAY).toISOString();
  newbie = await startFediverseServer("newbie", keyPem, { published: yesterday });
  ghost = await startFediverseServer("ghost", keyPem, { published: null });
  post = await newPost();
});
afterAll(async () => {
  await Promise.all([bob.close(), newbie.close(), ghost.close()]);
  await site.stop();
});

describe("holding replies", () => {
  it("shows replies from established accounts straight away", async () => {
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>ESTABLISHED-OK</p>")));
    await until(page, (h) => h.includes("ESTABLISHED-OK"));
  });

  it("holds replies from accounts under 7 days old, and says why", async () => {
    await deliver(newbie, create(newbie, replyTo(newbie, "newbie", "<p>NEWBIE-HELD</p>")));
    const box = await until(inbox, (i) => i.held.some((h) => h.text.includes("NEWBIE-HELD")));
    const held = box.held.find((h) => h.text.includes("NEWBIE-HELD"))!;
    expect(held.reason).toMatch(/under 7 days/i);
    expect(held.status).toBe("held");
    expect(await page()).not.toContain("NEWBIE-HELD");
  });

  it("holds replies when the account age is not known", async () => {
    await deliver(ghost, create(ghost, replyTo(ghost, "ghost", "<p>GHOST-HELD</p>")));
    const box = await until(inbox, (i) => i.held.some((h) => h.text.includes("GHOST-HELD")));
    expect(box.held.find((h) => h.text.includes("GHOST-HELD"))!.reason).toMatch(/age/i);
    expect(await page()).not.toContain("GHOST-HELD");
  });

  it("holds replies with 3 or more links, but not mentions or hashtags", async () => {
    const link = (n: number) => `<a href="https://spam${n}.example/x" rel="nofollow">spam${n}.example/x</a>`;
    await deliver(bob, create(bob, replyTo(bob, "bob", `<p>TWO-LINKS ${link(1)} ${link(2)}</p>`)));
    await deliver(bob, create(bob, replyTo(bob, "bob", `<p>THREE-LINKS ${link(1)} ${link(2)} ${link(3)}</p>`)));
    await deliver(bob, create(bob, replyTo(bob, "bob",
      '<p>TAGS-AND-MENTIONS <a href="https://photos.test/users/ansel" class="u-url mention">@<span>ansel</span></a> ' +
      '<a href="https://x.example/tags/a" class="mention hashtag" rel="tag">#<span>a</span></a> ' +
      '<a href="https://x.example/tags/b" class="mention hashtag" rel="tag">#<span>b</span></a> ' +
      '<a href="https://x.example/tags/c" class="mention hashtag" rel="tag">#<span>c</span></a> ' + link(1) + "</p>")));
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>BARE-URLS https://a.example https://b.example https://c.example</p>")));
    const box = await until(inbox, (i) => i.held.some((h) => h.text.includes("BARE-URLS")) && i.held.some((h) => h.text.includes("THREE-LINKS")));
    expect(box.held.find((h) => h.text.includes("THREE-LINKS"))!.reason).toMatch(/3 or more links/i);
    const html = await until(page, (h) => h.includes("TWO-LINKS") && h.includes("TAGS-AND-MENTIONS"));
    expect(html).not.toContain("THREE-LINKS");
    expect(html).not.toContain("BARE-URLS");
  });

  it("holds every reply in careful mode, and stops when it is switched off", async () => {
    expect((await post_("/admin/inbox/careful-mode", { careful_mode: "on" })).status).toBe(302);
    expect((await inbox()).carefulMode).toBe(true);
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>CAREFUL-HELD</p>")));
    const box = await until(inbox, (i) => i.held.some((h) => h.text.includes("CAREFUL-HELD")));
    expect(box.held.find((h) => h.text.includes("CAREFUL-HELD"))!.reason).toMatch(/careful mode/i);
    expect(await page()).not.toContain("CAREFUL-HELD");
    expect((await post_("/admin/inbox/careful-mode", {})).status).toBe(302);
    expect((await inbox()).carefulMode).toBe(false);
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>RELAXED-OK</p>")));
    await until(page, (h) => h.includes("RELAXED-OK"));
  });
});

describe("approving, hiding and deleting", () => {
  const replyId = async (text: string) => (await replies()).replies.find((r) => r.text.includes(text))!.id;

  it("approve makes a held reply public", async () => {
    const id = await replyId("NEWBIE-HELD");
    expect((await post_("/admin/replies/approve", { reply_id: id })).status).toBe(302);
    await until(page, (h) => h.includes("NEWBIE-HELD"));
    expect((await inbox()).held.map((h) => h.id)).not.toContain(id);
  });

  it("hide removes a visible reply from the page but keeps it for review", async () => {
    const id = await replyId("ESTABLISHED-OK");
    expect((await post_("/admin/replies/hide", { reply_id: id })).status).toBe(302);
    await until(page, (h) => !h.includes("ESTABLISHED-OK"));
    expect((await replies()).replies.find((r) => r.id === id)!.status).toBe("hidden");
    expect((await post_("/admin/replies/approve", { reply_id: id })).status).toBe(302);
    await until(page, (h) => h.includes("ESTABLISHED-OK"));
  });

  it("delete removes a reply for good, even if the remote server delivers it again", async () => {
    const original = replyTo(bob, "bob", "<p>DELETE-ME</p>");
    await deliver(bob, create(bob, original));
    await until(page, (h) => h.includes("DELETE-ME"));
    const id = await replyId("DELETE-ME");
    expect((await post_("/admin/replies/delete", { reply_id: id })).status).toBe(302);
    await until(page, (h) => !h.includes("DELETE-ME"));
    expect((await replies()).replies.map((r) => r.id)).not.toContain(id);
    await deliver(bob, { ...create(bob, original), id: `${original.id}/again` });
    await sleep(700);
    expect(await page()).not.toContain("DELETE-ME");
    expect((await replies()).replies.map((r) => r.id)).not.toContain(id);
  });

  it("keeps replies to a hidden reply in place", async () => {
    const top = replyTo(bob, "bob", "<p>PARENT-WORDS</p>");
    await deliver(bob, create(bob, top));
    await until(page, (h) => h.includes("PARENT-WORDS"));
    await deliver(bob, create(bob, note(bob, "bob", top.id, "<p>CHILD-WORDS</p>")));
    await until(page, (h) => h.includes("CHILD-WORDS"));
    await post_("/admin/replies/hide", { reply_id: await replyId("PARENT-WORDS") });
    const html = await until(page, (h) => !h.includes("PARENT-WORDS"));
    expect(html).toContain("CHILD-WORDS");
  });

  it("needs a signed-in owner and a CSRF token", async () => {
    const id = await replyId("RELAXED-OK");
    const anon = new Browser(site);
    expect((await anon.post("/admin/replies/hide", { reply_id: id })).status).toBe(403);
    expect((await admin.post("/admin/replies/hide", { reply_id: id })).status).toBe(403);
    expect((await anon.get("/admin/inbox")).status).toBe(302);
    expect((await replies()).replies.find((r) => r.id === id)!.status).toBe("visible");
  });
});

describe("blocking", () => {
  it("blocks an account both ways: dropped on arrival, purged, and never delivered to", async () => {
    await deliver(bob, like(bob, post.noteId));
    await until(page, (h) => h.includes("<strong>1</strong> like"));
    expect((await bob.follow(site)).status).toBe(202);
    await bob.waitFor((d) => d.activity.type === "Accept");
    const acceptsBefore = bob.ofType("Accept").length;

    const some = (await replies()).replies.find((r) => r.handle.startsWith("@bob@"))!;
    expect((await post_("/admin/blocks/account", { actor_id: bob.actorId, reply_id: some.id })).status).toBe(302);
    expect((await blocks()).blocks).toContainEqual({ kind: "account", value: bob.actorId });

    // Purged: his replies and likes are gone, and he no longer follows.
    const html = await until(page, (h) => !h.includes("TWO-LINKS") && !h.includes("RELAXED-OK"));
    expect(html).not.toMatch(/<strong>\d+<\/strong> like/);
    expect((await admin.getJson<{ followers: unknown[] }>("/admin/followers")).followers).toHaveLength(0);

    // Inbound: nothing new from him is accepted.
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>BLOCKED-REPLY</p>")));
    await deliver(bob, like(bob, post.noteId));
    expect((await bob.follow(site)).status).toBe(202);
    await sleep(800);
    expect(await page()).not.toContain("BLOCKED-REPLY");
    expect(await page()).not.toMatch(/<strong>\d+<\/strong> like/);
    expect(bob.ofType("Accept").length).toBe(acceptsBefore);

    // Outbound: he receives nothing, even after posting.
    const before = bob.received.length;
    const p = await newPost();
    await sleep(800);
    expect(bob.received.length).toBe(before);
    void p;
  });

  it("unblocking lets the account interact again", async () => {
    expect((await post_("/admin/blocks/remove", { kind: "account", value: bob.actorId }, "/admin/blocks")).status).toBe(302);
    expect((await blocks()).blocks).toHaveLength(0);
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>BACK-AGAIN</p>")));
    await until(page, (h) => h.includes("BACK-AGAIN"));
  });

  it("blocks a whole domain, after the owner confirms their password, and applies it in both directions", async () => {
    const host = new URL(newbie.origin).host;
    await newbie.follow(site);
    await newbie.waitFor((d) => d.activity.type === "Accept");

    // Five minutes after the password was last confirmed, a domain block needs it again.
    site.clock.advance(6 * 60 * 1000);
    const stale = await post_("/admin/blocks/domain", { domain: host }, "/admin/blocks");
    expect(stale.status).toBe(303);
    expect(stale.headers.get("location")).toMatch(/^\/admin\/reauth\?next=/);
    expect((await blocks()).blocks).toHaveLength(0);
    expect((await admin.reauth("not the password 12345")).status).toBe(403);
    expect((await post_("/admin/blocks/domain", { domain: host }, "/admin/blocks")).status).toBe(303);
    expect((await admin.reauth(OWNER.password)).status).toBe(302);

    const ok = await post_("/admin/blocks/domain", { domain: host }, "/admin/blocks");
    expect(ok.status).toBe(302);
    expect((await blocks()).blocks).toContainEqual({ kind: "domain", value: host });
    expect((await admin.getJson<{ followers: { actorId: string }[] }>("/admin/followers")).followers.map((f) => f.actorId)).not.toContain(newbie.actorId);

    await deliver(newbie, create(newbie, replyTo(newbie, "newbie", "<p>DOMAIN-BLOCKED</p>")));
    await sleep(800);
    expect((await inbox()).held.some((h) => h.text.includes("DOMAIN-BLOCKED"))).toBe(false);
    const before = newbie.received.length;
    await newPost();
    await sleep(700);
    expect(newbie.received.length).toBe(before);

    // Another server is unaffected.
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>OTHER-DOMAIN-FINE</p>")));
    await until(page, (h) => h.includes("OTHER-DOMAIN-FINE"));
    expect((await post_("/admin/blocks/remove", { kind: "domain", value: host }, "/admin/blocks")).status).toBe(302);
  });
});

describe("mentions", () => {
  it("land only in the inbox, never on a public page", async () => {
    const mention = note(bob, "bob", null, '<p>MENTION-BODY <a href="https://photos.test/users/ansel" class="u-url mention">@ansel</a> hello</p>', {
      tag: [{ type: "Mention", href: OUR_ACTOR, name: "@ansel@photos.test" }],
      to: [OUR_ACTOR],
      cc: [],
    });
    await deliver(bob, create(bob, mention));
    const box = await until(inbox, (i) => i.mentions.some((m) => m.text.includes("MENTION-BODY")));
    expect(box.mentions.find((m) => m.text.includes("MENTION-BODY"))!.handle).toMatch(/^@bob@/);
    expect(await adminPage("/admin/inbox")).toContain("MENTION-BODY");
    for (const path of ["/", `/photos/${post.photoId}`]) expect(await (await site.fetch(path)).text()).not.toContain("MENTION-BODY");
    expect((await replies()).replies.some((r) => r.text.includes("MENTION-BODY"))).toBe(false);
  });

  it("are dropped when they come from a blocked account", async () => {
    await post_("/admin/blocks/account", { actor_id: bob.actorId }, "/admin/blocks");
    await deliver(bob, create(bob, note(bob, "bob", null, "<p>BLOCKED-MENTION</p>", { tag: [{ type: "Mention", href: OUR_ACTOR }], to: [OUR_ACTOR], cc: [] })));
    await sleep(700);
    expect((await inbox()).mentions.some((m) => m.text.includes("BLOCKED-MENTION"))).toBe(false);
    await post_("/admin/blocks/remove", { kind: "account", value: bob.actorId }, "/admin/blocks");
  });

  it("disappear when the sender deletes them", async () => {
    const m = note(bob, "bob", null, "<p>TEMP-MENTION</p>", { tag: [{ type: "Mention", href: OUR_ACTOR }], to: [OUR_ACTOR], cc: [] });
    await deliver(bob, create(bob, m));
    await until(inbox, (i) => i.mentions.some((x) => x.text.includes("TEMP-MENTION")));
    await deliver(bob, del(bob, m.id));
    await until(inbox, (i) => !i.mentions.some((x) => x.text.includes("TEMP-MENTION")));
  });
});

describe("the unread badge", () => {
  it("counts new followers, mentions and held replies, and clears when the inbox is opened", async () => {
    await adminPage("/admin/inbox"); // read everything so far
    expect(await unread()).toBe(0);
    expect(await adminPage("/admin")).not.toMatch(/class="badge">\d+</);
    const carol = await startFediverseServer("carol", keyPem);
    try {
      expect((await carol.follow(site)).status).toBe(202);
      await deliver(carol, create(carol, note(carol, "carol", null, "<p>NEW-MENTION</p>", { tag: [{ type: "Mention", href: OUR_ACTOR }], to: [OUR_ACTOR], cc: [] })));
      await deliver(newbie, create(newbie, replyTo(newbie, "newbie", "<p>BADGE-HELD</p>")));
      await until(unread, (n) => n === 3);
      expect(await adminPage("/admin")).toMatch(/class="badge">3</);
      const first = await inbox(); // opening the inbox marks everything read
      expect(first.unread).toBe(3);
      expect(first.followers.some((f) => f.unread)).toBe(true);
      expect(await unread()).toBe(0);
      expect(await adminPage("/admin")).not.toMatch(/class="badge">\d+</);
      // A held reply stays actionable even after it was read.
      expect((await inbox()).held.some((h) => h.text.includes("BADGE-HELD"))).toBe(true);
    } finally {
      await carol.close();
    }
  });
});

describe("replying as the owner", () => {
  it("federates a text-only Note to the person, shows in the thread, and can be deleted", async () => {
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>REPLY-TARGET</p>")));
    await until(page, (h) => h.includes("REPLY-TARGET"));
    await site.restart(); // also proves the data survives a restart
    const target = (await replies()).replies.find((r) => r.text.includes("REPLY-TARGET"))!;
    const text = "Thank you <3\nSecond line & more";
    const res = await post_("/admin/replies/reply", { reply_id: target.id, text }, "/admin/replies");
    expect(res.status).toBe(302);

    const d = await bob.waitFor((x) => x.activity.type === "Create" && x.activity.object?.inReplyTo === target.id);
    expect(d.signatureValid).toBe(true);
    expect(d.digestValid).toBe(true);
    const n = d.activity.object as Json;
    expect(n).toMatchObject({ type: "Note", attributedTo: OUR_ACTOR, inReplyTo: target.id });
    expect(n.id).toMatch(/^https:\/\/photos\.test\/posts\/[A-Za-z0-9_-]{12}$/);
    expect(n.attachment ?? []).toEqual([]);
    expect(n.content).toContain("Thank you &#60;3");
    expect(n.content).toContain("<br>");
    const tags = [n.tag].flat().filter(Boolean);
    expect(tags.some((t: Json) => t.type === "Mention" && t.href === bob.actorId)).toBe(true);
    expect([n.cc].flat()).toContain(bob.actorId);
    expect([n.to].flat().some((x) => ["as:Public", "Public", PUBLIC].includes(String(x)))).toBe(true);

    // It is a real object other servers can fetch, and it shows in the thread on the site.
    const fetched = await site.fetch(new URL(n.id).pathname, { headers: AP });
    expect(fetched.status).toBe(200);
    expect(((await fetched.json()) as Json).type).toBe("Note");
    const html = await until(page, (h) => h.includes("Thank you"));
    expect(html).toContain("@ansel@photos.test");

    // The owner can take it back: a Delete goes out and the URL answers 410.
    const mine = (await replies()).replies.find((r) => r.own)!;
    expect((await post_("/admin/replies/delete", { reply_id: mine.id }, "/admin/replies")).status).toBe(302);
    await bob.waitFor((x) => x.activity.type === "Delete" && JSON.stringify(x.activity.object).includes(n.id));
    expect((await site.fetch(new URL(n.id).pathname, { headers: AP })).status).toBe(410);
    await until(page, (h) => !h.includes("Thank you"));
  });

  it("refuses empty or oversized replies, and replies to blocked accounts", async () => {
    await deliver(bob, create(bob, replyTo(bob, "bob", "<p>SECOND-TARGET</p>")));
    await until(page, (h) => h.includes("SECOND-TARGET"));
    const target = (await replies()).replies.find((r) => r.text.includes("SECOND-TARGET"))!;
    expect((await post_("/admin/replies/reply", { reply_id: target.id, text: "   " }, "/admin/replies")).status).toBe(400);
    expect((await post_("/admin/replies/reply", { reply_id: target.id, text: "x".repeat(501) }, "/admin/replies")).status).toBe(400);
    expect((await post_("/admin/replies/reply", { reply_id: "https://nowhere.test/n/1", text: "hi" }, "/admin/replies")).status).toBe(404);
    await post_("/admin/blocks/account", { actor_id: bob.actorId }, "/admin/blocks");
    const blockedTarget = (await replies()).replies.find((r) => r.handle.startsWith("@bob@"));
    expect(blockedTarget).toBeUndefined(); // purged along with the block
    await post_("/admin/blocks/remove", { kind: "account", value: bob.actorId }, "/admin/blocks");
  });
});

void CONTEXT;
