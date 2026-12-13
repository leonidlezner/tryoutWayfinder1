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
