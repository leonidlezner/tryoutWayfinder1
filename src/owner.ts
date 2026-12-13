import type { DatabaseSync } from "node:sqlite";
import { hashPassword, passwordProblem } from "./password.js";

export interface Owner {
  username: string;
  fediverseName: string;
  email: string;
  passwordHash: string;
}

export interface NewOwner {
  username: string;
  fediverseName: string;
  email: string;
  password: string;
}

export class OwnerError extends Error {}

export function getOwner(db: DatabaseSync): Owner | null {
  const row = db
    .prepare("SELECT username, fediverse_name, email, password_hash FROM owner WHERE id = 1")
    .get() as
    | { username: string; fediverse_name: string; email: string; password_hash: string }
    | undefined;
  return row
    ? {
        username: row.username,
        fediverseName: row.fediverse_name,
        email: row.email,
        passwordHash: row.password_hash,
      }
    : null;
}

export function validateNewOwner(input: NewOwner): string | null {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.username)) {
    return "Username must be 1-64 characters: letters, digits, dot, dash or underscore.";
  }
  if (!/^[a-z0-9_]{1,30}$/.test(input.fediverseName)) {
    return "Fediverse name must be 1-30 characters: lowercase letters, digits or underscore.";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return "Email address looks invalid.";
  return passwordProblem(input.password, [
    input.username,
    input.fediverseName,
    input.email.split("@")[0] ?? "",
  ]);
}

export async function createOwner(db: DatabaseSync, input: NewOwner, now: number): Promise<void> {
  if (getOwner(db)) throw new OwnerError("An owner already exists; refusing to create another.");
  const problem = validateNewOwner(input);
  if (problem) throw new OwnerError(problem);
  const passwordHash = await hashPassword(input.password);
  db.prepare(
    "INSERT INTO owner (id, username, fediverse_name, email, password_hash, created_at) VALUES (1, ?, ?, ?, ?, ?)",
  ).run(input.username, input.fediverseName, input.email.toLowerCase(), passwordHash, now);
}
