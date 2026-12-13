import { lookup as dnsLookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

/** True for addresses a public website must never make the server connect to. */
export function isBlockedAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isBlockedAddress(mapped[1]!);
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number) as [number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (isIP(address) === 6) {
    const lower = address.toLowerCase();
    return (
      lower === "::" ||
      lower === "::1" ||
      /^f[cd]/.test(lower) || // unique local fc00::/7
      /^fe[89ab]/.test(lower) || // link local fe80::/10
      lower.startsWith("ff") // multicast
    );
  }
  return true;
}

/**
 * A DNS lookup for undici's `connect` option that refuses private addresses. It runs for every
 * connection (including redirects), so a hostname that resolves to a private address is blocked
 * at connect time and cannot be swapped in between a check and the request.
 */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const safe = allowPrivate ? addresses : addresses.filter((a) => !isBlockedAddress(a.address));
      if (safe.length === 0 || safe.length !== addresses.length) {
        const blocked = new Error(`Refusing to connect to a private address for ${hostname}`) as NodeJS.ErrnoException;
        blocked.code = "EBLOCKED";
        return callback(blocked, "", 4);
      }
      if (options.all) return callback(null, safe);
      callback(null, safe[0]!.address, safe[0]!.family);
    });
  };
}
