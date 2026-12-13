import { createSign, generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../../src/server.js";
import { startFakeRemote, type FakeRemote } from "./fake-remote.js";
import { startFakeSmtp, type FakeSmtp } from "./fake-smtp.js";

export const DAY = 24 * 60 * 60 * 1000;

export interface Clock {
  now(): number;
  advance(ms: number): void;
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface TestSite {
  readonly baseUrl: string;
  hostname: string;
  dataDir: string;
  remote: FakeRemote;
  smtp: FakeSmtp;
  clock: Clock;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Stops the app and starts it again on the same data directory (as after a deploy or crash). */
  restart(): Promise<void>;
  cli(args: string[], env?: Record<string, string>): CliResult;
  stop(): Promise<void>;
}

export async function startTestSite(
  overrides: {
    hostname?: string;
    pageSize?: number;
    maxRequestBytes?: number;
    allowPrivateNetworks?: boolean;
    /** "none" starts without email configured; "broken" points at a port nothing listens on. Default: the fake sink. */
    smtp?: "sink" | "none" | "broken";
    /** Start on this existing directory (for example a restored backup) instead of a fresh one. */
    dataDir?: string;
  } = {},
): Promise<TestSite> {
  const dataDir = overrides.dataDir ?? (await mkdtemp(join(tmpdir(), "photo-site-test-")));
  const remote = await startFakeRemote();
  const smtp = await startFakeSmtp();
  const hostname = overrides.hostname ?? "photos.test";
  let offset = 0;
  const clock: Clock = {
    now: () => Date.now() + offset,
    advance: (ms) => {
      offset += ms;
    },
  };
  const launch = () =>
    startApp(
      {
        hostname,
        dataDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecure: true,
        trustProxy: false,
        publicOrigin: `https://${hostname}`,
        smtp:
          (overrides.smtp ?? "sink") === "none"
            ? null
            : {
                host: "127.0.0.1",
                port: overrides.smtp === "broken" ? 1 : smtp.port,
                secure: "none",
                from: `site@${hostname}`,
              },
      },
      {
        now: clock.now,
        pageSize: overrides.pageSize,
        maxRequestBytes: overrides.maxRequestBytes,
        allowPrivateNetworks: overrides.allowPrivateNetworks ?? true,
        queuePollMs: 40,
        notifierPollMs: 30,
      },
    );
  let app: RunningApp = await launch();
  return {
    get baseUrl() {
      return `http://127.0.0.1:${app.port}`;
    },
    hostname,
    dataDir,
    remote,
    smtp,
    clock,
    fetch: (path, init) => fetch(`http://127.0.0.1:${app.port}` + path, { redirect: "manual", ...init }),
    async restart() {
      await app.stop();
      app = await launch();
    },
    cli(args, env = {}) {
      const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
        env: { ...process.env, DATA_DIR: dataDir, SITE_HOSTNAME: hostname, ...env },
        encoding: "utf8",
      });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    async stop() {
      await app.stop();
      await remote.close();
      await smtp.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export const OWNER = {
  username: "owner",
  fediverseName: "ansel",
  email: "owner@example.com",
  password: "violet lantern harbour 2026",
};

export function createOwner(site: TestSite, overrides: Partial<typeof OWNER> = {}): CliResult {
  const o = { ...OWNER, ...overrides };
  return site.cli(
    [
      "createowner",
      `--username=${o.username}`,
      `--fediverse-name=${o.fediverseName}`,
      `--email=${o.email}`,
    ],
    { OWNER_PASSWORD: o.password },
  );
}

/** A tiny cookie-jar client that behaves like a browser for same-origin form posts. */
export class Browser {
  private cookies = new Map<string, string>();
  constructor(private site: TestSite) {}

  private absorb(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  get hasSession(): boolean {
    return this.cookies.size > 0;
  }

  async get(path: string): Promise<Response> {
    const res = await this.site.fetch(path, { headers: { cookie: this.cookieHeader } });
    this.absorb(res);
    return res;
  }

  async post(
    path: string,
    form: Record<string, string> = {},
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const res = await this.site.fetch(path, {
      method: "POST",
      headers: {
        cookie: this.cookieHeader,
        origin: this.site.baseUrl,
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: new URLSearchParams(form).toString(),
    });
    this.absorb(res);
    return res;
  }

  async upload(
    files: { name: string; data: Buffer; type?: string }[],
    opts: { json?: boolean; allowDuplicates?: boolean } = {},
  ): Promise<Response> {
    const form = new FormData();
    form.set("_csrf", await this.csrfToken());
    if (opts.allowDuplicates) form.set("allow_duplicates", "on");
    for (const f of files) {
      form.append("files", new Blob([new Uint8Array(f.data)], { type: f.type ?? "application/octet-stream" }), f.name);
    }
    const res = await this.site.fetch("/admin/photos", {
      method: "POST",
      headers: {
        cookie: this.cookieHeader,
        origin: this.site.baseUrl,
        ...(opts.json ? { accept: "application/json" } : {}),
      },
      body: form,
    });
    this.absorb(res);
    return res;
  }

  /** A multipart form post with CSRF token, like the admin profile form. */
  async postMultipart(
    path: string,
    fields: Record<string, string>,
    files: { field: string; name: string; data: Buffer }[] = [],
    tokenPage = path,
  ): Promise<Response> {
    const form = new FormData();
    form.set("_csrf", await this.csrfToken(tokenPage));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    for (const f of files) form.append(f.field, new Blob([new Uint8Array(f.data)]), f.name);
    const res = await this.site.fetch(path, {
      method: "POST",
      headers: { cookie: this.cookieHeader, origin: this.site.baseUrl },
      body: form,
    });
    this.absorb(res);
    return res;
  }

  async getJson<T = unknown>(path: string): Promise<T> {
    const res = await this.site.fetch(path, {
      headers: { cookie: this.cookieHeader, accept: "application/json" },
    });
    this.absorb(res);
    return (await res.json()) as T;
  }

  /** Confirms the password again, as the re-authentication page does, and returns where it leads. */
  async reauth(password = OWNER.password, next = "/admin"): Promise<Response> {
    return this.postWithCsrf("/admin/reauth", { password, next }, `/admin/reauth?next=${encodeURIComponent(next)}`);
  }

  async csrfToken(path = "/admin"): Promise<string> {
    const html = await (await this.get(path)).text();
    const m = /name="_csrf" value="([^"]+)"/.exec(html);
    if (!m) throw new Error(`no CSRF token on ${path}`);
    return m[1]!;
  }

  async login(username = OWNER.username, password = OWNER.password): Promise<Response> {
    return this.post("/admin/login", { username, password });
  }

  async postWithCsrf(
    path: string,
    form: Record<string, string> = {},
    tokenPage = "/admin",
  ): Promise<Response> {
    return this.post(path, { ...form, _csrf: await this.csrfToken(tokenPage) });
  }
}

/** What a remote fediverse server does when it fetches an actor: a signed GET (draft-cavage HTTP Signatures). */
export function signedGet(url: string, keyId = "https://remote.test/users/bob#main-key"): RequestInit {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const u = new URL(url);
  const date = new Date().toUTCString();
  const signingString = `(request-target): get ${u.pathname}${u.search}\nhost: ${u.host}\ndate: ${date}`;
  const signature = createSign("sha256").update(signingString).sign(privateKey, "base64");
  return {
    headers: {
      accept: 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
      date,
      host: u.host,
      signature: `keyId="${keyId}",algorithm="rsa-sha256",headers="(request-target) host date",signature="${signature}"`,
    },
  };
}
