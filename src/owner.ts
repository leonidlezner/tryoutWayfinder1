import type { DatabaseSync } from "node:sqlite";
import { hashPassword, passwordProblem } from "./password.js";
import { invalidateResets } from "./resets.js";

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

export const validateUsername = (v: string): string | null =>
  /^[A-Za-z0-9._-]{1,64}$/.test(v)
    ? null
    : "Username must be 1-64 characters: letters, digits, dot, dash or underscore.";

export const validateFediverseName = (v: string): string | null =>
  /^[a-z0-9_]{1,30}$/.test(v)
    ? null
    : "Fediverse name must be 1-30 characters: lowercase letters, digits or underscore.";

export const validateEmail = (v: string): string | null =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : "Email address looks invalid.";

export const validateOwnerPassword = (
  password: string,
  input: Pick<NewOwner, "username" | "fediverseName" | "email">,
): string | null =>
  passwordProblem(password, [input.username, input.fediverseName, input.email.split("@")[0] ?? ""]);

export function validateNewOwner(input: NewOwner): string | null {
  return (
    validateUsername(input.username) ??
    validateFediverseName(input.fediverseName) ??
    validateEmail(input.email) ??
    validateOwnerPassword(input.password, input)
  );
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

/** Sets a new password. Any reset link already sent stops working and a login lock-out is lifted. */
export async function changeOwnerPassword(db: DatabaseSync, password: string, now: number): Promise<void> {
  const owner = getOwner(db);
  if (!owner) throw new OwnerError("There is no owner yet.");
  const hash = await hashPassword(password);
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE owner SET password_hash = ? WHERE id = 1").run(hash);
    invalidateResets(db, now);
    db.prepare("DELETE FROM login_failures WHERE key IN (?, 'reauth:owner')").run(`user:${owner.username.toLowerCase()}`);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function changeOwnerEmail(db: DatabaseSync, email: string, now: number): void {
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE owner SET email = ? WHERE id = 1").run(email.toLowerCase());
    invalidateResets(db, now); // links already sent went to the old address
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
