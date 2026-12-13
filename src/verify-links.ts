import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { guardedLookup, isBlockedAddress } from "./net-guard.js";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8000;

function normalise(url: string, base?: string): string | null {
  try {
    const u = new URL(url, base);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    return u.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Every `<a>` or `<link>` that carries rel="me", as absolute normalised URLs. */
export function relMeTargets(html: string, baseUrl: string): string[] {
  const targets: string[] = [];
  for (const tag of html.matchAll(/<(?:a|link)\b([^>]*)>/gi)) {
    const attrs = tag[1]!;
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!rel || !href) continue;
    const relValue = rel[1] ?? rel[2] ?? rel[3] ?? "";
    if (!relValue.toLowerCase().split(/\s+/).includes("me")) continue;
    const target = normalise(href[1] ?? href[2] ?? href[3] ?? "", baseUrl);
    if (target) targets.push(target);
  }
  return targets;
}

async function readLimited(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Fetches the linked page and reports whether it links back to our profile with rel="me",
 * the same check Mastodon does. Never contacts private addresses unless explicitly allowed (tests).
 */
export async function verifyRelMe(
  linkUrl: string,
  profileUrl: string,
  options: { allowPrivate: boolean },
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(linkUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !options.allowPrivate && isBlockedAddress(host)) return false;

  const agent = new Agent({ connect: { lookup: guardedLookup(options.allowPrivate) } });
  try {
    const res = await undiciFetch(parsed, {
      dispatcher: agent,
      redirect: "follow",
      headers: { accept: "text/html,application/xhtml+xml", "user-agent": "photo-site-link-verifier" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return false;
    const type = res.headers.get("content-type") ?? "";
    if (!/html|xml/i.test(type)) return false;
    const html = await readLimited(res.body as ReadableStream<Uint8Array> | null);
    const wanted = normalise(profileUrl);
    return wanted !== null && relMeTargets(html, res.url || linkUrl).includes(wanted);
  } catch {
    return false;
  } finally {
    await agent.close().catch(() => undefined);
  }
}
