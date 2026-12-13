import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { registerAdmin } from "./admin.js";
import { schemaVersion } from "./db.js";
import type { Federation } from "@fedify/fedify";
import type { SerialQueue } from "./jobs.js";
import type { Mailer } from "./mailer.js";
import type { Publisher } from "./publisher.js";
import { getOwner } from "./owner.js";
import { coverOf, getAlbumByOldSlug, getAlbumBySlug, isInAnyAlbum, listAlbums, members } from "./albums.js";
import { atomFeed, FEED_SIZE, robotsTxt, sitemapXml, type FeedItem, type SitemapEntry } from "./discovery.js";
import { getIdentity } from "./identity.js";
import { findReply, reactionsFor, replyTree } from "./interactions.js";
import { getPhoto, type PhotoService } from "./photos.js";
import {
  countPublicPosts,
  countPublicPostsByTag,
  getPostById,
  getPostByPhoto,
  isTombstoned,
  listPublicPosts,
  listPublicPostsByTag,
  popularTags,
  tagDisplay,
  type Post,
} from "./posts.js";
import { normalizeTag } from "./tags.js";
import { bioToHtml, getProfile } from "./profile.js";
import {
  albumPage,
  albumsPage,
  goneOrMissingPage,
  photoPage,
  profilePage,
  SITE_CSS,
  SITE_CSS_ASSET,
  streamPage,
  tagPage,
  type Chrome,
  type StreamItem,
} from "./public-views.js";
import { baseSecurityHeaders, publicHeaders } from "./security.js";
import type { MediaStore } from "./storage.js";
import { createRequire } from "node:module";

export interface AppContext {
  hostname: string;
  /** Public https origin; every ActivityPub URL is built from it. */
  origin: string;
  db: DatabaseSync;
  now: () => number;
  cookieSecure: boolean;
  trustProxy: boolean;
  store: MediaStore;
  photos: PhotoService;
  queue: SerialQueue;
  pageSize: number;
  /** Largest accepted upload request body, in bytes. */
  maxRequestBytes: number;
  /** Let the server contact private network addresses (only for tests; never in production). */
  allowPrivateNetworks: boolean;
  federation: Federation<void>;
  publisher: Publisher;
  /** Null when no SMTP server is configured. */
  mailer: Mailer | null;
}

const packageVersion = (createRequire(import.meta.url)("../package.json") as { version: string }).version;
const PASS_THROUGH = "x-pass-through";

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();
  const federation = ctx.federation;
  app.use("*", baseSecurityHeaders);

  const chrome = (): Chrome => {
    const owner = getOwner(ctx.db);
    return {
      hostname: ctx.hostname,
      origin: ctx.origin,
      handle: owner ? `@${owner.fediverseName}@${ctx.hostname}` : undefined,
      profileHref: owner ? `/users/${owner.fediverseName}` : undefined,
      authorName: owner ? getProfile(ctx.db).displayName || owner.fediverseName : undefined,
    };
  };

  app.get("/healthz", (c) => c.json({ status: "ok", schemaVersion: schemaVersion(ctx.db) }));

  // NodeInfo is served here, not by Fedify, because Fedify insists on usage statistics and this site
  // deliberately publishes none. These routes come before the federation handoff below.
  app.get("/.well-known/nodeinfo", (c) =>
    c.json({
      links: [
        {
          rel: "http://nodeinfo.diaspora.software/ns/schema/2.1",
          href: `${ctx.origin}/nodeinfo/2.1`,
        },
      ],
    }),
  );
  app.get("/nodeinfo/2.1", (c) =>
    c.json({
      version: "2.1",
      software: { name: "photo-site", version: packageVersion },
      protocols: ["activitypub"],
      services: { inbound: [], outbound: [] },
      openRegistrations: false,
      usage: { users: {} },
      metadata: {},
    }),
  );

  // A retired account is gone for good: its actor and inboxes answer 410 and nothing is processed.
  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (!(path.startsWith("/users/") || path === "/inbox") || !getIdentity(ctx.db).retired) return next();
    const wantsAp = /activity\+json|ld\+json/.test(c.req.header("accept") ?? "") && c.req.method === "GET";
    if (wantsAp) return c.body(JSON.stringify({ "@context": "https://www.w3.org/ns/activitystreams", type: "Tombstone", id: `${ctx.origin}${path}` }), 410, { "Content-Type": "application/activity+json" });
    return c.html(goneOrMissingPage(chrome(), "Gone", "This account has been closed."), 410);
  });

  // Hand ActivityPub and WebFinger requests to Fedify. Anything it does not serve (other paths, or a browser
  // asking for HTML at an actor or Post URL) falls through to the pages below, so one URL can be both.
  app.use("*", async (c, next) => {
    const passThrough = (status: number) => new Response(null, { status, headers: { [PASS_THROUGH]: "1" } });
    const res = await federation.fetch(c.req.raw, {
      contextData: undefined,
      onNotFound: () => passThrough(404),
      onNotAcceptable: () => passThrough(406),
    });
    if (res.headers.get(PASS_THROUGH)) return next();
    return res;
  });

  app.use("/", publicHeaders);
  app.use("/photos/*", publicHeaders);
  app.use("/posts/*", publicHeaders);
  app.use("/users/*", publicHeaders);
  app.use("/tags/*", publicHeaders);
  app.use("/albums", publicHeaders);
  app.use("/albums/*", publicHeaders);

  app.get("/static/site.css", (c) =>
    c.body(SITE_CSS, 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": SITE_CSS_ASSET.cacheControl(c.req.query("v")),
    }),
  );

  const notFound = (c: Context) =>
    c.html(goneOrMissingPage(chrome(), "Not found", "There is nothing here."), 404);

  app.get("/", (c) => {
    const raw = c.req.query("page");
    const page = raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : 0;
    const total = countPublicPosts(ctx.db);
    const pages = Math.max(1, Math.ceil(total / ctx.pageSize));
    if (page < 1 || page > pages) return notFound(c);
    const items = listPublicPosts(ctx.db, ctx.pageSize, (page - 1) * ctx.pageSize).flatMap((post) => {
      const photo = getPhoto(ctx.db, post.photoId);
      return photo?.derivatives ? [{ post, photo }] : [];
    });
    return c.html(streamPage(chrome(), items, page, pages));
  });

  const tagItems = (tag: string, limit: number, offset: number) =>
    listPublicPostsByTag(ctx.db, tag, limit, offset).flatMap((post) => {
      const photo = getPhoto(ctx.db, post.photoId);
      return photo?.derivatives ? [{ post, photo }] : [];
    });

  const feedResponse = (c: Context, path: string, title: string, items: FeedItem[]) =>
    c.body(atomFeed({ origin: ctx.origin, path, title, author: chrome().authorName ?? ctx.hostname, items }), 200, {
      "Content-Type": "application/atom+xml; charset=utf-8",
    });

  app.get("/tags/:tag/feed.atom", (c) => {
    const tag = normalizeTag(c.req.param("tag"));
    const display = tagDisplay(ctx.db, tag);
    if (!display) return notFound(c);
    return feedResponse(c, `/tags/${encodeURIComponent(tag)}`, `#${display} · ${ctx.hostname}`, tagItems(tag, FEED_SIZE, 0));
  });

  app.get("/feed.atom", (c) => {
    const items = listPublicPosts(ctx.db, FEED_SIZE, 0).flatMap((post) => {
      const photo = getPhoto(ctx.db, post.photoId);
      return photo?.derivatives ? [{ post, photo }] : [];
    });
    return feedResponse(c, "/", ctx.hostname, items);
  });

  app.get("/tags/:tag", (c) => {
    const tag = normalizeTag(c.req.param("tag"));
    const display = tagDisplay(ctx.db, tag);
    if (!display) return notFound(c);
    const raw = c.req.query("page");
    const page = raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : 0;
    const pages = Math.max(1, Math.ceil(countPublicPostsByTag(ctx.db, tag) / ctx.pageSize));
    if (page < 1 || page > pages) return notFound(c);
    return c.html(tagPage(chrome(), tag, display, tagItems(tag, ctx.pageSize, (page - 1) * ctx.pageSize), page, pages));
  });

  const albumItems = (albumId: string): StreamItem[] =>
    members(ctx.db, albumId).flatMap((id) => {
      const photo = getPhoto(ctx.db, id);
      return photo?.derivatives ? [{ post: getPostByPhoto(ctx.db, id), photo }] : [];
    });

  app.get("/albums", (c) => {
    const cards = listAlbums(ctx.db).flatMap((album) => {
      const items = albumItems(album.id);
      if (!items.length) return [];
      const coverId = coverOf(ctx.db, album);
      const cover = items.find((i) => i.photo.id === coverId)?.photo ?? items[0]!.photo;
      return [{ slug: album.slug, title: album.title, count: items.length, cover }];
    });
    return c.html(albumsPage(chrome(), cards));
  });

  app.get("/albums/:slug/feed.atom", (c) => {
    const album = getAlbumBySlug(ctx.db, c.req.param("slug"));
    if (!album) return notFound(c);
    const items = albumItems(album.id)
      .filter((i) => !i.post || i.post.visibility === "public")
      .sort((a, b) => (b.post?.postedAt ?? b.photo.takenAt) - (a.post?.postedAt ?? a.photo.takenAt))
      .slice(0, FEED_SIZE);
    return feedResponse(c, `/albums/${album.slug}`, `${album.title} · ${ctx.hostname}`, items);
  });

  app.get("/robots.txt", (c) => c.body(robotsTxt(ctx.origin), 200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" }));

  app.get("/sitemap.xml", (c) => {
    const entries: SitemapEntry[] = [];
    const seen = new Set<string>();
    const add = (path: string, lastmod?: number) => {
      if (!seen.has(path)) {
        seen.add(path);
        entries.push({ loc: `${ctx.origin}${path}`, lastmod });
      }
    };
    const posts = listPublicPosts(ctx.db, 1_000_000, 0);
    add("/", Math.max(0, ...posts.map((p) => p.updatedAt)) || undefined);
    add("/albums");
    const owner = getOwner(ctx.db);
    if (owner) add(`/users/${owner.fediverseName}`);
    for (const album of listAlbums(ctx.db)) if (albumItems(album.id).length) add(`/albums/${album.slug}`);
    for (const tag of popularTags(ctx.db, 3)) add(`/tags/${encodeURIComponent(tag)}`);
    for (const post of posts) if (getPhoto(ctx.db, post.photoId)?.derivatives) add(`/photos/${post.photoId}`, post.updatedAt);
    for (const album of listAlbums(ctx.db)) {
      for (const item of albumItems(album.id)) if (!item.post) add(`/photos/${item.photo.id}`, item.photo.createdAt);
    }
    return c.body(sitemapXml(entries), 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
  });

  app.get("/albums/:slug", (c) => {
    const slug = c.req.param("slug");
    const album = getAlbumBySlug(ctx.db, slug);
    if (album) return c.html(albumPage(chrome(), album, albumItems(album.id)));
    const renamed = getAlbumByOldSlug(ctx.db, slug);
    if (renamed) return c.redirect(`/albums/${renamed.slug}`, 301);
    return notFound(c);
  });

  const renderPhotoPage = (c: Context, post: Post | null, photoId: string) => {
    const photo = /^[A-Za-z0-9_-]{12}$/.test(photoId) ? getPhoto(ctx.db, photoId) : null;
    if (!photo || !photo.derivatives) return notFound(c);
    // A photo without a Post is public only through an Album, and then without any interaction.
    if (!post && !isInAnyAlbum(ctx.db, photo.id)) return notFound(c);
    if (post?.visibility === "unlisted") c.header("X-Robots-Tag", "noindex");
    return c.html(
      photoPage(
        chrome(),
        { post, photo },
        {
          likes: post ? reactionsFor(ctx.db, post.id, "like") : [],
          boosts: post ? reactionsFor(ctx.db, post.id, "boost") : [],
          replies: post ? replyTree(ctx.db, post.id) : [],
        },
      ),
    );
  };

  app.get("/photos/:id", (c) => {
    const id = c.req.param("id");
    if (isTombstoned(ctx.db, "photo", id)) {
      return c.html(goneOrMissingPage(chrome(), "Gone", "This photo has been removed."), 410);
    }
    return renderPhotoPage(c, getPostByPhoto(ctx.db, id), id);
  });

  // A Post's ActivityPub identity. Fedify answers ActivityPub requests; browsers get the photo page.
  app.get("/posts/:id", (c) => {
    const id = c.req.param("id");
    if (isTombstoned(ctx.db, "post", id)) {
      return c.html(goneOrMissingPage(chrome(), "Gone", "This post has been removed."), 410);
    }
    const post = getPostById(ctx.db, id);
    if (!post) {
      // One of the owner's own replies: send readers to the photo it belongs to.
      const own = findReply(ctx.db, `${ctx.origin}/posts/${id}`);
      const ownerPost = own ? getPostById(ctx.db, own.postId) : null;
      if (ownerPost) return c.redirect(`/photos/${ownerPost.photoId}`, 302);
    }
    return renderPhotoPage(c, post, post?.photoId ?? "");
  });

  app.get("/users/:name", (c) => {
    const owner = getOwner(ctx.db);
    if (!owner || owner.fediverseName !== c.req.param("name")) return notFound(c);
    const profile = getProfile(ctx.db);
    const media = (name: string | null) => (name ? `/media/${name}` : null);
    return c.html(
      profilePage(
        chrome(),
        {
          displayName: profile.displayName || owner.fediverseName,
          handle: `@${owner.fediverseName}@${ctx.hostname}`,
          bioHtml: bioToHtml(profile.bio),
          avatarUrl: media(profile.avatar),
          headerUrl: media(profile.header),
          links: profile.links.map((l) => ({ label: l.label, url: l.url, verified: l.verifiedAt !== null })),
        },
        `${ctx.origin}/users/${owner.fediverseName}`,
      ),
    );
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
