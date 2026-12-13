import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const argon2Async = promisify(argon2);

const MEMORY_KIB = 19456;
const PASSES = 2;
const PARALLELISM = 1;
const TAG_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 12;

async function derive(password: string, salt: Buffer, m: number, t: number, p: number, len: number) {
  return argon2Async("argon2id", {
    message: password,
    nonce: salt,
    parallelism: p,
    tagLength: len,
    memory: m,
    passes: t,
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, MEMORY_KIB, PASSES, PARALLELISM, TAG_LENGTH);
  return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(encoded);
  if (!m) return false;
  const salt = Buffer.from(m[4]!, "base64");
  const expected = Buffer.from(m[5]!, "base64");
  const actual = await derive(password, salt, Number(m[1]), Number(m[2]), Number(m[3]), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const COMMON = new Set(
  `password passw0rd password1 password12 password123 password1234 password12345 123456789012 1234567890123
   123456789abc qwertyuiop qwertyuiopas qwertyuiop123 qwerty123456 qwertyuiop12 1q2w3e4r5t6y 1qaz2wsx3edc
   abcdefghijkl abcd12345678 iloveyou1234 iloveyou12345 letmein12345 welcome12345 administrator admin1234567
   adminadmin12 changeme1234 changemenow1 monkey123456 dragon123456 football1234 baseball1234 master123456
   trustno1trustno1 sunshine1234 princess1234 whatever1234 starwars1234 000000000000 111111111111 aaaaaaaaaaaa
   passwordpassword passwordpass1 correcthorsebatterystaple`
    .split(/\s+/)
    .filter(Boolean),
);

export function passwordProblem(password: string, related: string[] = []): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  const lower = password.toLowerCase();
  const stripped = lower.replace(/[^a-z0-9]/g, "");
  if (COMMON.has(lower) || COMMON.has(stripped) || COMMON.has(stripped.replace(/\d+$/, ""))) {
    return "That password is too common. Choose something less guessable.";
  }
  if (/^(.)\1+$/.test(password)) return "That password is too common. Choose something less guessable.";
  for (const r of related) {
    const rl = r.toLowerCase();
    if (rl.length >= 4 && lower.includes(rl)) {
      return "Password must not contain your username, name or email.";
    }
  }
  return null;
}
