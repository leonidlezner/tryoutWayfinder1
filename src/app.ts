import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { registerAdmin } from "./admin.js";
import { schemaVersion } from "./db.js";
import { escapeHtml } from "./html.js";
import { baseSecurityHeaders } from "./security.js";

export interface AppContext {
  hostname: string;
  db: DatabaseSync;
  now: () => number;
  cookieSecure: boolean;
  trustProxy: boolean;
}

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();
  app.use("*", baseSecurityHeaders);

  app.get("/healthz", (c) =>
    c.json({ status: "ok", schemaVersion: schemaVersion(ctx.db) }),
  );

  app.get("/", (c) =>
    c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(
        ctx.hostname,
      )}</title></head><body><h1>${escapeHtml(ctx.hostname)}</h1></body></html>`,
    ),
  );

  registerAdmin(app, ctx);
  return app;
}
