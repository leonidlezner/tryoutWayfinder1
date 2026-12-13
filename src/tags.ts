export interface Hashtag {
  /** Case-insensitive identity, used in URLs and lookups. */
  tag: string;
  /** The casing as written. */
  display: string;
}

const MAX_TAG_LENGTH = 100;

/** A # that starts a tag: not glued to a preceding word character, then letters, digits or underscores. */
const HASHTAG = /(?<![\p{L}\p{N}_&/#])#([\p{L}\p{N}_]+)/gu;

export function normalizeTag(display: string): string {
  return display.normalize("NFKC").toLowerCase();
}

/** Hashtags in order of first appearance, de-duplicated case-insensitively. Digit-only tags don't count. */
export function extractHashtags(caption: string): Hashtag[] {
  const seen = new Set<string>();
  const out: Hashtag[] = [];
  for (const match of caption.matchAll(HASHTAG)) {
    const display = match[1]!;
    if (/^\d+$/.test(display) || display.length > MAX_TAG_LENGTH) continue;
    const tag = normalizeTag(display);
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push({ tag, display });
  }
  return out;
}

/** The caption as HTML for ActivityPub: escaped text, line breaks, and hashtags as links to their tag page. */
export function captionToHtml(caption: string, tagUrl: (tag: string) => string, escape: (s: string) => string): string {
  const paragraphs = caption
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return paragraphs
    .map((paragraph) => {
      let out = "";
      let last = 0;
      for (const m of paragraph.matchAll(HASHTAG)) {
        const display = m[1]!;
        if (/^\d+$/.test(display) || display.length > MAX_TAG_LENGTH) continue;
        out += escape(paragraph.slice(last, m.index));
        out += `<a href="${escape(tagUrl(normalizeTag(display)))}" class="mention hashtag" rel="tag">#<span>${escape(display)}</span></a>`;
        last = m.index + m[0].length;
      }
      out += escape(paragraph.slice(last));
      return `<p>${out.replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

/** The caption for a web page: escaped text with hashtags linked to their tag page, line breaks kept. */
export function captionToPageHtml(caption: string, escape: (s: string) => string): string {
  let out = "";
  let last = 0;
  for (const m of caption.matchAll(HASHTAG)) {
    const display = m[1]!;
    if (/^\d+$/.test(display) || display.length > MAX_TAG_LENGTH) continue;
    out += escape(caption.slice(last, m.index));
    out += `<a href="/tags/${encodeURIComponent(normalizeTag(display))}" rel="tag">#${escape(display)}</a>`;
    last = m.index + m[0].length;
  }
  return (out + escape(caption.slice(last))).replace(/\n/g, "<br>");
}
