const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1]!.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 32 && code !== 10 || code > 0x10ffff) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

export const MAX_REMOTE_TEXT = 2000;

/**
 * Reduces HTML from another server to plain text: line breaks are kept, every tag is dropped along with
 * the contents of script and style elements, and entities are decoded. Nothing it returns is markup, and
 * it is escaped again whenever it is shown.
 */
export function htmlToText(html: string): string {
  const text = html
    .slice(0, 50_000)
    .replace(/<(script|style|template|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|blockquote|h[1-6])\s*>/gi, "\n\n")
    .replace(/<[^>]*>/g, "");
  const decoded = decodeEntities(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return decoded.length > MAX_REMOTE_TEXT ? `${decoded.slice(0, MAX_REMOTE_TEXT - 1)}…` : decoded;
}
