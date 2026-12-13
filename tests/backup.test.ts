import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, createOwner, OWNER, startTestSite, type TestSite } from "./harness/app.js";
import { startFediverseServer, type FediverseServer } from "./harness/fediverse.js";
import { makeImage } from "./harness/images.js";

type Json = Record<string, any>;
const AP = { accept: "application/activity+json" };
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `photo-backup-${name}-`));

let site: TestSite;
let admin: Browser;
let bob: FediverseServer;
let photoId = "";
let doomedId = "";
let thumbUrl = "";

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
const actorKey = async (s: TestSite) => ((await (await s.fetch("/users/ansel", { headers: AP })).json()) as Json).publicKey.publicKeyPem as string;
const backup = (to: string) => site.cli(["backup", `--to=${to}`]);

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
  admin = new Browser(site);
  expect((await admin.login()).status).toBe(302);
  photoId = await upload("keep.jpg");
  const path = `/admin/photos/${photoId}/post`;
  await admin.postWithCsrf(path, { caption: "Kept #backup", alt_text: "alt", visibility: "public" }, path);
  doomedId = await upload("doomed.jpg");
  await admin.postWithCsrf("/admin/albums", { title: "Safe album", description: "d" }, "/admin/albums");
  const key = async () => actorKey(site);
  bob = await startFediverseServer("bob", key);
  expect((await bob.follow(site)).status).toBe(202);
  await bob.waitFor((d) => d.activity.type === "Accept");
  const html = await (await site.fetch(`/photos/${photoId}`)).text();
  thumbUrl = /\/media\/[0-9a-f]{32}\.jpg/.exec(html)![0];
});
afterAll(async () => {
  await bob.close();
  await site.stop();
});

describe("taking a backup", () => {
  it("writes a consistent copy of the database, the originals and the derivatives while the site is running", async () => {
    const dir = tmp("snap");
    const res = backup(dir);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/backup/i);
    expect(existsSync(join(dir, "app.sqlite"))).toBe(true);
    expect(readdirSync(join(dir, "originals")).length).toBe(2);
    expect(readdirSync(join(dir, "derivatives")).length).toBeGreaterThanOrEqual(4);
    const info = JSON.parse(readFileSync(join(dir, "BACKUP.json"), "utf8")) as Json;
    expect(info.schemaVersion).toBeGreaterThanOrEqual(10);
    expect(Date.parse(info.createdAt)).not.toBeNaN();

    const copy = new DatabaseSync(join(dir, "app.sqlite"), { readOnly: true });
    expect((copy.prepare("PRAGMA integrity_check").get() as Json).integrity_check).toBe("ok");
    expect((copy.prepare("SELECT COUNT(*) AS n FROM actor_keys").get() as Json).n).toBeGreaterThan(0); // the signing key
    expect((copy.prepare("SELECT COUNT(*) AS n FROM posts").get() as Json).n).toBe(1);
    copy.close();
  });

  it("mirrors deletions, so a deleted photo does not live on in the backup", async () => {
    const dir = tmp("mirror");
    expect(backup(dir).status).toBe(0);
    expect(existsSync(join(dir, "originals", doomedId))).toBe(true);
    await admin.postWithCsrf(`/admin/photos/${doomedId}/delete`, { confirm: "delete" }, `/admin/photos/${doomedId}/delete`);
    expect(backup(dir).status).toBe(0);
    expect(existsSync(join(dir, "originals", doomedId))).toBe(false);
    expect(readdirSync(join(dir, "originals"))).toEqual([photoId]);
  });

  it("refuses to write into a place that is the live data directory", async () => {
    const res = backup(site.dataDir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/data directory/i);
  });

  it("needs somewhere to write", async () => {
    expect(site.cli(["backup"]).status).not.toBe(0);
  });
});

describe("restoring onto a clean directory", () => {
  let restored: TestSite;
  let snapshot: string;

  beforeAll(async () => {
    snapshot = tmp("restore-src");
    expect(backup(snapshot).status).toBe(0);
    const clean = tmp("clean");
    const res = site.cli(["restore", `--from=${snapshot}`], { DATA_DIR: clean });
    expect(res.status, res.stderr).toBe(0);
    restored = await startTestSite({ hostname: "photos.test", dataDir: clean });
  });
  afterAll(async () => restored.stop());

  it("keeps the identity: same signing key, same actor, same followers", async () => {
    expect(await actorKey(restored)).toBe(await actorKey(site));
    const b = new Browser(restored);
    expect((await b.login()).status).toBe(302);
    const followers = await b.getJson<{ followers: { actorId: string }[] }>("/admin/followers");
    expect(followers.followers.map((f) => f.actorId)).toEqual([bob.actorId]);
  });

  it("keeps the content: posts, albums and the picture files", async () => {
    const page = await restored.fetch(`/photos/${photoId}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Kept");
    const original = await (await site.fetch(thumbUrl)).arrayBuffer();
    const again = await restored.fetch(thumbUrl);
    expect(again.status).toBe(200);
    expect(Buffer.from(await again.arrayBuffer()).equals(Buffer.from(original))).toBe(true);
    const b = new Browser(restored);
    await b.login();
    expect((await b.getJson<{ albums: { title: string }[] }>("/admin/albums")).albums.map((a) => a.title)).toEqual(["Safe album"]);
    expect(readFileSync(join(restored.dataDir, "originals", photoId)).length).toBeGreaterThan(0);
  });

  it("lets the owner sign in with the same password and keep working", async () => {
    const b = new Browser(restored);
    expect((await b.login(OWNER.username, OWNER.password)).status).toBe(302);
    const res = await b.upload([{ name: "after.jpg", data: await makeImage() }], { json: true, allowDuplicates: true });
    expect(res.status).toBe(200);
  });

  it("refuses to overwrite a directory that already has data, and leaves it alone", async () => {
    const before = readFileSync(join(restored.dataDir, "app.sqlite")).length;
    const res = restored.cli(["restore", `--from=${snapshot}`]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/not empty|already/i);
    expect(readFileSync(join(restored.dataDir, "app.sqlite")).length).toBe(before);
  });

  it("refuses a folder that is not a backup", async () => {
    const empty = tmp("not-a-backup");
    const res = site.cli(["restore", `--from=${empty}`], { DATA_DIR: tmp("target") });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/backup/i);
    const broken = tmp("broken");
    writeFileSync(join(broken, "app.sqlite"), "this is not a database");
    const target = tmp("target2");
    expect(site.cli(["restore", `--from=${broken}`], { DATA_DIR: target }).status).not.toBe(0);
    expect(readdirSync(target)).toEqual([]);
  });
});

describe("the nightly script", () => {
  const script = join(process.cwd(), "deploy", "backup.sh");

  function fakeTools(): { bin: string; log: string } {
    const bin = tmp("bin");
    const log = join(bin, "calls.log");
    for (const tool of ["rclone", "restic"]) {
      writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $@" >> "${log}"\n[ -n "$FAKE_FAIL" ] && exit 3\nif [ "${tool}" = rclone ] && [ "$1" = sync ]; then mkdir -p "$3" && cp -R "$2"/. "$3"/; fi\nexit 0\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    return { bin, log };
  }
  const run = (env: Record<string, string>, bin: string) =>
    spawnSync("sh", [script], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: process.env.HOME ?? "",
        DATA_DIR: site.dataDir,
        SITE_HOSTNAME: site.hostname,
        BACKUP_CLI: `${process.execPath} --import tsx ${join(process.cwd(), "src", "cli.ts")}`,
        BACKUP_STAGING: tmp("staging"),
        ...env,
      },
    });

  it("takes a snapshot and pushes it off-site with rclone", () => {
    const { bin, log } = fakeTools();
    const remote = join(tmp("remote"), "photos");
    const res = run({ RCLONE_REMOTE: remote }, bin);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(readFileSync(log, "utf8")).toMatch(/^rclone sync .+ .+photos$/m);
    expect(existsSync(join(remote, "app.sqlite"))).toBe(true);
    expect(existsSync(join(remote, "originals", photoId))).toBe(true);
  });

  it("pushes it with restic, keeping a limited history", () => {
    const { bin, log } = fakeTools();
    const res = run({ RESTIC_REPOSITORY: "sftp:backup@example.org:/photos" }, bin);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toMatch(/^restic backup /m);
    expect(calls).toMatch(/^restic forget .*--keep-daily/m);
  });

  it("fails loudly when nothing is configured, so the first night does not silently do nothing", () => {
    const { bin } = fakeTools();
    const res = run({}, bin);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/RESTIC_REPOSITORY|RCLONE_REMOTE/);
  });

  it("fails when the off-site tool fails, so the scheduler notices", () => {
    const { bin } = fakeTools();
    const res = run({ RCLONE_REMOTE: join(tmp("remote2"), "x"), FAKE_FAIL: "1" }, bin);
    expect(res.status).not.toBe(0);
  });
});

describe("the admin sees how the backups are going", () => {
  it("shows nothing yet, then the last backup, then a warning when it is overdue", async () => {
    const fresh = await startTestSite({ hostname: "fresh.test" });
    try {
      expect(createOwner(fresh).status).toBe(0);
      const b = new Browser(fresh);
      await b.login();
      const none = await b.getJson<{ backup: { lastAt: string | null; overdue: boolean } }>("/admin/account");
      expect(none.backup).toEqual({ lastAt: null, overdue: false });
      expect(await (await b.get("/admin/account")).text()).toContain("No backup has run yet");

      expect(fresh.cli(["backup", `--to=${tmp("ui")}`]).status).toBe(0);
      const done = await b.getJson<{ backup: { lastAt: string | null; overdue: boolean } }>("/admin/account");
      expect(Date.now() - Date.parse(done.backup.lastAt!)).toBeLessThan(60_000);
      expect(done.backup.overdue).toBe(false);
      expect(await (await b.get("/admin/account")).text()).toContain("Last backup");

      fresh.clock.advance(3 * 24 * 60 * 60 * 1000);
      expect((await b.getJson<{ backup: { overdue: boolean } }>("/admin/account")).backup.overdue).toBe(true);
      expect(await (await b.get("/admin/account")).text()).toContain("overdue");
    } finally {
      await fresh.stop();
    }
  });
});

void mkdirSync;
