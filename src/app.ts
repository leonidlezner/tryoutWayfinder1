import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { registerAdmin } from "./admin.js";
import { schemaVersion } from "./db.js";
import { escapeHtml } from "./html.js";
import { getPhoto, type PhotoService } from "./photos.js";
import { countPublicPosts, getPostByPhoto, isTombstoned, listPublicPosts } from "./posts.js";
import { goneOrMissingPage, photoPage, SITE_CSS, streamPage } from "./public-views.js";
import type { MediaStore } from "./storage.js";
import { baseSecurityHeaders, publicHeaders } from "./security.js";

export interface AppContext {
  hostname: string;
  db: DatabaseSync;
  now: () => number;
  cookieSecure: boolean;
  trustProxy: boolean;
  store: MediaStore;
  photos: PhotoService;
  pageSize: number;
  /** Largest accepted upload request body, in bytes. */
  maxRequestBytes: number;
}

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();
  app.use("*", baseSecurityHeaders);

  app.get("/healthz", (c) =>
    c.json({ status: "ok", schemaVersion: schemaVersion(ctx.db) }),
  );

  app.use("/", publicHeaders);
  app.use("/photos/*", publicHeaders);

  app.get("/static/site.css", (c) =>
    c.body(SITE_CSS, 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    }),
  );

  app.get("/", (c) => {
    const raw = c.req.query("page");
    const page = raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : 0;
    const total = countPublicPosts(ctx.db);
    const pages = Math.max(1, Math.ceil(total / ctx.pageSize));
    if (page < 1 || page > pages) return c.html(goneOrMissingPage(ctx.hostname, "Not found", "There is nothing here."), 404);
    const items = listPublicPosts(ctx.db, ctx.pageSize, (page - 1) * ctx.pageSize).flatMap((post) => {
      const photo = getPhoto(ctx.db, post.photoId);
      return photo?.derivatives ? [{ post, photo }] : [];
    });
    return c.html(streamPage(ctx.hostname, items, page, pages));
  });

  app.get("/photos/:id", (c) => {
    const id = c.req.param("id");
    if (isTombstoned(ctx.db, "photo", id)) {
      return c.html(goneOrMissingPage(ctx.hostname, "Gone", "This photo has been removed."), 410);
    }
    const photo = /^[A-Za-z0-9_-]{12}$/.test(id) ? getPhoto(ctx.db, id) : null;
    const post = photo ? getPostByPhoto(ctx.db, photo.id) : null;
    if (!photo || !photo.derivatives || !post) {
      return c.html(goneOrMissingPage(ctx.hostname, "Not found", "There is nothing here."), 404);
    }
    if (post.visibility === "unlisted") c.header("X-Robots-Tag", "noindex");
    return c.html(photoPage(ctx.hostname, { post, photo }));
  });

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
