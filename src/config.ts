export interface SmtpConfig {
  host: string;
  port: number;
  /** "starttls" upgrades a plain connection, "tls" connects encrypted, "none" is for local test servers only. */
  secure: "starttls" | "tls" | "none";
  user?: string;
  password?: string;
  from: string;
}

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
  /** Outgoing email, used for password reset. Null when not configured. */
  smtp: SmtpConfig | null;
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
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: Number(env.SMTP_PORT ?? 587),
          secure: (["starttls", "tls", "none"].includes(env.SMTP_SECURE ?? "") ? env.SMTP_SECURE : "starttls") as
            | "starttls"
            | "tls"
            | "none",
          user: env.SMTP_USER,
          password: env.SMTP_PASSWORD,
          from: env.SMTP_FROM ?? `no-reply@${hostname}`,
        }
      : null,
  };
}
