import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { createApp } from "./app.js";
import { loadConfig, type Config } from "./config.js";
import { openDatabase } from "./db.js";

export interface RunningApp {
  port: number;
  stop(): Promise<void>;
}

export async function startApp(
  config: Config,
  deps: { now?: () => number } = {},
): Promise<RunningApp> {
  const db = openDatabase(config.dataDir);
  const app = createApp({
    hostname: config.hostname,
    db,
    now: deps.now ?? Date.now,
    cookieSecure: config.cookieSecure,
    trustProxy: config.trustProxy,
  });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }) as Server;
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          db.close();
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = loadConfig();
  const running = await startApp(config);
  console.log(`Listening on ${config.host}:${running.port} for ${config.hostname}`);
  const shutdown = () => {
    void running.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
