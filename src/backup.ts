import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { schemaVersion } from "./db.js";

export class BackupError extends Error {}

const MEDIA = ["originals", "derivatives"] as const;
export const OVERDUE_AFTER_MS = 36 * 60 * 60 * 1000;

const inside = (parent: string, child: string) => {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Makes the folder `to` an up-to-date copy of the data directory: database, originals, derivatives. */
export function takeSnapshot(dataDir: string, to: string, now: number): { files: number } {
  if (inside(dataDir, to) || inside(to, dataDir)) {
    throw new BackupError("The backup folder must be outside the data directory (and must not contain it).");
  }
  if (!existsSync(join(dataDir, "app.sqlite"))) throw new BackupError(`There is no database in ${dataDir}.`);
  mkdirSync(to, { recursive: true });

  // The database first, then the pictures: a photo uploaded in between is in the copy of the files but not the
  // database, which is harmless, whereas the other way round would leave a Post without its picture.
  const live = new DatabaseSync(join(dataDir, "app.sqlite"));
  let version = 0;
  try {
    const tmp = join(to, ".app.sqlite.tmp");
    rmSync(tmp, { force: true });
    live.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    renameSync(tmp, join(to, "app.sqlite"));
    version = schemaVersion(live);

    let files = 0;
    for (const dir of MEDIA) files += mirror(join(dataDir, dir), join(to, dir));
    writeFileSync(join(to, "BACKUP.json"), JSON.stringify({ createdAt: new Date(now).toISOString(), schemaVersion: version }, null, 2) + "\n");

    live.prepare("INSERT INTO settings (key, value) VALUES ('last_backup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(now));
    return { files };
  } finally {
    live.close();
  }
}

/** Copies what is new, removes what is gone, so the copy never keeps a deleted photo. Returns the file count. */
function mirror(from: string, to: string): number {
  mkdirSync(to, { recursive: true });
  const wanted = existsSync(from) ? readdirSync(from).filter((n) => !n.startsWith(".")) : [];
  for (const name of wanted) {
    const source = join(from, name);
    const target = join(to, name);
    if (!existsSync(target) || statSync(target).size !== statSync(source).size) cpSync(source, target);
  }
  for (const name of readdirSync(to)) if (!wanted.includes(name)) rmSync(join(to, name), { recursive: true, force: true });
  return wanted.length;
}

/** Puts a snapshot into an empty data directory. Nothing is written unless the snapshot checks out. */
export function restoreSnapshot(from: string, dataDir: string): void {
  const dbFile = join(from, "app.sqlite");
  if (!existsSync(dbFile)) throw new BackupError(`${from} does not look like a backup: there is no app.sqlite in it.`);
  try {
    const copy = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const check = copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      if (check.integrity_check !== "ok") throw new Error(check.integrity_check);
      copy.prepare("SELECT 1 FROM schema_migrations LIMIT 1").get();
    } finally {
      copy.close();
    }
  } catch (err) {
    throw new BackupError(`The database in this backup is damaged or is not one of ours (${(err as Error).message}).`);
  }
  if (existsSync(dataDir) && readdirSync(dataDir).length > 0) {
    throw new BackupError(`${dataDir} is not empty. Restore onto a clean directory so nothing is overwritten.`);
  }
  mkdirSync(dataDir, { recursive: true });
  try {
    cpSync(dbFile, join(dataDir, "app.sqlite"));
    for (const dir of MEDIA) if (existsSync(join(from, dir))) cpSync(join(from, dir), join(dataDir, dir), { recursive: true });
  } catch (err) {
    for (const name of readdirSync(dataDir)) rmSync(join(dataDir, name), { recursive: true, force: true });
    throw err;
  }
}

export function backupStatus(lastAt: number | null, now: number): { lastAt: string | null; overdue: boolean } {
  return { lastAt: lastAt === null ? null : new Date(lastAt).toISOString(), overdue: lastAt !== null && now - lastAt > OVERDUE_AFTER_MS };
}

