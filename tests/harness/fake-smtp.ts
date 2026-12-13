import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

export interface CapturedMail {
  from: string;
  to: string[];
  data: string;
}

export interface FakeSmtp {
  host: string;
  port: number;
  messages: CapturedMail[];
  /** How many connections the site has opened: one per delivery attempt. */
  attempts: number;
  /** While true the server turns every connection away, like a mail server that is down. */
  failing: boolean;
  close(): Promise<void>;
}

export async function startFakeSmtp(): Promise<FakeSmtp> {
  const messages: CapturedMail[] = [];
  const sockets = new Set<Socket>();
  const state = { attempts: 0, failing: false };
  const server: Server = createServer((socket) => {
    state.attempts++;
    if (state.failing) {
      socket.write("421 service not available\r\n");
      socket.end();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    let inData = false;
    let current: CapturedMail = { from: "", to: [], data: "" };
    socket.write("220 fake-smtp ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          current.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push(current);
          current = { from: "", to: [], data: "" };
          socket.write("250 queued\r\n");
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) socket.write("250 fake-smtp\r\n");
        else if (upper.startsWith("MAIL FROM:")) {
          current.from = line.slice(10).replace(/[<>\s]/g, "");
          socket.write("250 ok\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          current.to.push(line.slice(8).replace(/[<>\s]/g, ""));
          socket.write("250 ok\r\n");
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    host: "127.0.0.1",
    port,
    messages,
    get attempts() {
      return state.attempts;
    },
    get failing() {
      return state.failing;
    },
    set failing(value: boolean) {
      state.failing = value;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
