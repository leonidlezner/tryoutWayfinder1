import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { createApp } from "./app.js";
import { loadConfig, type Config } from "./config.js";
import { openDatabase } from "./db.js";
import { SerialQueue } from "./jobs.js";
import { createSiteFederation } from "./federation.js";
import { createMailer } from "./mailer.js";
import { createNotifier } from "./notifier.js";
import { createPhotoService } from "./photos.js";
import { createPublisher } from "./publisher.js";
import { LocalMediaStore } from "./storage.js";

export interface RunningApp {
  port: number;
  stop(): Promise<void>;
}

export async function startApp(
  config: Config,
  deps: {
    now?: () => number;
    pageSize?: number;
    maxRequestBytes?: number;
    allowPrivateNetworks?: boolean;
    queuePollMs?: number;
    /** How often to check whether an email is due, in milliseconds. */
    notifierPollMs?: number;
  } = {},
): Promise<RunningApp> {
  const db = openDatabase(config.dataDir);
  const now = deps.now ?? Date.now;
  const store = new LocalMediaStore(config.dataDir);
  const queue = new SerialQueue();
  const allowPrivate = deps.allowPrivateNetworks ?? false;
  const site = createSiteFederation({
    db,
    origin: config.publicOrigin,
    now,
    allowPrivateAddress: allowPrivate,
    queuePollMs: deps.queuePollMs,
  });
  const federation = site.federation;
  const publisher = createPublisher({ db, site, origin: config.publicOrigin });
  const mailer = createMailer(config.smtp);
  if (!mailer) {
    console.warn(
      "SMTP is not configured (set SMTP_HOST, SMTP_FROM and friends): password reset by email is unavailable. " +
        "If you lose your password, run the `changepassword` command on the server.",
    );
  }
  const photos = createPhotoService({ db, store, queue, now, publisher });
  await photos.recover();
  const deliveryAbort = new AbortController();
  const delivery = federation.startQueue(undefined, { signal: deliveryAbort.signal }).catch(() => undefined);
  const notifier = mailer
    ? createNotifier({ db, mailer, hostname: config.hostname, origin: config.publicOrigin, now })
    : null;
  notifier?.start(deps.notifierPollMs ?? 30_000);
  const app = createApp({
    hostname: config.hostname,
    origin: config.publicOrigin,
    queue,
    allowPrivateNetworks: allowPrivate,
    federation,
    publisher,
    mailer,
    db,
    now,
    cookieSecure: config.cookieSecure,
    trustProxy: config.trustProxy,
    store,
    photos,
    pageSize: deps.pageSize ?? 48,
    maxRequestBytes: deps.maxRequestBytes ?? 512 * 1024 * 1024,
  });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }) as Server;
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    stop: async () => {
      await notifier?.stop();
      await queue.idle();
      deliveryAbort.abort();
      await delivery;
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          db.close();
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections();
      });
    },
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
