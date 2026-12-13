import type { Context, MiddlewareHandler } from "hono";

export const ADMIN_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

/** Headers that apply to every response. */
export const baseSecurityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  // A page may ask for something stricter (the password reset page sends none at all).
  if (!c.res.headers.has("Referrer-Policy")) c.header("Referrer-Policy", "strict-origin-when-cross-origin");
};

/** Headers for the admin surface: strict CSP, never cached, never indexed. */
export const adminHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header("Content-Security-Policy", ADMIN_CSP);
  c.header("X-Frame-Options", "DENY");
  // Pages are never cached; a route that sets its own policy (the versioned stylesheet) keeps it.
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
};

/** State-changing requests must come from this site's own origin. */
export function isSameOrigin(c: Context): boolean {
  const host = c.req.header("host");
  const source = c.req.header("origin") ?? c.req.header("referer");
  if (!host || !source) return false;
  try {
    return new URL(source).host === host;
  } catch {
    return false;
  }
}

export const PUBLIC_CSP = [
  "default-src 'none'",
  "img-src 'self'",
  "style-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Public pages need no scripts, inline styles or third parties. */
export const publicHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header("Content-Security-Policy", PUBLIC_CSP);
  c.header("X-Frame-Options", "DENY");
};
