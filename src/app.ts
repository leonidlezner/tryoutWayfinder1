import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { schemaVersion } from "./db.js";

export interface AppContext {
  hostname: string;
  db: DatabaseSync;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();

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

  return app;
}
