import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

/** Minimal systemd unit parser: sections of key=value lines (repeated keys kept in order). */
function unit(path: string): Record<string, Record<string, string[]>> {
  const out: Record<string, Record<string, string[]>> = {};
  let section = "";
  for (const raw of read(path).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const s = /^\[(\w+)\]$/.exec(line);
    if (s) {
      section = s[1]!;
      out[section] = {};
      continue;
    }
    const kv = /^([A-Za-z]+)=(.*)$/.exec(line);
    expect(kv, `not a key=value line in ${path}: ${line}`).not.toBeNull();
    (out[section]![kv![1]!] ??= []).push(kv![2]!);
  }
  return out;
}
const first = (u: ReturnType<typeof unit>, section: string, key: string) => u[section]?.[key]?.[0];

describe("the app unit", () => {
  const u = unit("deploy/systemd/photo-site.service");

  it("runs the built server as its own unprivileged user, restarting on failure, after the network is up", () => {
    expect(first(u, "Service", "ExecStart")).toMatch(/node(js)? .*dist\/server\.js$|node dist\/server\.js$/);
    expect(first(u, "Service", "User")).toBe("photosite");
    expect(first(u, "Service", "Restart")).toMatch(/on-failure|always/);
    expect(first(u, "Unit", "After")).toContain("network-online.target");
    expect(first(u, "Install", "WantedBy")).toBe("multi-user.target");
    expect(first(u, "Service", "ExecStart")).toMatch(/^\/usr\/bin\/node /);
    expect(existsSync(join(root, "src/server.ts"))).toBe(true);
  });

  it("keeps its data in the same layout as Docker: DATA_DIR holds app.sqlite, originals and derivatives", () => {
    expect(first(u, "Service", "StateDirectory")).toBe("photo-site");
    const env = (u.Service!.Environment ?? []).join(" ");
    expect(env).toContain("DATA_DIR=/var/lib/photo-site");
    expect(env).toContain("HOST=127.0.0.1"); // only Caddy talks to it
    expect(env).toContain("TRUST_PROXY=true");
    expect(first(u, "Service", "EnvironmentFile")).toBe("/etc/photo-site/photo-site.env");
  });

  it("is sandboxed", () => {
    expect(first(u, "Service", "NoNewPrivileges")).toBe("true");
    expect(first(u, "Service", "ProtectSystem")).toBe("strict");
    expect(first(u, "Service", "ProtectHome")).toBe("true");
    expect(first(u, "Service", "PrivateTmp")).toBe("true");
  });
});

describe("Caddy on the native path", () => {
  it("proxies the site hostname to the app on localhost", () => {
    const caddyfile = read("deploy/systemd/Caddyfile");
    expect(caddyfile).toContain("{$SITE_HOSTNAME}");
    expect(caddyfile).toContain("reverse_proxy 127.0.0.1:3000");
  });

  it("is started after the app and gets the hostname from the same environment file", () => {
    const u = unit("deploy/systemd/caddy.service.d/photo-site.conf");
    expect(first(u, "Unit", "After")).toContain("photo-site.service");
    expect(first(u, "Unit", "Wants")).toContain("photo-site.service");
    expect(first(u, "Service", "EnvironmentFile")).toBe("/etc/photo-site/photo-site.env");
  });
});

describe("the environment file", () => {
  const env = read("deploy/systemd/photo-site.env.example");
  const config = read("src/config.ts") + read("src/mailer.ts");

  it("sets the hostname and only names settings the app knows", () => {
    expect(env).toMatch(/^SITE_HOSTNAME=\S+/m);
    const names = [...env.matchAll(/^#?\s*([A-Z][A-Z_]+)=/gm)].map((m) => m[1]!);
    for (const name of names) {
      const known = config.includes(name) || /^(RESTIC_|RCLONE_|BACKUP_|KEEP_)/.test(name);
      expect(known, `${name} is not read by the app`).toBe(true);
    }
  });
});

describe("the nightly backup on the native path", () => {
  const service = unit("deploy/systemd/photo-site-backup.service");
  const timer = unit("deploy/systemd/photo-site-backup.timer");

  it("is a one-shot job as the app user, using the same environment file and script as Docker", () => {
    expect(first(service, "Service", "Type")).toBe("oneshot");
    expect(first(service, "Service", "User")).toBe("photosite");
    expect(first(service, "Service", "ExecStart")).toBe("/opt/photo-site/deploy/backup.sh");
    expect(first(service, "Service", "EnvironmentFile")).toBe("/etc/photo-site/photo-site.env");
    const env = (service.Service!.Environment ?? []).join(" ");
    expect(env).toContain("BACKUP_CLI=");
    expect(env).toContain("DATA_DIR=/var/lib/photo-site");
    expect(existsSync(join(root, "deploy/backup.sh"))).toBe(true);
  });

  it("runs every night and catches up after downtime", () => {
    expect(first(timer, "Timer", "OnCalendar")).toMatch(/03:00/);
    expect(first(timer, "Timer", "Persistent")).toBe("true");
    expect(first(timer, "Install", "WantedBy")).toBe("timers.target");
  });
});

describe("the documentation", () => {
  const readme = read("README.md");

  it("covers both deployment paths, installing, upgrading and the native dependencies", () => {
    expect(readme).toMatch(/^## Deploy without Docker \(systemd\)/m);
    for (const needle of [
      "Node.js 24",
      "npm ci",
      "npm run build",
      "systemctl enable --now photo-site",
      "/var/lib/photo-site",
      "HEIC",
      "libvips",
    ]) {
      expect(readme, needle).toContain(needle);
    }
    expect(readme).toMatch(/^### Upgrading/m);
    expect(readme).toMatch(/Docker.*systemd|systemd.*Docker/s);
    expect(readme).toContain("docker compose up -d --build"); // the Docker upgrade
  });

  it("explains how to move a data directory between Docker and systemd", () => {
    expect(readme).toMatch(/Moving between Docker and systemd/);
  });
});
