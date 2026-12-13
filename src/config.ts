export interface Config {
  hostname: string;
  dataDir: string;
  port: number;
  host: string;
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
  };
}
