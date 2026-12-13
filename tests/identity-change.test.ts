import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";

const AP = { accept: "application/activity+json" };
const OURS = "https://photos.test/users/ansel";
const MINUTE = 60 * 1000;
type Json = Record<string, any>;

let site: TestSite;
let admin: Browser;
let bob: FediverseServer; // a follower
let carol: FediverseServer; // a second follower
let target: FediverseServer; // the account we move to; it lists us as an alias
let stranger: FediverseServer; // an account that does not list us

let keyPem = "";
/** Fetched once up front: after retiring, the actor no longer answers, as for any real server's cache. */
const key = async () => keyPem;
const actor = async () => (await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json;
const identity = () => admin.getJson<{ alsoKnownAs: string[]; movedTo: string | null; retired: boolean }>("/admin/identity");
const act = (path: string, form: Record<string, string>) => admin.postWithCsrf(path, form, "/admin/identity");

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  keyPem = ((await (await site.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;
  bob = await startFediverseServer("bob", key);
  carol = await startFediverseServer("carol", key);
  target = await startFediverseServer("ansel2", key, { alsoKnownAs: [OURS] });
  stranger = await startFediverseServer("nobody", key);
  expect((await bob.follow(site)).status).toBe(202);
  expect((await carol.follow(site)).status).toBe(202);
  await bob.waitFor((d) => d.activity.type === "Accept");
  await carol.waitFor((d) => d.activity.type === "Accept");
});
afterAll(async () => {
  await Promise.all([bob.close(), carol.close(), target.close(), stranger.close()]);
  await site.stop();
});

describe("guarded actions", () => {
  it("need the owner, a CSRF token and a recent password confirmation", async () => {
    expect((await new Browser(site).get("/admin/identity")).status).toBe(302);
    expect((await admin.post("/admin/identity/aliases", { aliases: "x" })).status).toBe(403);
    site.clock.advance(6 * MINUTE);
    for (const [path, form] of [
      ["/admin/identity/aliases", { aliases: "https://a.example/users/x" }],
      ["/admin/identity/move", { target: target.actorId }],
      ["/admin/identity/retire", { confirm: "@ansel@photos.test" }],
    ] as const) {
      const res = await admin.postWithCsrf(path, { ...form }, "/admin/identity");
      expect(res.status, path).toBe(303);
      expect(res.headers.get("location"), path).toMatch(/^\/admin\/reauth\?next=/);
    }
    const csv = await admin.get("/admin/identity/followers.csv");
    expect(csv.status).toBe(303);
    expect((await identity()).alsoKnownAs).toEqual([]);
    expect((await admin.reauth()).status).toBe(302);
  });
});

describe("moving in: alsoKnownAs", () => {
  it("appears in the actor document once saved, and can be cleared", async () => {
    expect((await actor()).alsoKnownAs).toBeUndefined();
    const res = await act("/admin/identity/aliases", { aliases: "https://old.example/users/ansel\nhttps://older.example/@a" });
    expect(res.status).toBe(302);
    expect([(await actor()).alsoKnownAs].flat().sort()).toEqual(["https://older.example/@a", "https://old.example/users/ansel"].sort());
    expect((await identity()).alsoKnownAs).toHaveLength(2);
    await act("/admin/identity/aliases", { aliases: "" });
    expect((await actor()).alsoKnownAs).toBeUndefined();
  });

  it("rejects things that are not https addresses", async () => {
    const res = await act("/admin/identity/aliases", { aliases: "javascript:alert(1)" });
    expect(res.status).toBe(400);
    expect((await identity()).alsoKnownAs).toEqual([]);
  });
});

describe("followers CSV", () => {
  it("is a Mastodon-format file with one account per row, without the leading @", async () => {
    const res = await admin.get("/admin/identity/followers.csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const lines = (await res.text()).trim().split(/\r?\n/);
    expect(lines[0]).toBe("Account address,Show boosts,Notify on new posts,Languages");
    const host = (s: FediverseServer) => new URL(s.origin).host;
    expect(lines.slice(1).sort()).toEqual([`bob@${host(bob)},true,false,`, `carol@${host(carol)},true,false,`].sort());
  });
});

describe("moving out", () => {
  it("refuses an account that does not list this one as an alias, and sends nothing", async () => {
    const res = await act("/admin/identity/move", { target: stranger.actorId });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/alsoKnownAs|alias/i);
    expect((await actor()).movedTo).toBeUndefined();
    expect(await bob.quietFor((d) => d.activity.type === "Move", 400)).toBe(true);
  });

  it("refuses an address that cannot be fetched", async () => {
    expect((await act("/admin/identity/move", { target: "not a url" })).status).toBe(400);
    expect((await act("/admin/identity/move", { target: "http://127.0.0.1:1/users/none" })).status).toBe(400);
    expect((await identity()).movedTo).toBeNull();
  });

  it("sends a Move to every follower and marks the actor as moved, while it stays up", async () => {
    const res = await act("/admin/identity/move", { target: target.actorId });
    expect(res.status).toBe(302);
    for (const f of [bob, carol]) {
      const d = await f.waitFor((x) => x.activity.type === "Move");
      expect(d.signatureValid).toBe(true);
      expect(d.activity.actor).toBe(OURS);
      expect(d.activity.object).toBe(OURS);
      expect(d.activity.target).toBe(target.actorId);
    }
    const a = await actor();
    expect(a.movedTo).toBe(target.actorId);
    expect(a.preferredUsername).toBe("ansel");
    expect((await identity()).movedTo).toBe(target.actorId);
  });
});

describe("retiring", () => {
  it("needs the Handle typed exactly, and sends nothing otherwise", async () => {
    for (const confirm of ["", "ansel", "@ansel@other.test"]) {
      const res = await act("/admin/identity/retire", { confirm });
      expect(res.status, confirm).toBe(400);
    }
    expect((await identity()).retired).toBe(false);
    expect(await bob.quietFor((d) => d.activity.type === "Delete" && d.activity.object === OURS, 400)).toBe(true);
    expect((await site.fetch("/users/ansel", { headers: AP })).status).toBe(200);
  });

  it("sends a Delete of the actor to followers, after which the account answers 410", async () => {
    const res = await act("/admin/identity/retire", { confirm: "@ansel@photos.test" });
    expect(res.status).toBe(302);
    for (const f of [bob, carol]) {
      const d = await f.waitFor((x) => x.activity.type === "Delete" && (x.activity.object === OURS || x.activity.object?.id === OURS));
      expect(d.signatureValid).toBe(true);
      expect(d.activity.actor).toBe(OURS);
    }
    expect((await identity()).retired).toBe(true);
    const gone = await site.fetch("/users/ansel", { headers: AP });
    expect(gone.status).toBe(410);
    expect(((await gone.json()) as Json).type).toBe("Tombstone");
    expect((await site.fetch("/users/ansel", { headers: { accept: "text/html" } })).status).toBe(410);
    expect((await bob.follow(site)).status).toBe(410);
  });
});
