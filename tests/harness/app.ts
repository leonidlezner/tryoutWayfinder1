import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../../src/server.js";
import { startFakeRemote, type FakeRemote } from "./fake-remote.js";
import { startFakeSmtp, type FakeSmtp } from "./fake-smtp.js";

export interface TestSite {
  baseUrl: string;
  hostname: string;
  dataDir: string;
  remote: FakeRemote;
  smtp: FakeSmtp;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
}

export async function startTestSite(
  overrides: { hostname?: string } = {},
): Promise<TestSite> {
  const dataDir = await mkdtemp(join(tmpdir(), "photo-site-test-"));
  const remote = await startFakeRemote();
  const smtp = await startFakeSmtp();
  const hostname = overrides.hostname ?? "photos.test";
  const app: RunningApp = await startApp({
    hostname,
    dataDir,
    port: 0,
    host: "127.0.0.1",
  });
  const baseUrl = `http://127.0.0.1:${app.port}`;
  return {
    baseUrl,
    hostname,
    dataDir,
    remote,
    smtp,
    fetch: (path, init) => fetch(baseUrl + path, init),
    async stop() {
      await app.stop();
      await remote.close();
      await smtp.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
