export interface Config {
  hostname: string;
  dataDir: string;
  port: number;
  host: string;
  /** Mark the session cookie Secure (default). Set COOKIE_SECURE=false only for plain-HTTP local use. */
  cookieSecure: boolean;
  /** Trust X-Forwarded-For from the reverse proxy when identifying clients. */
  trustProxy: boolean;
  /** The public https origin the site is reached at; ActivityPub URLs are built from it. */
  publicOrigin: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const hostname = env.SITE_HOSTNAME;
  if (!hostname) {
    throw new Error("SITE_HOSTNAME is required (for example photos.example)");
  }
  return {
    hostname,
    dataDir: env.DATA_DIR ?? "./data",
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "0.0.0.0",
    cookieSecure: env.COOKIE_SECURE !== "false",
    trustProxy: env.TRUST_PROXY === "true",
    publicOrigin: (env.PUBLIC_ORIGIN ?? `https://${hostname}`).replace(/\/+$/, ""),
  };
}
