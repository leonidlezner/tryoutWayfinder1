import type { DatabaseSync } from "node:sqlite";
import type { Follower } from "./followers.js";

export const MAX_ALIASES = 5;

export interface IdentityState {
  /** Other accounts the owner says are also them: what a move *into* this account needs. */
  alsoKnownAs: string[];
  /** The account this one has moved to, if it has. */
  movedTo: string | null;
  retired: boolean;
}

function read(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}
function write(db: DatabaseSync, key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function getIdentity(db: DatabaseSync): IdentityState {
  const aliases = read(db, "identity_aliases");
  return {
    alsoKnownAs: aliases ? (JSON.parse(aliases) as string[]) : [],
    movedTo: read(db, "identity_moved_to") || null,
    retired: read(db, "identity_retired") === "1",
  };
}

/** One https address per line. Returns the cleaned list, or what is wrong with the input. */
export function parseAliases(raw: string): { aliases: string[] } | { error: string } {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const aliases: string[] = [];
  for (const line of lines) {
    let url: URL;
    try {
      url = new URL(line);
    } catch {
      return { error: `“${line}” is not an address. Use the full https address of the account, one per line.` };
    }
    if (url.protocol !== "https:") return { error: `“${line}” must be an https address.` };
    if (!aliases.includes(url.href)) aliases.push(url.href);
  }
  if (aliases.length > MAX_ALIASES) return { error: `At most ${MAX_ALIASES} accounts can be listed.` };
  return { aliases };
}

export const saveAliases = (db: DatabaseSync, aliases: string[]): void => write(db, "identity_aliases", JSON.stringify(aliases));
export const recordMove = (db: DatabaseSync, target: string): void => write(db, "identity_moved_to", target);
export const recordRetired = (db: DatabaseSync): void => write(db, "identity_retired", "1");

/** The Mastodon "following list" layout, which its importer reads. Handles are written without the leading @. */
export function followersCsv(followers: Follower[]): string {
  const rows = followers.map((f) => {
    const address = f.handle.replace(/^@/, "");
    // A cell that starts with one of these would be run as a formula by a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(address) ? `'${address}` : address;
    return `${/[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe},true,false,`;
  });
  return ["Account address,Show boosts,Notify on new posts,Languages", ...rows].join("\r\n") + "\r\n";
}
