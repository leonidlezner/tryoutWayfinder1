import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { registerAdmin } from "./admin.js";
import { schemaVersion } from "./db.js";
import { escapeHtml } from "./html.js";
import type { PhotoService } from "./photos.js";
import type { MediaStore } from "./storage.js";
import { baseSecurityHeaders } from "./security.js";

export interface AppContext {
  hostname: string;
  db: DatabaseSync;
  now: () => number;
  cookieSecure: boolean;
  trustProxy: boolean;
  store: MediaStore;
  photos: PhotoService;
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

  const MEDIA_NAME = /^[0-9a-f]{32}\.(jpg|webp)$/;
  app.get("/media/:file", async (c) => {
    const file = c.req.param("file");
    if (!MEDIA_NAME.test(file)) return c.notFound();
    const data = await ctx.store.readDerivative(file);
    if (!data) return c.notFound();
    return c.body(new Uint8Array(data), 200, {
      "Content-Type": file.endsWith(".webp") ? "image/webp" : "image/jpeg",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  });

  registerAdmin(app, ctx);
  return app;
}
