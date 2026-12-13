import { versionedAsset } from "./assets.js";
import { escapeHtml as h } from "./html.js";
import type { Reaction, ReplyNode } from "./interactions.js";
import type { Photo } from "./photos.js";
import type { Post } from "./posts.js";
import { captionToPageHtml } from "./tags.js";
import { jsonForScript } from "./discovery.js";

export interface StreamItem {
  /** Null for a photo shown only through an Album. */
  post: Post | null;
  photo: Photo;
}

/** What every public page shows around its content. */
export interface Chrome {
  hostname: string;
  origin: string;
  /** The owner's Handle, e.g. @ansel@photos.example, once an owner exists. */
  handle?: string;
  profileHref?: string;
  /** The owner's display name, for feeds and structured data. */
  authorName?: string;
}

export interface LayoutOptions {
  noindex?: boolean;
  /** The ActivityPub document that describes this page, advertised with rel="alternate". */
  activityPubUrl?: string;
  canonicalUrl?: string;
  /** An Atom feed for this page, advertised with rel="alternate". */
  feedUrl?: string;
  /** What a link preview (OpenGraph, Twitter Card) shows. The image is a path or absolute URL. */
  preview?: { title: string; description: string; image: { url: string; alt: string; width?: number; height?: number } | null; type?: "website" | "article" };
  /** Structured data for search engines, as a JSON-LD object. */
  jsonLd?: unknown;
}

const absolute = (origin: string, url: string) => (/^https?:\/\//.test(url) ? url : `${origin}${url}`);

function previewTags(origin: string, siteName: string, opts: LayoutOptions): string {
  const p = opts.preview;
  if (!p) return "";
  const image = p.image;
  const tags: [string, string, string][] = [
    ["property", "og:site_name", siteName],
    ["property", "og:type", p.type ?? "website"],
    ["property", "og:title", p.title],
    ["property", "og:description", p.description],
    ["property", "og:url", opts.canonicalUrl ?? origin],
    ["name", "twitter:card", image ? "summary_large_image" : "summary"],
    ["name", "twitter:title", p.title],
    ["name", "twitter:description", p.description],
  ];
  if (image) {
    const url = absolute(origin, image.url);
    tags.push(["property", "og:image", url], ["property", "og:image:alt", image.alt], ["name", "twitter:image", url], ["name", "twitter:image:alt", image.alt]);
    if (image.width) tags.push(["property", "og:image:width", String(image.width)]);
    if (image.height) tags.push(["property", "og:image:height", String(image.height)]);
  }
  return "\n" + tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${h(value)}">`).join("\n");
}

const head = (title: string, opts: LayoutOptions = {}, chrome?: Chrome) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="${opts.noindex ? "noindex,nofollow," : ""}noai,noimageai">${chrome ? previewTags(chrome.origin, chrome.hostname, opts) : ""}${opts.canonicalUrl ? `\n<link rel="canonical" href="${h(opts.canonicalUrl)}">` : ""}${
  opts.activityPubUrl ? `\n<link rel="alternate" type="application/activity+json" href="${h(opts.activityPubUrl)}">` : ""
}${opts.feedUrl ? `\n<link rel="alternate" type="application/atom+xml" href="${h(opts.feedUrl)}">` : ""}
<title>${h(title)}</title>${opts.jsonLd ? `\n<script type="application/ld+json">${jsonForScript(opts.jsonLd)}</script>` : ""}
<link rel="stylesheet" href="${SITE_CSS_URL}"></head>`;

export function siteLayout(chrome: Chrome, title: string, body: string, opts: LayoutOptions = {}): string {
  const handle = chrome.handle && chrome.profileHref
    ? `<a class="handle" href="${h(chrome.profileHref)}">${h(chrome.handle)}</a>`
    : "";
  return `${head(title, opts, chrome)}<body>
<header class="top"><a class="site" href="/">${h(chrome.hostname)}</a><nav><a href="/">Stream</a><a href="/albums">Albums</a></nav>${handle}</header>
<main>${body}</main></body></html>`;
}

const previewImage = (item: StreamItem | undefined) => {
  const d = item?.photo.derivatives?.display;
  return d ? { url: d.jpeg, alt: altOf(item!.post), width: d.width, height: d.height } : null;
};

const altOf = (post: Post | null) => (post && !post.decorative ? post.altText : "");

/** Quantised aspect-ratio class (ar-5 ... ar-30) so row layout needs no inline styles. */
function aspectClass(photo: Photo): string {
  const ratio = (photo.width ?? 3) / (photo.height ?? 2);
  return `ar-${Math.min(30, Math.max(5, Math.round(ratio * 10)))}`;
}

export function tile({ post, photo }: StreamItem): string {
  const d = photo.derivatives!;
  return `<a class="tile ${aspectClass(photo)}" href="/photos/${h(photo.id)}"><picture><source type="image/webp" srcset="${h(d.thumb.webp)}"><img src="${h(d.thumb.jpeg)}" alt="${h(altOf(post))}" width="${photo.width}" height="${photo.height}" loading="lazy"></picture></a>`;
}

function pageLinks(current: number, pages: number, base = "/"): string {
  const wanted = new Set<number>([1, pages, current - 2, current - 1, current, current + 1, current + 2]);
  const nums = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const href = (n: number) => (n === 1 ? base : `${base}?page=${n}`);
  const items: string[] = [];
  let last = 0;
  for (const n of nums) {
    if (n - last > 1) items.push('<span class="gap">…</span>');
    items.push(
      n === current ? `<span aria-current="page">${n}</span>` : `<a href="${href(n)}">${n}</a>`,
    );
    last = n;
  }
  const prev = current > 1 ? `<a rel="prev" href="${href(current - 1)}">Newer</a>` : "";
  const next = current < pages ? `<a rel="next" href="${href(current + 1)}">Older</a>` : "";
  return `<nav class="pager" aria-label="Pages">${prev}${items.join("")}${next}</nav>`;
}

export function tagPage(chrome: Chrome, tag: string, display: string, items: StreamItem[], page: number, pages: number): string {
  const base = `/tags/${encodeURIComponent(tag)}`;
  const body = `<h1>#${h(display)}</h1><div class="rows">${items.map(tile).join("")}</div>${pages > 1 ? pageLinks(page, pages, base) : ""}`;
  return siteLayout(chrome, `#${display} · ${chrome.hostname}`, body, {
    canonicalUrl: `${chrome.origin}${base}${page > 1 ? `?page=${page}` : ""}`,
    feedUrl: `${base}/feed.atom`,
    preview: { title: `#${display}`, description: `Photos tagged #${display} on ${chrome.hostname}`, image: previewImage(items[0]) },
  });
}

export interface AlbumCard {
  slug: string;
  title: string;
  count: number;
  cover: Photo | null;
}

export function albumsPage(chrome: Chrome, albums: AlbumCard[]): string {
  const cards = albums
    .map((a) => {
      const d = a.cover?.derivatives;
      const img = d
        ? `<picture><source type="image/webp" srcset="${h(d.thumb.webp)}"><img src="${h(d.thumb.jpeg)}" alt="" width="${a.cover!.width}" height="${a.cover!.height}" loading="lazy"></picture>`
        : "";
      return `<li><a href="/albums/${h(a.slug)}">${img}<span class="title">${h(a.title)}</span> <span class="muted">${a.count} ${a.count === 1 ? "photo" : "photos"}</span></a></li>`;
    })
    .join("");
  const body = `<h1>Albums</h1>${cards ? `<ul class="albums">${cards}</ul>` : '<p class="muted">No albums yet.</p>'}`;
  const cover = albums.find((a) => a.cover?.derivatives)?.cover;
  const d = cover?.derivatives?.display;
  return siteLayout(chrome, `Albums · ${chrome.hostname}`, body, {
    canonicalUrl: `${chrome.origin}/albums`,
    preview: {
      title: `Albums · ${chrome.hostname}`,
      description: `Photo albums on ${chrome.hostname}`,
      image: d ? { url: d.jpeg, alt: "", width: d.width, height: d.height } : null,
    },
  });
}

export function albumPage(chrome: Chrome, album: { slug: string; title: string; description: string }, items: StreamItem[]): string {
  const body = `<h1>${h(album.title)}</h1>${album.description ? `<p class="description">${h(album.description)}</p>` : ""}${
    items.length ? `<div class="rows">${items.map(tile).join("")}</div>` : '<p class="muted">No photos yet.</p>'
  }`;
  return siteLayout(chrome, `${album.title} · ${chrome.hostname}`, body, {
    canonicalUrl: `${chrome.origin}/albums/${album.slug}`,
    feedUrl: `/albums/${album.slug}/feed.atom`,
    preview: {
      title: album.title,
      description: album.description || `${items.length} ${items.length === 1 ? "photo" : "photos"} on ${chrome.hostname}`,
      image: previewImage(items[0]),
    },
  });
}

export function streamPage(chrome: Chrome, items: StreamItem[], page: number, pages: number): string {
  const body = items.length
    ? `<div class="rows">${items.map(tile).join("")}</div>${pages > 1 ? pageLinks(page, pages) : ""}`
    : '<p class="muted">No photos yet.</p>';
  return siteLayout(chrome, chrome.hostname, body, {
    canonicalUrl: `${chrome.origin}/${page > 1 ? `?page=${page}` : ""}`,
    feedUrl: "/feed.atom",
    preview: { title: chrome.hostname, description: `Photos by ${chrome.handle ?? chrome.hostname}`, image: previewImage(items[0]) },
  });
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export interface Interactions {
  likes: Reaction[];
  boosts: Reaction[];
  replies: ReplyNode[];
}

const MAX_NAMED = 20;
const MAX_NESTING = 5;
const isWebUrl = (u: string) => /^https?:\/\//i.test(u);

/** A link to somebody else's page: never trusted, so it carries no referrer or opener. */
const remoteLink = (url: string, label: string, cls = ""): string =>
  isWebUrl(url)
    ? `<a${cls ? ` class="${cls}"` : ""} href="${h(url)}" rel="nofollow noopener noreferrer">${h(label)}</a>`
    : h(label);

function reactionSummary(i: Interactions): string {
  const count = (n: number, one: string, many: string) => `<strong>${n}</strong> ${n === 1 ? one : many}`;
  const parts: string[] = [];
  if (i.likes.length) parts.push(count(i.likes.length, "like", "likes"));
  if (i.boosts.length) parts.push(count(i.boosts.length, "boost", "boosts"));
  if (!parts.length) return "";
  const who = (label: string, list: Reaction[]) => {
    if (!list.length) return "";
    const shown = list.slice(0, MAX_NAMED).map((r) => remoteLink(r.actorId, r.handle));
    const more = list.length > MAX_NAMED ? ` and ${list.length - MAX_NAMED} more` : "";
    return `<p class="who">${label} ${shown.join(", ")}${more}</p>`;
  };
  return `<section class="reactions"><p>${parts.join(" · ")}</p>${who("Liked by", i.likes)}${who("Boosted by", i.boosts)}</section>`;
}

function replyItems(nodes: ReplyNode[], depth: number): string {
  return nodes
    .map((r) => {
      const when = new Date(r.publishedAt).toISOString().slice(0, 10);
      const article = `<article class="reply"><header><strong>${h(r.name)}</strong> ${remoteLink(r.actorId, r.handle, "handle")} <time datetime="${when}">${when}</time> ${remoteLink(r.url, "original", "original")}</header><div class="text">${h(r.content)}</div></article>`;
      if (!r.children.length) return `<li>${article}</li>`;
      // Past the nesting limit, answers stay at the same level so the page does not shrink to nothing.
      return depth >= MAX_NESTING
        ? `<li>${article}</li>${replyItems(r.children, depth)}`
        : `<li>${article}<ol>${replyItems(r.children, depth + 1)}</ol></li>`;
    })
    .join("");
}

const replySection = (replies: ReplyNode[]): string =>
  replies.length ? `<section class="replies"><h2>Replies</h2><ol class="thread">${replyItems(replies, 1)}</ol></section>` : "";

export function photoPage(chrome: Chrome, { post, photo }: StreamItem, interactions: Interactions): string {
  const d = photo.derivatives!;
  const m = photo.metadata;
  const details: [string, string][] = [];
  if (m.camera) details.push(["Camera", m.camera]);
  if (m.lens) details.push(["Lens", m.lens]);
  if (m.exposure) details.push(["Exposure", m.exposure]);
  if (m.aperture) details.push(["Aperture", m.aperture]);
  if (m.iso !== undefined) details.push(["ISO", String(m.iso)]);
  if (m.focalLength) details.push(["Focal length", m.focalLength]);
  details.push(["Taken", dateFormat.format(new Date(photo.takenAt))]);

  const title = post?.caption.split("\n")[0]!.slice(0, 80) || "Photo";
  const body = `<article class="photo">
<picture><source type="image/webp" srcset="${h(d.display.webp)}"><img class="hero" src="${h(d.display.jpeg)}" alt="${h(altOf(post))}" width="${d.display.width}" height="${d.display.height}"></picture>
<div class="cols">
<div class="main">${post ? `<div class="caption">${captionToPageHtml(post.caption, h)}</div>` : ""}${reactionSummary(interactions)}${replySection(interactions.replies)}</div>
<aside><h2>Details</h2><dl>${details.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join("")}</dl></aside>
</div></article>`;
  return siteLayout(chrome, `${title} · ${chrome.hostname}`, body, {
    noindex: post?.visibility === "unlisted",
    activityPubUrl: post ? `${chrome.origin}/posts/${post.id}` : undefined,
    canonicalUrl: `${chrome.origin}/photos/${photo.id}`,
    preview: {
      title,
      description: post?.caption.replace(/\s+/g, " ").slice(0, 200) || `A photo on ${chrome.hostname}`,
      image: previewImage({ post, photo }),
      type: "article",
    },
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ImageObject",
      name: title,
      url: `${chrome.origin}/photos/${photo.id}`,
      contentUrl: `${chrome.origin}${d.display.jpeg}`,
      thumbnailUrl: `${chrome.origin}${d.thumb.jpeg}`,
      width: d.display.width,
      height: d.display.height,
      ...(post?.caption ? { caption: post.caption } : {}),
      ...(altOf(post) ? { description: altOf(post) } : {}),
      datePublished: new Date(post?.postedAt ?? photo.takenAt).toISOString(),
      uploadDate: new Date(photo.createdAt).toISOString(),
      author: { "@type": "Person", name: chrome.authorName ?? chrome.handle ?? chrome.hostname, ...(chrome.profileHref ? { url: `${chrome.origin}${chrome.profileHref}` } : {}) },
    },
  });
}

export const goneOrMissingPage = (chrome: Chrome, title: string, message: string): string =>
  siteLayout(chrome, title, `<h1>${h(title)}</h1><p class="muted">${h(message)}</p>`, { noindex: true });

export interface ProfileView {
  displayName: string;
  handle: string;
  bioHtml: string;
  avatarUrl: string | null;
  headerUrl: string | null;
  links: { label: string; url: string; verified: boolean }[];
}

export function profilePage(chrome: Chrome, profile: ProfileView, actorUrl: string): string {
  const links = profile.links
    .map(
      (l) =>
        `<li><span class="label">${h(l.label)}</span> <a rel="me nofollow noopener" href="${h(l.url)}">${h(l.url.replace(/^https?:\/\//, ""))}</a>${
          l.verified ? ' <span class="verified" title="This site links back to this profile">&#10003; Verified</span>' : ""
        }</li>`,
    )
    .join("");
  const body = `<article class="profile">
${profile.headerUrl ? `<img class="banner" src="${h(profile.headerUrl)}" alt="" width="1500" height="500">` : ""}
<div class="identity">${profile.avatarUrl ? `<img class="avatar" src="${h(profile.avatarUrl)}" alt="" width="96" height="96">` : ""}
<div><h1>${h(profile.displayName)}</h1><p class="handle-line">${h(profile.handle)}</p></div></div>
${profile.bioHtml ? `<div class="bio">${profile.bioHtml}</div>` : ""}
${links ? `<ul class="links">${links}</ul>` : ""}
<p class="muted">Follow from any Mastodon, Pixelfed or other fediverse account by searching for ${h(profile.handle)}.</p>
</article>`;
  return siteLayout(chrome, `${profile.displayName} (${profile.handle})`, body, { activityPubUrl: actorUrl });
}

function buildSiteCss(): string {
  let aspect = "";
  for (let n = 5; n <= 30; n++) {
    aspect += `.ar-${n}{flex:${n} 1 ${n * 22}px;aspect-ratio:${n / 10}}\n`;
  }
  return `*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#222;background:#fff}
a{color:inherit}
.top{display:flex;flex-wrap:wrap;gap:8px 24px;align-items:center;padding:14px 24px;border-bottom:1px solid #eee}
.top .site{font-size:18px;font-weight:700;text-decoration:none}
.top nav a{margin-right:16px;text-decoration:none;color:#555}
main{padding:16px 24px 60px}
.rows{display:flex;flex-wrap:wrap;gap:6px}
.rows::after{content:"";flex-grow:1000000}
.tile{display:block;overflow:hidden;border-radius:3px;background:#eee}
.tile img{display:block;width:100%;height:100%;object-fit:cover}
${aspect}.pager{display:flex;gap:10px;justify-content:center;margin-top:24px}
.pager a,.pager span{padding:2px 8px}.pager [aria-current]{font-weight:700}
.photo{max-width:1100px;margin:0 auto}
.hero{display:block;margin:0 auto;max-width:100%;max-height:75vh;width:auto;height:auto}
.cols{display:grid;grid-template-columns:2fr 1fr;gap:30px;margin-top:16px}
.caption{white-space:pre-line;overflow-wrap:anywhere}
dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;font-size:14px}dt{color:#777}dd{margin:0}
h2{font-size:16px;margin:0 0 8px}
.top .handle{margin-left:auto;color:#555;text-decoration:none;font-size:14px}
.profile{max-width:720px;margin:0 auto}
.banner{display:block;width:100%;height:auto;border-radius:6px}
.identity{display:flex;gap:16px;align-items:center;margin:16px 0}
.avatar{border-radius:50%;object-fit:cover;width:96px;height:96px}
.identity h1{margin:0}.handle-line{margin:2px 0 0;color:#666}
.bio{overflow-wrap:anywhere}.bio p{margin:0 0 8px}
.links{list-style:none;padding:0}.links li{margin:4px 0}.links .label{color:#777;margin-right:6px}
.verified{color:#1a7f37;font-size:13px}
.reactions{margin:16px 0}.reactions p{margin:2px 0}.reactions .who{color:#555;font-size:14px;overflow-wrap:anywhere}
.replies h2{margin-top:24px}
.thread,.thread ol{list-style:none;padding-left:0;margin:0}.thread ol{margin-left:18px;padding-left:12px;border-left:2px solid #e5e5e5}
.thread li{margin:12px 0}.reply header{font-size:14px;color:#555;overflow-wrap:anywhere}
.reply .handle,.reply .original{color:#555}.reply .text{white-space:pre-line;overflow-wrap:anywhere;margin-top:2px}
.muted{color:#777}
.albums{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
.albums a{display:block;text-decoration:none}.albums img{display:block;width:100%;height:auto;aspect-ratio:3/2;object-fit:cover;border-radius:3px;background:#eee}.albums .title{display:block;font-weight:600;margin-top:6px;overflow-wrap:anywhere}
.description{max-width:60ch;overflow-wrap:anywhere}
.top nav{display:flex}
@media (max-width:700px){.cols{grid-template-columns:1fr}main{padding:12px}}
`;
}

export const SITE_CSS = buildSiteCss();
export const SITE_CSS_ASSET = versionedAsset("/static/site.css", SITE_CSS);
export const SITE_CSS_URL = SITE_CSS_ASSET.url;
