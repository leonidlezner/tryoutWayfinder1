import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

const modulePath = createRequire(import.meta.url).resolve("heic-convert");

// Decoding HEIC runs a WebAssembly HEVC decoder for seconds on large photos. It runs in its own
// thread so the site keeps answering requests meanwhile. The worker is plain CommonJS source so it
// works the same under tsx, vitest and the compiled build.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const convert = require(workerData.modulePath);
convert({ buffer: Buffer.from(workerData.data), format: "JPEG", quality: 0.95 }).then(
  (out) => parentPort.postMessage({ ok: true, data: Buffer.from(out) }),
  (err) => parentPort.postMessage({ ok: false, error: String((err && err.message) || err) }),
);
`;

/** Decodes a HEIC/HEIF (HEVC) image to an oriented JPEG. EXIF is not carried over. */
export function decodeHeic(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { modulePath, data } });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      fn();
    };
    worker.once("message", (msg: { ok: boolean; data?: Uint8Array; error?: string }) =>
      finish(() => (msg.ok ? resolve(Buffer.from(msg.data!)) : reject(new Error(`HEIC could not be decoded: ${msg.error}`)))),
    );
    worker.once("error", (err: Error) => finish(() => reject(new Error(`HEIC could not be decoded: ${err.message}`))));
    worker.once("exit", (code) =>
      finish(() => reject(new Error(`HEIC decoder stopped unexpectedly (exit code ${code}).`))),
    );
  });
}
