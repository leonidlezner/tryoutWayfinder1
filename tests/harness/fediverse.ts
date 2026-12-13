import { createHash, createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestSite } from "./app.js";

type Json = Record<string, any>;

export interface Delivery {
  path: string;
  activity: Json;
  /** The HTTP signature verified against the public key our actor publishes. */
  signatureValid: boolean;
  digestValid: boolean;
  keyId: string | null;
}

export interface FediverseServer {
  origin: string;
  actorId: string;
  inboxUrl: string;
  /** Everything this server's inboxes received, in order. */
  received: Delivery[];
  /** Signs and POSTs any activity to the site's inbox, as this server's actor. */
  deliver(site: TestSite, activity: Json): Promise<Response>;
  /** Paths of every GET this server received other than for its own actor (e.g. someone fetching its images). */
  strayGets: string[];
  follow(site: TestSite, opts?: { id?: string; object?: string }): Promise<Response>;
  unfollow(site: TestSite, followId?: string): Promise<Response>;
  waitFor(predicate: (d: Delivery) => boolean, timeoutMs?: number): Promise<Delivery>;
  /** Waits briefly and asserts nothing matching arrived. */
  quietFor(predicate: (d: Delivery) => boolean, ms?: number): Promise<boolean>;
  ofType(type: string): Delivery[];
  close(): Promise<void>;
}

/** A tiny fediverse server ("bob") that can follow us, and checks the signature on everything we send it. */
export async function startFediverseServer(
  name: string,
  ourActorKeyPem: () => Promise<string>,
  options: {
    /** When the account was created, as an ISO date, or null if the server does not say. Default: long ago. */
    published?: string | null;
    /** Accounts this one claims to also be, as a mover's new account must (the old actor's id). */
    alsoKnownAs?: string[];
  } = {},
): Promise<FediverseServer> {
  const published = options.published === undefined ? "2020-01-01T00:00:00Z" : options.published;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const received: Delivery[] = [];
  const strayGets: string[] = [];
  let origin = "";

  const actorJson = () => ({
    "@context": ["https://www.w3.org/ns/activitystreams", "https://w3id.org/security/v1"],
    id: `${origin}/users/${name}`,
    type: "Person",
    preferredUsername: name,
    name: name[0]!.toUpperCase() + name.slice(1),
    ...(published ? { published } : {}),
    ...(options.alsoKnownAs ? { alsoKnownAs: options.alsoKnownAs } : {}),
    inbox: `${origin}/users/${name}/inbox`,
    endpoints: { sharedInbox: `${origin}/inbox` },
    publicKey: { id: `${origin}/users/${name}#main-key`, owner: `${origin}/users/${name}`, publicKeyPem: publicPem },
  });

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      const path = req.url ?? "/";
      if (req.method === "GET" && path === `/users/${name}`) {
        res.writeHead(200, { "content-type": "application/activity+json" });
        return void res.end(JSON.stringify(actorJson()));
      }
      if (req.method === "GET") strayGets.push(path);
      if (req.method === "POST" && (path === `/users/${name}/inbox` || path === "/inbox")) {
        let activity: Json = {};
        try {
          activity = JSON.parse(body.toString("utf8"));
        } catch {
          /* leave empty */
        }
        const sig = String(req.headers.signature ?? "");
        const params = Object.fromEntries([...sig.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
        const headerNames = String(params.headers ?? "").split(" ").filter(Boolean);
        const signingString = headerNames
          .map((h) =>
            h === "(request-target)" ? `(request-target): ${req.method!.toLowerCase()} ${path}` : `${h}: ${req.headers[h] ?? ""}`,
          )
          .join("\n");
        let signatureValid = false;
        try {
          const verifier = createVerify("sha256").update(signingString);
          signatureValid =
            headerNames.includes("digest") &&
            headerNames.includes("(request-target)") &&
            verifier.verify(await ourActorKeyPem(), params.signature ?? "", "base64");
        } catch {
          signatureValid = false;
        }
        const expectedDigest = `SHA-256=${createHash("sha256").update(body).digest("base64")}`;
        received.push({
          path,
          activity,
          signatureValid,
          digestValid: req.headers.digest === expectedDigest,
          keyId: params.keyId ?? null,
        });
        res.writeHead(202).end();
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const actorId = `${origin}/users/${name}`;

  async function signedPost(site: TestSite, path: string, activity: Json): Promise<Response> {
    const body = Buffer.from(JSON.stringify(activity));
    const url = new URL(site.baseUrl + path);
    const date = new Date().toUTCString();
    const digest = `SHA-256=${createHash("sha256").update(body).digest("base64")}`;
    const signingString = [
      `(request-target): post ${url.pathname}`,
      `host: ${url.host}`,
      `date: ${date}`,
      `digest: ${digest}`,
    ].join("\n");
    const signature = createSign("sha256").update(signingString).sign(privateKey, "base64");
    return fetch(url, {
      method: "POST",
      headers: {
        host: url.host,
        date,
        digest,
        "content-type": "application/activity+json",
        signature: `keyId="${actorId}#main-key",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="${signature}"`,
      },
      body,
    });
  }

  let counter = 0;
  const followActivity = (site: TestSite, id?: string, object?: string): Json => ({
    "@context": "https://www.w3.org/ns/activitystreams",
    id: id ?? `${origin}/follows/${++counter}`,
    type: "Follow",
    actor: actorId,
    object: object ?? `https://${site.hostname}/users/ansel`,
  });

  const matches = (d: Delivery, predicate: (d: Delivery) => boolean) => {
    try {
      return predicate(d);
    } catch {
      return false;
    }
  };

  return {
    origin,
    actorId,
    inboxUrl: `${origin}/users/${name}/inbox`,
    received,
    strayGets,
    deliver: (site, activity) => signedPost(site, "/users/ansel/inbox", activity),
    follow: (site, opts = {}) => signedPost(site, "/users/ansel/inbox", followActivity(site, opts.id, opts.object)),
    unfollow: (site, followId) =>
      signedPost(site, "/users/ansel/inbox", {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: `${origin}/undo/${++counter}`,
        type: "Undo",
        actor: actorId,
        object: followActivity(site, followId),
      }),
    async waitFor(predicate, timeoutMs = 8000) {
      const start = Date.now();
      for (;;) {
        const found = received.find((d) => matches(d, predicate));
        if (found) return found;
        if (Date.now() - start > timeoutMs) {
          throw new Error(`no matching delivery arrived; received: ${JSON.stringify(received.map((d) => d.activity.type))}`);
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    },
    async quietFor(predicate, ms = 600) {
      await new Promise((r) => setTimeout(r, ms));
      return !received.some((d) => matches(d, predicate));
    },
    ofType: (type) => received.filter((d) => d.activity.type === type),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
