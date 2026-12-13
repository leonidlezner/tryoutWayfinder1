import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { create, like, note, nextId, OUR_ACTOR, type Json } from "./harness/activities.js";
import { Browser, createOwner, OWNER, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const AP = { accept: "application/activity+json" };

let site: TestSite;
let admin: Browser;
let bob: FediverseServer; // an established account
let newbie: FediverseServer; // an account created yesterday, so its replies are held
let post: { photoId: string; noteId: string };

const key = async () =>
  ((await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const decode = (raw: string) =>
  raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const mails = () => site.smtp.messages.map((m) => ({ ...m, text: decode(m.data) }));
async function waitForMails(count: number, ms = 5000): Promise<void> {
  const start = Date.now();
  while (site.smtp.messages.length < count) {
    if (Date.now() - start > ms) throw new Error(`expected ${count} mails, got ${site.smtp.messages.length}`);
    await sleep(25);
  }
}
/** Time passes on the site's clock; the notifier then decides, on its next poll, what is due. */
async function later(ms: number) {
  site.clock.advance(ms);
  await sleep(150);
}
interface InboxJson {
  held: { text: string }[];
  mentions: { text: string }[];
  followers: { handle: string }[];
}
/** Incoming activities are processed through a queue, so wait until each one has actually landed before time moves on. */
async function landed(check: (inbox: InboxJson, replies: { text: string; status: string }[]) => boolean, ms = 6000) {
  const start = Date.now();
  for (;;) {
    const inbox = await admin.getJson<InboxJson>("/admin/inbox?peek=1");
    const replies = (await admin.getJson<{ replies: { text: string; status: string }[] }>("/admin/replies")).replies;
    if (check(inbox, replies)) return;
    if (Date.now() - start > ms) throw new Error("the activity never arrived");
    await sleep(30);
  }
}
const quiet = async (ms = 400) => {
  const before = site.smtp.messages.length;
  await sleep(ms);
  return site.smtp.messages.length === before;
};

interface AccountJson {
  email: string;
  emailConfigured: boolean;
  failing: boolean;
  notifications: { enabled: boolean; followers: boolean; replies: boolean; mentions: boolean; held: boolean };
}
const account = () => admin.getJson<AccountJson>("/admin/account");
const saveSettings = (settings: Partial<Record<"enabled" | "followers" | "replies" | "mentions" | "held", boolean>>) =>
  admin.postWithCsrf(
    "/admin/account/notifications",
    Object.fromEntries(Object.entries(settings).filter(([, v]) => v).map(([k]) => [k, "on"])),
    "/admin/account",
  );
const ALL_ON = { enabled: true, followers: true, replies: true, mentions: true, held: true };

async function newPost() {
  const res = await admin.upload([{ name: `n${nextId()}.jpg`, data: await makeImage() }], { json: true, allowDuplicates: true });
  const photoId = ((await res.json()) as { results: { photoId: string }[] }).results[0]!.photoId;
  for (let i = 0; i < 100; i++) {
    const p = (await admin.getJson<{ photos: { id: string; state: string }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!;
    if (p.state !== "processing") break;
    await sleep(40);
  }
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption: "c", alt_text: "alt", visibility: "public" }, path);
  const p = (await admin.getJson<{ photos: { id: string; post: { id: string } | null }[] }>("/admin/photos")).photos.find((x) => x.id === photoId)!.post!;
  return { photoId, noteId: `https://photos.test/posts/${p.id}` };
}
const reply = (s: FediverseServer, name: string, text: string) => note(s, name, post.noteId, `<p>${text}</p>`);
const deliver = async (s: FediverseServer, activity: Json) => expect((await s.deliver(site, activity)).status).toBe(202);
const mention = (s: FediverseServer, text: string) =>
  note(s, "bob", null, `<p>${text}</p>`, { tag: [{ type: "Mention", href: OUR_ACTOR }], to: [OUR_ACTOR], cc: [] });

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  bob = await startFediverseServer("bob", key);
  newbie = await startFediverseServer("newbie", key, { published: new Date(Date.now() - 24 * HOUR).toISOString() });
  post = await newPost();
  await sleep(250); // the notifier notes the moment it started; only later activity is news
});
afterAll(async () => {
  await Promise.all([bob.close(), newbie.close()]);
  await site.stop();
});

describe("settings", () => {
  it("default to a master switch on, with held replies and mentions on and the rest off", async () => {
    const a = await account();
    expect(a.emailConfigured).toBe(true);
    expect(a.failing).toBe(false);
    expect(a.notifications).toEqual({ enabled: true, followers: false, replies: false, mentions: true, held: true });
  });

  it("can be changed by the owner only, with a CSRF token", async () => {
    const anon = new Browser(site);
    expect((await anon.post("/admin/account/notifications", { enabled: "on" })).status).toBe(403);
    expect((await admin.post("/admin/account/notifications", { enabled: "on" })).status).toBe(403);
    expect((await anon.get("/admin/account")).status).toBe(302);
    expect((await account()).notifications.held).toBe(true);
  });

  it("are saved, with unticked boxes meaning off", async () => {
    expect((await saveSettings({ enabled: true, followers: true })).status).toBe(302);
    expect((await account()).notifications).toEqual({ enabled: true, followers: true, replies: false, mentions: false, held: false });
    expect((await saveSettings({ enabled: true, mentions: true, held: true })).status).toBe(302);
    expect((await account()).notifications).toEqual({ enabled: true, followers: false, replies: false, mentions: true, held: true });
  });
});

describe("what is emailed", () => {
  it("sends nothing when nothing is new, however much time passes", async () => {
    await later(3 * HOUR);
    expect(await quiet()).toBe(true);
    await later(3 * HOUR);
    expect(await quiet()).toBe(true);
  });

  it("emails held replies as counts only, with a link to the inbox and no content or handles", async () => {
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "SECRET-REPLY-TEXT")));
    await landed((i) => i.held.some((h) => h.text.includes("SECRET-REPLY-TEXT")));
    await later(6 * MINUTE); // a short settle time, so a burst goes out as one email
    await waitForMails(1);
    const m = mails()[0]!;
    expect(m.to).toEqual([OWNER.email]);
    expect(m.text).toMatch(/Subject: .*photos\.test/);
    expect(m.text).toMatch(/1 reply waiting for your approval/);
    expect(m.text).toContain("https://photos.test/admin/inbox");
    expect(m.text).not.toContain("SECRET-REPLY-TEXT");
    expect(m.text).not.toMatch(/@newbie/);
    expect(m.text).not.toContain(new URL(newbie.origin).host);
    expect(m.text).not.toContain("Newbie");
  });

  it("waits a few minutes after the first news so a burst of activity goes out as one email", async () => {
    site.clock.advance(2 * HOUR); // the hour since the last email is over
    const before = site.smtp.messages.length;
    await deliver(bob, create(bob, mention(bob, "BURST-ONE")));
    await landed((i) => i.mentions.some((m) => m.text.includes("BURST-ONE")));
    await later(2 * MINUTE);
    expect(await quiet()).toBe(true); // still settling
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "BURST-TWO")));
    await landed((i) => i.held.some((h) => h.text.includes("BURST-TWO")));
    await later(2 * MINUTE);
    expect(await quiet()).toBe(true);
    await later(2 * MINUTE); // five minutes after the first of them
    await waitForMails(before + 1);
    expect(site.smtp.messages.length).toBe(before + 1);
    const text = mails().at(-1)!.text;
    expect(text).toMatch(/1 mention\b/);
    expect(text).toMatch(/1 reply waiting for your approval/);
  });

  it("sends at most one email an hour, then reports everything new since the last one", async () => {
    const base = site.smtp.messages.length;
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "SECOND-HELD")));
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "THIRD-HELD")));
    await landed((i) => i.held.some((h) => h.text.includes("THIRD-HELD")) && i.held.some((h) => h.text.includes("SECOND-HELD")));
    expect(await quiet(500)).toBe(true);
    await later(30 * MINUTE);
    expect(await quiet()).toBe(true);
    await later(31 * MINUTE);
    await waitForMails(base + 1);
    const text = mails()[base]!.text;
    expect(text).toMatch(/2 replies waiting for your approval/);
    expect(text).not.toMatch(/SECOND-HELD|THIRD-HELD/);
    // Nothing new since: nothing more is sent.
    await later(2 * HOUR);
    expect(await quiet()).toBe(true);
  });

  it("emails mentions by default, and lists every kind that happened in one message", async () => {
    const base = site.smtp.messages.length;
    await deliver(bob, create(bob, mention(bob, "MENTION-TEXT")));
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "HELD-AGAIN")));
    await landed((i) => i.held.some((h) => h.text.includes("HELD-AGAIN")) && i.mentions.some((m) => m.text.includes("MENTION-TEXT")));
    await later(61 * MINUTE);
    await waitForMails(base + 1);
    const text = mails()[base]!.text;
    expect(text).toMatch(/1 mention\b/);
    expect(text).toMatch(/1 reply waiting for your approval/);
    expect(text).not.toMatch(/MENTION-TEXT|HELD-AGAIN|@bob/);
  });

  it("does not mention new followers or ordinary replies unless asked to", async () => {
    const base = site.smtp.messages.length;
    expect((await bob.follow(site)).status).toBe(202);
    await deliver(bob, create(bob, reply(bob, "bob", "ORDINARY-REPLY")));
    await landed((i, r) => i.followers.some((f) => f.handle.startsWith("@bob@")) && r.some((x) => x.text.includes("ORDINARY-REPLY")));
    await later(61 * MINUTE);
    expect(await quiet()).toBe(true);

    // Switching them on affects what happens from now on, not what already happened.
    expect((await saveSettings(ALL_ON)).status).toBe(302);
    await later(61 * MINUTE);
    expect(await quiet()).toBe(true);
    const carol = await startFediverseServer("carol", key);
    try {
      expect((await carol.follow(site)).status).toBe(202);
      await deliver(bob, create(bob, reply(bob, "bob", "ANOTHER-ORDINARY")));
      await landed((i, r) => i.followers.some((f) => f.handle.startsWith("@carol@")) && r.some((x) => x.text.includes("ANOTHER-ORDINARY")));
      await later(61 * MINUTE);
      await waitForMails(base + 1);
      const text = mails()[base]!.text;
      expect(text).toMatch(/1 new follower\b/);
      expect(text).toMatch(/1 new repl(y|ies) to your photos/);
      expect(text).not.toMatch(/ANOTHER-ORDINARY|@carol|@bob/);
    } finally {
      await carol.close();
    }
  });

  it("respects each switch, and the master switch above them all", async () => {
    const base = site.smtp.messages.length;
    await saveSettings({ enabled: true, held: true });
    await deliver(bob, create(bob, mention(bob, "MENTION-OFF")));
    await landed((i) => i.mentions.some((m) => m.text.includes("MENTION-OFF")));
    await later(61 * MINUTE);
    expect(await quiet()).toBe(true); // mentions are off now
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "HELD-ON")));
    await landed((i) => i.held.some((h) => h.text.includes("HELD-ON")));
    await later(61 * MINUTE);
    await waitForMails(base + 1);
    expect(mails()[base]!.text).toMatch(/1 reply waiting for your approval/);
    expect(mails()[base]!.text).not.toMatch(/mention/i);

    await saveSettings({ held: true, mentions: true }); // master switch left unticked
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "HELD-MASTER-OFF")));
    await landed((i) => i.held.some((h) => h.text.includes("HELD-MASTER-OFF")));
    await later(61 * MINUTE);
    expect(await quiet()).toBe(true);
    await saveSettings({ enabled: true, held: true, mentions: true });
    await later(61 * MINUTE);
    expect(await quiet()).toBe(true); // what happened while it was off is not sent afterwards
  });

  it("does not repeat itself after a restart", async () => {
    const before = site.smtp.messages.length;
    await site.restart();
    await sleep(250);
    await later(2 * HOUR);
    expect(site.smtp.messages.length).toBe(before);
  });
});

describe("when sending fails", () => {
  it("tries again three times with growing pauses, then shows a banner, and the inbox is untouched", async () => {
    await saveSettings({ enabled: true, held: true });
    const sent = site.smtp.messages.length;
    site.smtp.failing = true;
    const attempts0 = site.smtp.attempts;
    await deliver(newbie, create(newbie, reply(newbie, "newbie", "HELD-WHILE-FAILING")));
    await landed((i) => i.held.some((h) => h.text.includes("HELD-WHILE-FAILING")));
    await later(6 * MINUTE); // after the settle time the first attempt is made
    expect(site.smtp.attempts).toBe(attempts0 + 1);
    expect((await account()).failing).toBe(false); // retries still to come

    await later(30_000); // too early for the first retry
    expect(site.smtp.attempts).toBe(attempts0 + 1);
    await later(40_000);
    expect(site.smtp.attempts).toBe(attempts0 + 2); // after about a minute
    await later(5 * MINUTE);
    expect(site.smtp.attempts).toBe(attempts0 + 3);
    expect((await account()).failing).toBe(false);
    await later(15 * MINUTE);
    expect(site.smtp.attempts).toBe(attempts0 + 4); // the third retry
    expect((await account()).failing).toBe(true);

    expect(await (await admin.get("/admin")).text()).toContain("Notification emails are failing");
    expect(await (await admin.get("/admin/inbox?peek=1")).text()).toContain("Notification emails are failing");
    // The inbox has everything, whatever happened to the email.
    const inbox = await admin.getJson<{ held: { text: string }[] }>("/admin/inbox?peek=1");
    expect(inbox.held.some((h) => h.text.includes("HELD-WHILE-FAILING"))).toBe(true);
    expect(site.smtp.messages.length).toBe(sent);

    // It keeps trying, once an hour, rather than giving up for good.
    await later(10 * MINUTE);
    expect(site.smtp.attempts).toBe(attempts0 + 4);
    await later(51 * MINUTE);
    expect(site.smtp.attempts).toBeGreaterThanOrEqual(attempts0 + 5);
  });

  it("sends the waiting news when the mail server is back, and the banner goes away", async () => {
    const sent = site.smtp.messages.length;
    site.smtp.failing = false;
    await later(61 * MINUTE);
    await waitForMails(sent + 1);
    expect(mails().at(-1)!.text).toMatch(/1 reply waiting for your approval/);
    expect((await account()).failing).toBe(false);
    expect(await (await admin.get("/admin")).text()).not.toContain("Notification emails are failing");
  });
});

describe("without email", () => {
  it("does nothing, shows no banner, and the settings page says why", async () => {
    const bare = await startTestSite({ hostname: "bare.test", smtp: "none" });
    try {
      expect(createOwner(bare).status).toBe(0);
      const b = new Browser(bare);
      expect((await b.login()).status).toBe(302);
      const a = await b.getJson<AccountJson>("/admin/account");
      expect(a.emailConfigured).toBe(false);
      expect(a.failing).toBe(false);
      const html = await (await b.get("/admin/account")).text();
      expect(html).toMatch(/not set up to send email/i);
      expect(html).not.toContain("Notification emails are failing");
    } finally {
      await bare.stop();
    }
  });
});

describe("the link in the email", () => {
  it("sends a signed-out owner to the sign-in page and then straight to the inbox", async () => {
    const anon = new Browser(site);
    const res = await anon.get("/admin/inbox");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/login?next=%2Fadmin%2Finbox");
    const form = await (await anon.get("/admin/login?next=%2Fadmin%2Finbox")).text();
    expect(form).toContain('name="next" value="/admin/inbox"');
    const login = await anon.post("/admin/login", { username: OWNER.username, password: OWNER.password, next: "/admin/inbox" });
    expect(login.status).toBe(302);
    expect(login.headers.get("location")).toBe("/admin/inbox");
  });

  it("never sends the owner anywhere outside the admin after signing in", async () => {
    for (const next of ["https://evil.example/", "//evil.example", "/elsewhere", "javascript:alert(1)"]) {
      const b = new Browser(site);
      const login = await b.post("/admin/login", { username: OWNER.username, password: OWNER.password, next });
      expect(login.headers.get("location"), next).toBe("/admin");
    }
    // The plain admin address needs no "next" at all.
    const res = await new Browser(site).get("/admin");
    expect(res.headers.get("location")).toBe("/admin/login");
  });
});

void like;
