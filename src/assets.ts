import { createHash } from "node:crypto";

export interface Asset {
  /** The address pages should link to: the path plus a hash of the content. */
  url: string;
  version: string;
  /** The Cache-Control for a request for this file, given the ?v= it came with. */
  cacheControl(requestedVersion: string | undefined): string;
}

/**
 * A static file addressed by its content. Whenever the content changes the address changes with it, so a
 * browser can keep any one version for a year and still never show a stale one.
 */
export function versionedAsset(path: string, content: string): Asset {
  const version = createHash("sha256").update(content).digest("hex").slice(0, 10);
  return {
    url: `${path}?v=${version}`,
    version,
    // Without the current version in the address (an old bookmark, a stale page) it is only kept briefly.
    cacheControl: (requested) => (requested === version ? "public, max-age=31536000, immutable" : "public, max-age=300"),
  };
}
