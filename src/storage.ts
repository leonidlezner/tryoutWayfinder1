import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Where media bytes live. Local disk today; an object-store adapter can implement the same interface. */
export interface MediaStore {
  putOriginal(photoId: string, data: Buffer): Promise<void>;
  readOriginal(photoId: string): Promise<Buffer>;
  putDerivative(name: string, data: Buffer): Promise<void>;
  readDerivative(name: string): Promise<Buffer | null>;
}

export class LocalMediaStore implements MediaStore {
  private originals: string;
  private derivatives: string;

  constructor(dataDir: string) {
    // Originals are outside anything the web server exposes; only derivatives are routed.
    this.originals = join(dataDir, "originals");
    this.derivatives = join(dataDir, "derivatives");
  }

  private async put(dir: string, name: string, data: Buffer): Promise<void> {
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `.${name}.tmp`);
    await writeFile(tmp, data);
    await rename(tmp, join(dir, name));
  }

  putOriginal(photoId: string, data: Buffer): Promise<void> {
    return this.put(this.originals, photoId, data);
  }

  readOriginal(photoId: string): Promise<Buffer> {
    return readFile(join(this.originals, photoId));
  }

  putDerivative(name: string, data: Buffer): Promise<void> {
    return this.put(this.derivatives, name, data);
  }

  async readDerivative(name: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.derivatives, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }
}
