import { exportJwk, generateCryptoKeyPair, importJwk } from "@fedify/fedify";
import type { DatabaseSync } from "node:sqlite";

type Algorithm = "rsa" | "ed25519";
const ALGORITHMS: { name: Algorithm; fedify: "RSASSA-PKCS1-v1_5" | "Ed25519" }[] = [
  { name: "rsa", fedify: "RSASSA-PKCS1-v1_5" }, // HTTP Signatures; listed first so it becomes the actor's publicKey
  { name: "ed25519", fedify: "Ed25519" }, // Object Integrity Proofs
];

interface Row {
  algorithm: Algorithm;
  private_jwk: string;
  public_jwk: string;
}

async function load(db: DatabaseSync): Promise<Map<Algorithm, CryptoKeyPair>> {
  const rows = db.prepare("SELECT algorithm, private_jwk, public_jwk FROM actor_keys").all() as unknown as Row[];
  const pairs = new Map<Algorithm, CryptoKeyPair>();
  for (const r of rows) {
    pairs.set(r.algorithm, {
      privateKey: await importJwk(JSON.parse(r.private_jwk) as JsonWebKey, "private"),
      publicKey: await importJwk(JSON.parse(r.public_jwk) as JsonWebKey, "public"),
    });
  }
  return pairs;
}

/**
 * The actor's signing key pairs, created on first use and kept forever (there is no rotation in v1).
 * Losing them means losing the identity, so they are part of every backup.
 */
export async function ensureActorKeyPairs(db: DatabaseSync, now: () => number): Promise<CryptoKeyPair[]> {
  let pairs = await load(db);
  if (pairs.size < ALGORITHMS.length) {
    for (const algo of ALGORITHMS) {
      if (pairs.has(algo.name)) continue;
      const pair = await generateCryptoKeyPair(algo.fedify);
      // INSERT OR IGNORE: if a concurrent request created the key first, theirs wins and is re-read below.
      db.prepare(
        "INSERT OR IGNORE INTO actor_keys (algorithm, private_jwk, public_jwk, created_at) VALUES (?, ?, ?, ?)",
      ).run(
        algo.name,
        JSON.stringify(await exportJwk(pair.privateKey)),
        JSON.stringify(await exportJwk(pair.publicKey)),
        now(),
      );
    }
    pairs = await load(db);
  }
  return ALGORITHMS.map((a) => pairs.get(a.name)!);
}
