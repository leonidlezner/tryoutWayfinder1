import { escapeHtml as h } from "./html.js";
import type { Photo } from "./photos.js";
import type { Post } from "./posts.js";
import { captionToPageHtml } from "./tags.js";

export const FEED_SIZE = 20;

/** Crawlers that collect pictures and text to train AI models. Fediverse software is not on this list. */
export const AI_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "CCBot",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "Google-Extended",
  "Applebot-Extended",
  "Bytespider",
  "Meta-ExternalAgent",
  "Meta-ExternalFetcher",
  "Amazonbot",
  "cohere-ai",
  "Diffbot",
  "ImagesiftBot",
  "Omgilibot",
  "PerplexityBot",
  "FacebookBot",
];

export function robotsTxt(origin: string): string {
  const blocked = AI_CRAWLERS.map((bot) => `User-agent: ${bot}\nDisallow: /\n`).join("\n");
  // Nothing here touches /users, /inbox, /posts, /.well-known or /nodeinfo: servers do not read this file for
  // federation, and search engines should be able to see the public pages.
  return `${blocked}
User-agent: *
Disallow: /admin

Sitemap: ${origin}/sitemap.xml
`;
}

export interface FeedItem {
  photo: Photo;
  post: Post | null;
}

const feedDate = (ms: number) => new Date(ms).toISOString();
const altOf = (post: Post | null) => (post && !post.decorative ? post.altText : "");

export function atomFeed(input: {
  origin: string;
  /** Path of the page the feed belongs to, e.g. "/albums/trip"; the feed itself is `${path}/feed.atom`. */
  path: string;
  title: string;
  author: string;
  items: FeedItem[];
}): string {
  const { origin, path, title, author, items } = input;
  const self = `${origin}${path === "/" ? "" : path}/feed.atom`;
  const page = `${origin}${path}`;
  const entries = items.map(({ post, photo }) => {
    const url = `${origin}/photos/${photo.id}`;
    const display = photo.derivatives!.display;
    const heading = post?.caption.split("\n")[0]!.slice(0, 80) || "Photo";
    const published = post?.postedAt ?? photo.takenAt;
    const updated = post?.updatedAt ?? photo.createdAt;
    const html = `<p><img src="${origin}${display.jpeg}" alt="${h(altOf(post))}" width="${display.width}" height="${display.height}"></p>${
      post?.caption ? `<p>${captionToPageHtml(post.caption, h)}</p>` : ""
    }`;
    return `<entry><id>${h(url)}</id><title>${h(heading)}</title><link rel="alternate" href="${h(url)}"/><published>${feedDate(published)}</published><updated>${feedDate(updated)}</updated><content type="html">${h(html)}</content></entry>`;
  });
  const updated = Math.max(0, ...items.map((i) => i.post?.updatedAt ?? i.photo.createdAt));
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><id>${h(page)}</id><title>${h(title)}</title><author><name>${h(author)}</name></author><link rel="self" href="${h(self)}"/><link rel="alternate" href="${h(page)}"/><updated>${feedDate(updated)}</updated>
${entries.join("\n")}
</feed>
`;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: number;
}

export function sitemapXml(entries: SitemapEntry[]): string {
  const rows = entries
    .map((e) => `<url><loc>${h(e.loc)}</loc>${e.lastmod ? `<lastmod>${feedDate(e.lastmod).slice(0, 10)}</lastmod>` : ""}</url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows}
</urlset>
`;
}

/** JSON for a <script type="application/ld+json"> block: nothing in it can close the tag. */
export const jsonForScript = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
