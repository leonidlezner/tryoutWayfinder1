import { escapeHtml as h } from "./html.js";
import type { Photo } from "./photos.js";
import type { Post } from "./posts.js";

export interface StreamItem {
  post: Post;
  photo: Photo;
}

const head = (title: string, opts: { noindex?: boolean } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${
  opts.noindex ? '\n<meta name="robots" content="noindex,nofollow">' : ""
}
<title>${h(title)}</title>
<link rel="stylesheet" href="/static/site.css"></head>`;

export function siteLayout(hostname: string, title: string, body: string, opts: { noindex?: boolean } = {}): string {
  return `${head(title, opts)}<body>
<header class="top"><a class="site" href="/">${h(hostname)}</a><nav><a href="/">Stream</a></nav></header>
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

export function streamPage(hostname: string, items: StreamItem[], page: number, pages: number): string {
  const body = items.length
    ? `<div class="rows">${items.map(tile).join("")}</div>${pages > 1 ? pageLinks(page, pages) : ""}`
    : '<p class="muted">No photos yet.</p>';
  return siteLayout(hostname, hostname, body);
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export function photoPage(hostname: string, { post, photo }: StreamItem): string {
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
  return siteLayout(hostname, `${title} · ${hostname}`, body, { noindex: post.visibility === "unlisted" });
}

export const goneOrMissingPage = (hostname: string, title: string, message: string): string =>
  siteLayout(hostname, title, `<h1>${h(title)}</h1><p class="muted">${h(message)}</p>`, { noindex: true });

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
.muted{color:#777}
@media (max-width:700px){.cols{grid-template-columns:1fr}main{padding:12px}}
`;
}

export const SITE_CSS = buildSiteCss();
