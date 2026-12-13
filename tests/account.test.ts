import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Browser, createOwner, OWNER, startTestSite, type TestSite } from "./harness/app.js";

const MINUTE = 60 * 1000;
const NEW_PASSWORD = "amber falcon meadow 4411";
const ANOTHER = "granite orchard lamp 7302";
const THIRD = "cobalt river stone 9087";

let site: TestSite;

/** Mail bodies may be quoted-printable encoded; undo that to read links. */
const decode = (raw: string) =>
  raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const mails = () => site.smtp.messages.map((m) => ({ ...m, text: decode(m.data) }));
const resetLinks = () =>
  mails().flatMap((m) => [...m.text.matchAll(/https:\/\/photos\.test(\/admin\/reset\/[A-Za-z0-9_-]+)/g)].map((x) => x[1]!));
const lastLink = () => resetLinks().at(-1)!;

const anon = () => new Browser(site);
async function loggedIn(password = OWNER.password): Promise<Browser> {
  const b = anon();
  expect((await b.login(OWNER.username, password)).status).toBe(302);
  return b;
}
const askForReset = (b: Browser, email: string) =>
  b.post("/admin/forgot", { email });
async function waitForMails(count: number): Promise<void> {
  for (let i = 0; i < 100 && site.smtp.messages.length < count; i++) await new Promise((r) => setTimeout(r, 30));
}
async function freshReset(): Promise<string> {
  site.clock.advance(61 * MINUTE); // stay under the limit on reset emails per hour
  const before = site.smtp.messages.length;
  await askForReset(anon(), OWNER.email);
  await waitForMails(before + 1);
  return lastLink();
}
let currentPassword = OWNER.password;

beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
  expect(createOwner(site).status).toBe(0);
});
afterAll(async () => {
  await site.stop();
});
beforeEach(() => {
  currentPassword = currentPassword ?? OWNER.password;
});

describe("forgotten password", () => {
  it("offers the reset on the login page when email is configured", async () => {
    const html = await (await anon().get("/admin/login")).text();
    expect(html).toContain('href="/admin/forgot"');
    expect((await anon().get("/admin/forgot")).status).toBe(200);
  });

  it("emails a single-use link to the owner and says the same thing for any address", async () => {
    const known = await askForReset(anon(), OWNER.email);
    const unknown = await askForReset(anon(), "stranger@example.com");
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.text()).toBe(await unknown.text());
    await waitForMails(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(site.smtp.messages).toHaveLength(1);
    const mail = mails()[0]!;
    expect(mail.to).toEqual([OWNER.email]);
    expect(mail.from).toBe("site@photos.test");
    expect(mail.text).toMatch(/Subject: .*password/i);
    expect(resetLinks()).toHaveLength(1);
    expect(mail.text).toMatch(/one hour/i);
  });

  it("matches the address regardless of case", async () => {
    const before = site.smtp.messages.length;
    await askForReset(anon(), OWNER.email.toUpperCase());
    await waitForMails(before + 1);
    expect(site.smtp.messages.length).toBe(before + 1);
  });

  it("lets the link be used once to choose a new password", async () => {
    const link = await freshReset();
    const form = await anon().get(link);
    expect(form.status).toBe(200);
    expect(form.headers.get("referrer-policy")).toBe("same-origin");
    expect(form.headers.get("cache-control")).toContain("no-store");
    const b = anon();
    const res = await b.post(link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/\/admin\/login/);
    // Used: the same link no longer works.
    expect((await anon().get(link)).status).toBe(410);
    expect((await anon().post(link, { password: ANOTHER, confirm: ANOTHER })).status).toBe(410);
    // The old password is gone, the new one works.
    expect((await anon().login(OWNER.username, OWNER.password)).status).toBe(401);
    expect((await anon().login(OWNER.username, NEW_PASSWORD)).status).toBe(302);
    currentPassword = NEW_PASSWORD;
  });

  it("expires after one hour", async () => {
    const link = await freshReset();
    site.clock.advance(59 * MINUTE);
    expect((await anon().get(link)).status).toBe(200);
    site.clock.advance(2 * MINUTE);
    expect((await anon().get(link)).status).toBe(410);
    expect((await anon().post(link, { password: ANOTHER, confirm: ANOTHER })).status).toBe(410);
    expect((await anon().login(OWNER.username, NEW_PASSWORD)).status).toBe(302);
  });

  it("signs out every session", async () => {
    const one = await loggedIn(NEW_PASSWORD);
    const two = await loggedIn(NEW_PASSWORD);
    expect((await one.get("/admin")).status).toBe(200);
    const link = await freshReset();
    expect((await anon().post(link, { password: ANOTHER, confirm: ANOTHER })).status).toBe(302);
    expect((await one.get("/admin")).status).toBe(302);
    expect((await two.get("/admin")).status).toBe(302);
    currentPassword = ANOTHER;
  });

  it("rejects weak or mismatched passwords and keeps the link usable", async () => {
    const link = await freshReset();
    const b = anon();
    expect((await b.post(link, { password: "short", confirm: "short" })).status).toBe(400);
    expect((await b.post(link, { password: "password1234", confirm: "password1234" })).status).toBe(400);
    expect((await b.post(link, { password: NEW_PASSWORD, confirm: "something else entirely" })).status).toBe(400);
    expect((await b.post(link, { password: `${OWNER.username}${OWNER.username}xx`, confirm: `${OWNER.username}${OWNER.username}xx` })).status).toBe(400);
    expect((await b.get(link)).status).toBe(200);
    expect((await b.post(link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(302);
    currentPassword = NEW_PASSWORD;
  });

  it("rejects cross-origin attempts and unknown tokens", async () => {
    const link = await freshReset();
    const res = await anon().post(link, { password: ANOTHER, confirm: ANOTHER }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await anon().get("/admin/reset/not-a-real-token")).status).toBe(410);
    expect((await anon().get(link)).status).toBe(200);
  });

  it("is invalidated by any other password change", async () => {
    const link = await freshReset();
    const cli = site.cli(["changepassword"], { OWNER_PASSWORD: ANOTHER });
    expect(cli.status).toBe(0);
    expect((await anon().get(link)).status).toBe(410);
    currentPassword = ANOTHER;
  });

  it("limits how many reset emails are sent per hour", async () => {
    site.clock.advance(2 * 60 * MINUTE);
    const before = site.smtp.messages.length;
    for (let i = 0; i < 6; i++) await askForReset(anon(), OWNER.email);
    await new Promise((r) => setTimeout(r, 600));
    expect(site.smtp.messages.length - before).toBe(3);
    site.clock.advance(2 * 60 * MINUTE);
    const again = site.smtp.messages.length;
    await askForReset(anon(), OWNER.email);
    await waitForMails(again + 1);
    expect(site.smtp.messages.length).toBe(again + 1);
  });
});

describe("recovery CLI", () => {
  it("changepassword sets a new password, signs everyone out, and refuses weak ones", async () => {
    const b = await loggedIn(currentPassword);
    expect((await b.get("/admin")).status).toBe(200);
    const weak = site.cli(["changepassword"], { OWNER_PASSWORD: "short" });
    expect(weak.status).not.toBe(0);
    expect(weak.stderr).toMatch(/at least 12/i);
    expect((await b.get("/admin")).status).toBe(200); // unchanged by the failed attempt

    const ok = site.cli(["changepassword"], { OWNER_PASSWORD: NEW_PASSWORD });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/password (was )?changed/i);
    expect((await b.get("/admin")).status).toBe(302);
    expect((await anon().login(OWNER.username, currentPassword)).status).toBe(401);
    expect((await anon().login(OWNER.username, NEW_PASSWORD)).status).toBe(302);
    currentPassword = NEW_PASSWORD;
  });

  it("changepassword clears a login lock-out", async () => {
    const b = anon();
    for (let i = 0; i < 4; i++) await b.login(OWNER.username, "wrong password " + i);
    expect((await b.login(OWNER.username, currentPassword)).status).toBe(429);
    expect(site.cli(["changepassword"], { OWNER_PASSWORD: ANOTHER }).status).toBe(0);
    expect((await anon().login(OWNER.username, ANOTHER)).status).toBe(302);
    currentPassword = ANOTHER;
  });

  it("revoke-sessions signs everyone out and leaves the password alone", async () => {
    const one = await loggedIn(currentPassword);
    const two = await loggedIn(currentPassword);
    const res = site.cli(["revoke-sessions"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/signed out/i);
    expect((await one.get("/admin")).status).toBe(302);
    expect((await two.get("/admin")).status).toBe(302);
    expect((await anon().login(OWNER.username, currentPassword)).status).toBe(302);
  });

  it("explains itself when it cannot work", async () => {
    const empty = await startTestSite({ hostname: "empty.test" });
    try {
      const res = empty.cli(["changepassword"], { OWNER_PASSWORD: NEW_PASSWORD });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/no owner/i);
    } finally {
      await empty.stop();
    }
    const missing = site.cli(["changepassword"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/OWNER_PASSWORD|interactive/i);
  });
});

describe("password re-entry for guarded actions", () => {
  let b: Browser;
  const blockDomain = (domain: string) => b.postWithCsrf("/admin/blocks/domain", { domain }, "/admin/blocks");

  beforeAll(async () => {
    b = await loggedIn(currentPassword);
  });

  it("counts signing in as confirming the password", async () => {
    expect((await blockDomain("first.example")).status).toBe(302);
    expect((await b.getJson<{ blocks: { value: string }[] }>("/admin/blocks")).blocks.map((x) => x.value)).toContain("first.example");
  });

  it("is still fine just inside five minutes", async () => {
    site.clock.advance(4 * MINUTE + 50_000);
    expect((await blockDomain("inside.example")).status).toBe(302);
  });

  it("asks again after five minutes, and the guarded action does nothing until then", async () => {
    site.clock.advance(5 * MINUTE + 1000);
    const res = await blockDomain("late.example");
    expect(res.status).toBe(303);
    const where = res.headers.get("location")!;
    expect(where).toMatch(/^\/admin\/reauth\?next=/);
    expect(decodeURIComponent(where)).toContain("/admin/blocks?domain=late.example");
    const blocked = (await b.getJson<{ blocks: { value: string }[] }>("/admin/blocks")).blocks.map((x) => x.value);
    expect(blocked).not.toContain("late.example");
    const page = await (await b.get(where)).text();
    expect(page).toContain('name="password"');
  });

  it("does not ask for routine moderation", async () => {
    site.clock.advance(10 * MINUTE);
    expect((await b.postWithCsrf("/admin/inbox/careful-mode", {}, "/admin/inbox")).status).toBe(302);
    expect((await b.get("/admin/inbox")).status).toBe(200);
  });

  it("accepts the right password, sends the owner back, and starts a new five minutes", async () => {
    const next = "/admin/blocks?domain=late.example";
    const wrong = await b.reauth("definitely not the password 1", next);
    expect(wrong.status).toBe(403);
    expect((await blockDomain("late.example")).status).toBe(303);
    const ok = await b.reauth(currentPassword, next);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe(next);
    expect((await blockDomain("late.example")).status).toBe(302);
    const html = await (await b.get("/admin/blocks?domain=prefilled.example")).text();
    expect(html).toContain('value="prefilled.example"');
  });

  it("only sends the owner somewhere inside the admin", async () => {
    for (const next of ["https://evil.example/", "//evil.example", "/elsewhere", "javascript:alert(1)"]) {
      const res = await b.reauth(currentPassword, next);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/admin");
    }
  });

  it("throttles wrong guesses", async () => {
    site.clock.advance(10 * MINUTE);
    for (let i = 0; i < 3; i++) expect((await b.reauth("wrong password attempt " + i)).status).toBe(403);
    const blocked = await b.reauth(currentPassword);
    expect(blocked.status).toBe(429);
    site.clock.advance(MINUTE);
    expect((await b.reauth(currentPassword)).status).toBe(302);
  });

  it("is required to be signed in at all", async () => {
    expect((await anon().get("/admin/reauth")).status).toBe(302);
    expect((await anon().post("/admin/reauth", { password: currentPassword })).status).toBe(403);
  });
});

describe("account settings", () => {
  let b: Browser;
  const account = "/admin/account";
  beforeAll(async () => {
    b = await loggedIn(currentPassword);
  });

  it("changes the password only with the current one, keeping this session and ending the others", async () => {
    const other = await loggedIn(currentPassword);
    const change = (form: Record<string, string>) => b.postWithCsrf(`${account}/password`, form, account);
    expect((await change({ current_password: "not it at all 1234", password: THIRD, confirm: THIRD })).status).toBe(403);
    expect((await change({ current_password: currentPassword, password: "short", confirm: "short" })).status).toBe(400);
    expect((await change({ current_password: currentPassword, password: ANOTHER, confirm: "mismatch mismatch 1" })).status).toBe(400);
    expect((await anon().login(OWNER.username, currentPassword)).status).toBe(302);

    const link = await freshReset();
    const ok = await change({ current_password: currentPassword, password: THIRD, confirm: THIRD });
    expect(ok.status).toBe(302);
    expect((await b.get("/admin")).status).toBe(200);
    expect((await other.get("/admin")).status).toBe(302);
    expect((await anon().login(OWNER.username, currentPassword)).status).toBe(401);
    expect((await anon().login(OWNER.username, THIRD)).status).toBe(302);
    expect((await anon().get(link)).status).toBe(410); // outstanding reset links die with the old password
    currentPassword = THIRD;
  });

  it("changes the email address only with the password, and resets go to the new one", async () => {
    const change = (form: Record<string, string>) => b.postWithCsrf(`${account}/email`, form, account);
    expect((await change({ current_password: "not it at all 1234", email: "new@example.com" })).status).toBe(403);
    expect((await change({ current_password: currentPassword, email: "not an address" })).status).toBe(400);
    const oldLink = await freshReset();
    expect((await change({ current_password: currentPassword, email: "New@Example.com" })).status).toBe(302);
    expect((await anon().get(oldLink)).status).toBe(410);

    const before = site.smtp.messages.length;
    site.clock.advance(2 * 60 * MINUTE);
    await askForReset(anon(), OWNER.email); // the old address no longer works
    await new Promise((r) => setTimeout(r, 400));
    expect(site.smtp.messages.length).toBe(before);
    await askForReset(anon(), "new@example.com");
    await waitForMails(before + 1);
    expect(site.smtp.messages.at(-1)!.to).toEqual(["new@example.com"]);
  });

  it("shows the account page only to the owner", async () => {
    expect((await anon().get(account)).status).toBe(302);
    const html = await (await b.get(account)).text();
    expect(html).toContain('name="current_password"');
    expect((await anon().post(`${account}/password`, { current_password: "x", password: "y", confirm: "y" })).status).toBe(403);
  });
});

describe("email trouble", () => {
  it("starts without email, warns, and tells the owner what to do instead", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bare = await startTestSite({ hostname: "bare.test", smtp: "none" });
    try {
      expect(warn.mock.calls.flat().join(" ")).toMatch(/SMTP/);
      expect(warn.mock.calls.flat().join(" ")).toMatch(/changepassword/);
      expect(createOwner(bare).status).toBe(0);
      const b = new Browser(bare);
      const login = await (await b.get("/admin/login")).text();
      expect(login).not.toContain("/admin/forgot");
      const forgot = await b.get("/admin/forgot");
      expect(forgot.status).toBe(200);
      expect(await forgot.text()).toMatch(/changepassword/);
      expect((await b.post("/admin/forgot", { email: OWNER.email })).status).toBe(404);
      expect((await bare.fetch("/healthz")).status).toBe(200);
      expect((await b.login()).status).toBe(302);
    } finally {
      warn.mockRestore();
      await bare.stop();
    }
  });

  it("does not fail the request, or leak anything, when sending mail fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = await startTestSite({ hostname: "broken.test", smtp: "broken" });
    try {
      expect(createOwner(broken).status).toBe(0);
      const res = await new Browser(broken).post("/admin/forgot", { email: OWNER.email });
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 500));
      expect(broken.smtp.messages).toHaveLength(0);
    } finally {
      err.mockRestore();
      await broken.stop();
    }
  });
});
