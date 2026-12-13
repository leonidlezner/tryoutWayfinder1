import { existsSync } from "node:fs";
import { join } from "node:path";
import { createConnection } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestSite, type TestSite } from "./harness/app.js";

describe("walking skeleton", () => {
  let site: TestSite;
  beforeAll(async () => {
    site = await startTestSite({ hostname: "photos.test" });
  });
  afterAll(async () => {
    await site.stop();
  });

  it("serves a home page that names the configured hostname", async () => {
    const res = await site.fetch("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("photos.test");
  });

  it("reports health including the applied schema version", async () => {
    const res = await site.fetch("/healthz");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; schemaVersion: number };
    expect(body.status).toBe("ok");
    expect(body.schemaVersion).toBeGreaterThanOrEqual(1);
  });

  it("keeps all state in a single SQLite file inside the data directory", () => {
    expect(existsSync(join(site.dataDir, "app.sqlite"))).toBe(true);
  });

  it("returns 404 for unknown paths", async () => {
    const res = await site.fetch("/nope");
    expect(res.status).toBe(404);
  });
});

describe("test harness doubles", () => {
  let site: TestSite;
  beforeAll(async () => {
    site = await startTestSite();
  });
  afterAll(async () => {
    await site.stop();
  });

  it("fake remote records requests and serves canned responses", async () => {
    site.remote.respondWith("/users/alice", 200, { id: "alice" });
    const res = await fetch(site.remote.origin + "/users/alice", {
      headers: { accept: "application/activity+json" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "alice" });
    expect(site.remote.received.at(-1)?.path).toBe("/users/alice");
  });

  it("fake SMTP sink captures delivered mail", async () => {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection(site.smtp.port, site.smtp.host);
      const script = [
        "EHLO test",
        "MAIL FROM:<site@photos.test>",
        "RCPT TO:<owner@example.com>",
        "DATA",
        "Subject: hello\r\n\r\nbody\r\n.",
        "QUIT",
      ];
      let i = 0;
      socket.on("data", () => {
        const next = script[i++];
        if (next !== undefined) socket.write(next + "\r\n");
      });
      socket.on("close", resolve);
      socket.on("error", reject);
    });
    expect(site.smtp.messages).toHaveLength(1);
    expect(site.smtp.messages[0]?.to).toEqual(["owner@example.com"]);
    expect(site.smtp.messages[0]?.data).toContain("Subject: hello");
  });
});
