import { escapeHtml as h } from "./html.js";
import type { Photo } from "./photos.js";
import type { Post } from "./posts.js";

export interface StreamItem {
  post: Post;
  photo: Photo;
}

/** What every public page shows around its content. */
export interface Chrome {
  hostname: string;
  origin: string;
  /** The owner's Handle, e.g. @ansel@photos.example, once an owner exists. */
  handle?: string;
  profileHref?: string;
}

export interface LayoutOptions {
  noindex?: boolean;
  /** The ActivityPub document that describes this page, advertised with rel="alternate". */
  activityPubUrl?: string;
  canonicalUrl?: string;
}

const head = (title: string, opts: LayoutOptions = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${
  opts.noindex ? '\n<meta name="robots" content="noindex,nofollow">' : ""
}${opts.canonicalUrl ? `\n<link rel="canonical" href="${h(opts.canonicalUrl)}">` : ""}${
  opts.activityPubUrl ? `\n<link rel="alternate" type="application/activity+json" href="${h(opts.activityPubUrl)}">` : ""
}
<title>${h(title)}</title>
<link rel="stylesheet" href="/static/site.css"></head>`;

export function siteLayout(chrome: Chrome, title: string, body: string, opts: LayoutOptions = {}): string {
  const handle = chrome.handle && chrome.profileHref
    ? `<a class="handle" href="${h(chrome.profileHref)}">${h(chrome.handle)}</a>`
    : "";
  return `${head(title, opts)}<body>
<header class="top"><a class="site" href="/">${h(chrome.hostname)}</a><nav><a href="/">Stream</a></nav>${handle}</header>
<main>${body}</main></body></html>`;
}

const altOf = (post: Post) => (post.decorative ? "" : post.altText);

/** Quantised aspect-ratio class (ar-5 ... ar-30) so row layout needs no inline styles. */
function aspectClass(photo: Photo): string {
  const ratio = (photo.width ?? 3) / (photo.height ?? 2);
  return `ar-${Math.min(30, Math.max(5, Math.round(ratio * 10)))}`;
}

export function tile({ post, photo }: StreamItem): string {
  const d = photo.derivatives!;
  return `<a class="tile ${aspectClass(photo)}" href="/photos/${h(photo.id)}"><picture><source type="image/webp" srcset="${h(d.thumb.webp)}"><img src="${h(d.thumb.jpeg)}" alt="${h(altOf(post))}" width="${photo.width}" height="${photo.height}" loading="lazy"></picture></a>`;
}

function pageLinks(current: number, pages: number): string {
  const wanted = new Set<number>([1, pages, current - 2, current - 1, current, current + 1, current + 2]);
  const nums = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const href = (n: number) => (n === 1 ? "/" : `/?page=${n}`);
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

export function streamPage(chrome: Chrome, items: StreamItem[], page: number, pages: number): string {
  const body = items.length
    ? `<div class="rows">${items.map(tile).join("")}</div>${pages > 1 ? pageLinks(page, pages) : ""}`
    : '<p class="muted">No photos yet.</p>';
  return siteLayout(chrome, chrome.hostname, body);
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export function photoPage(chrome: Chrome, { post, photo }: StreamItem): string {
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

  const title = post.caption.split("\n")[0]!.slice(0, 80) || "Photo";
  const body = `<article class="photo">
<picture><source type="image/webp" srcset="${h(d.display.webp)}"><img class="hero" src="${h(d.display.jpeg)}" alt="${h(altOf(post))}" width="${d.display.width}" height="${d.display.height}"></picture>
<div class="cols">
<div class="caption">${post.caption ? h(post.caption) : ""}</div>
<aside><h2>Details</h2><dl>${details.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join("")}</dl></aside>
</div></article>`;
  return siteLayout(chrome, `${title} · ${chrome.hostname}`, body, {
    noindex: post.visibility === "unlisted",
    activityPubUrl: `${chrome.origin}/posts/${post.id}`,
    canonicalUrl: `${chrome.origin}/photos/${photo.id}`,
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
<div class="who">${profile.avatarUrl ? `<img class="avatar" src="${h(profile.avatarUrl)}" alt="" width="96" height="96">` : ""}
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
.top{display:flex;gap:24px;align-items:center;padding:14px 24px;border-bottom:1px solid #eee}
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
.who{display:flex;gap:16px;align-items:center;margin:16px 0}
.avatar{border-radius:50%;object-fit:cover;width:96px;height:96px}
.who h1{margin:0}.handle-line{margin:2px 0 0;color:#666}
.bio{overflow-wrap:anywhere}.bio p{margin:0 0 8px}
.links{list-style:none;padding:0}.links li{margin:4px 0}.links .label{color:#777;margin-right:6px}
.verified{color:#1a7f37;font-size:13px}
.muted{color:#777}
@media (max-width:700px){.cols{grid-template-columns:1fr}main{padding:12px}}
`;
}

export const SITE_CSS = buildSiteCss();
