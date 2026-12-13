import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Browser,
  createOwner,
  DAY,
  OWNER,
  startTestSite,
  type TestSite,
} from "./harness/app.js";

let site: TestSite;
beforeAll(async () => {
  site = await startTestSite({ hostname: "photos.test" });
});
afterAll(async () => {
  await site.stop();
});

describe("createowner CLI", () => {
  it("refuses weak passwords", () => {
    const short = createOwner(site, { password: "short" });
    expect(short.status).not.toBe(0);
    expect(short.stderr).toMatch(/at least 12/i);
    const common = createOwner(site, { password: "password1234" });
    expect(common.status).not.toBe(0);
    expect(common.stderr).toMatch(/common/i);
  });

  it("creates the owner and refuses a second one", () => {
    const first = createOwner(site);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("@ansel@photos.test");
    const second = createOwner(site, { username: "someone-else" });
    expect(second.status).not.toBe(0);
    expect(second.stderr).toMatch(/already exists/i);
  });
});

describe("sign-in", () => {
  it("rejects unauthenticated access to /admin", async () => {
    const res = await site.fetch("/admin");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/login");
    expect(await res.text()).not.toContain("Library");
  });

  it("rejects unauthenticated admin POSTs", async () => {
    const b = new Browser(site);
    const res = await b.post("/admin/logout", {});
    expect(res.status).toBe(403);
  });

  it("signs in with the right password and sets a hardened session cookie", async () => {
    const b = new Browser(site);
    const res = await b.login();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin");
    const cookie = res.headers.getSetCookie().join("\n");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Path=\//);
    const admin = await b.get("/admin");
    expect(admin.status).toBe(200);
    const html = await admin.text();
    for (const tab of ["Library", "Albums", "Inbox"]) expect(html).toContain(tab);
  });

  it("gives the same generic error for a wrong password and an unknown user", async () => {
    const b = new Browser(site);
    const wrong = await b.login(OWNER.username, "definitely not it 123");
    const unknown = await b.login("nobody", "definitely not it 123");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.text()).toBe(await unknown.text());
    expect(b.hasSession).toBe(false);
  });

  it("rejects cross-origin login attempts", async () => {
    const b = new Browser(site);
    const res = await b.post(
      "/admin/login",
      { username: OWNER.username, password: OWNER.password },
      { origin: "https://evil.example" },
    );
    expect(res.status).toBe(403);
    expect(b.hasSession).toBe(false);
  });
});

describe("login throttling", () => {
  it("escalates delays instead of locking out, and recovers after waiting", async () => {
    site.clock.advance(2 * DAY); // failures from earlier tests are forgotten after 24h
    const b = new Browser(site);
    for (let i = 0; i < 3; i++) {
      expect((await b.login(OWNER.username, "wrong password " + i)).status).toBe(401);
    }
    const blocked = await b.login(OWNER.username, "wrong again 1234");
    expect(blocked.status).toBe(429);
    const first = Number(blocked.headers.get("retry-after"));
    expect(first).toBeGreaterThan(0);

    // Even the correct password is refused during the delay window.
    expect((await b.login()).status).toBe(429);

    site.clock.advance((first + 1) * 1000);
    expect((await b.login(OWNER.username, "wrong again 5678")).status).toBe(401);
    const second = await b.login(OWNER.username, "wrong again 9999");
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(first);

    site.clock.advance(60 * 60 * 1000);
    expect((await b.login()).status).toBe(302);
  });

  it("throttles unknown usernames too, so accounts cannot be probed", async () => {
    const b = new Browser(site);
    site.clock.advance(DAY);
    for (let i = 0; i < 3; i++) await b.login("ghost", "wrong password " + i);
    expect((await b.login("ghost", "wrong password x")).status).toBe(429);
    site.clock.advance(DAY);
  });
});

describe("sessions", () => {
  let b: Browser;
  beforeEach(async () => {
    site.clock.advance(DAY);
    b = new Browser(site);
    expect((await b.login()).status).toBe(302);
  });

  it("lasts 30 days from last use (sliding) and expires after that", async () => {
    site.clock.advance(29 * DAY);
    expect((await b.get("/admin")).status).toBe(200);
    site.clock.advance(29 * DAY);
    expect((await b.get("/admin")).status).toBe(200);
    site.clock.advance(31 * DAY);
    const res = await b.get("/admin");
    expect(res.status).toBe(302);
  });

  it("lists sessions and revokes another one", async () => {
    const other = new Browser(site);
    expect((await other.login()).status).toBe(302);
    const html = await (await b.get("/admin/sessions")).text();
    expect(html).toContain("(this session)");
    const ids = [...html.matchAll(/name="session_id" value="([^"]+)"/g)].map((m) => m[1]!);
    expect(html.match(/\(this session\)/g)).toHaveLength(1);
    // The current session has no revoke button; every other session does.
    expect(ids.length).toBeGreaterThanOrEqual(1);

    expect((await other.get("/admin")).status).toBe(200);
    for (const id of ids) {
      await b.postWithCsrf("/admin/sessions/revoke", { session_id: id }, "/admin/sessions");
    }
    expect((await other.get("/admin")).status).toBe(302);
    expect((await b.get("/admin")).status).toBe(200);
  });

  it("signs out everywhere", async () => {
    const other = new Browser(site);
    expect((await other.login()).status).toBe(302);
    const res = await b.postWithCsrf("/admin/logout-all");
    expect(res.status).toBe(302);
    expect((await b.get("/admin")).status).toBe(302);
    expect((await other.get("/admin")).status).toBe(302);
  });

  it("signs out the current session only", async () => {
    const other = new Browser(site);
    expect((await other.login()).status).toBe(302);
    expect((await b.postWithCsrf("/admin/logout")).status).toBe(302);
    expect((await b.get("/admin")).status).toBe(302);
    expect((await other.get("/admin")).status).toBe(200);
  });
});

describe("admin hardening", () => {
  let b: Browser;
  beforeAll(async () => {
    site.clock.advance(DAY);
    b = new Browser(site);
    expect((await b.login()).status).toBe(302);
  });

  it("sends strict CSP, security headers, no-store and noindex on admin pages", async () => {
    const res = await b.get("/admin");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBeTruthy();
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(await res.text()).toContain('name="robots" content="noindex');
  });

  it("also sends no-store and noindex on the login page", async () => {
    const res = await site.fetch("/admin/login");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("rejects authenticated POSTs without a valid CSRF token", async () => {
    const missing = await b.post("/admin/logout", {});
    expect(missing.status).toBe(403);
    const wrong = await b.post("/admin/logout", { _csrf: "nope" });
    expect(wrong.status).toBe(403);
    expect((await b.get("/admin")).status).toBe(200);
  });

  it("rejects authenticated POSTs from another origin even with a valid token", async () => {
    const token = await b.csrfToken();
    const res = await b.post("/admin/logout", { _csrf: token }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await b.get("/admin")).status).toBe(200);
  });

  it("serves the admin stylesheet without inline styles or scripts", async () => {
    const html = await (await b.get("/admin")).text();
    expect(html).not.toMatch(/<style|<script|style=|onclick=/i);
    const css = await site.fetch("/admin/static/admin.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
  });
});
