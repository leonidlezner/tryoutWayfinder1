import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface ReceivedRequest {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface FakeRemote {
  origin: string;
  received: ReceivedRequest[];
  respondWith(path: string, status: number, body: unknown, contentType?: string): void;
  close(): Promise<void>;
}

export async function startFakeRemote(): Promise<FakeRemote> {
  const received: ReceivedRequest[] = [];
  const responses = new Map<string, { status: number; body: string; contentType: string }>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = req.url ?? "/";
      received.push({
        method: req.method ?? "GET",
        path,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const canned = responses.get(path);
      if (canned) {
        res.writeHead(canned.status, { "content-type": canned.contentType });
        res.end(canned.body);
      } else {
        res.writeHead(202).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    received,
    respondWith(path, status, body, contentType = "application/activity+json") {
      responses.set(path, {
        status,
        body: typeof body === "string" ? body : JSON.stringify(body),
        contentType,
      });
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
