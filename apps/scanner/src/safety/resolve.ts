import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicAddress } from "./ip-policy.js";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type LookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

/**
 * The rules a destination must satisfy. Production uses PRODUCTION_POLICY.
 * Tests pass their own policy through the scanner factory. There is no env switch.
 */
export interface AddressPolicy {
  isPublicAddress: (ip: string) => boolean;
  lookup?: LookupFn;
  /** Ports the egress guard will connect to. Defaults to 80 and 443. */
  allowedPorts?: readonly number[];
}

export const systemLookup: LookupFn = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export const PRODUCTION_POLICY: AddressPolicy = {
  isPublicAddress,
  lookup: systemLookup,
};

export type ResolveResult =
  | { ok: true; addresses: ResolvedAddress[] }
  | { ok: false; reason: "unresolvable" | "blocked_address" };

const DEFAULT_RESOLVE_TIMEOUT_MS = 5000;

/**
 * Resolve a hostname (or accept an IP literal) and return its addresses only if EVERY address
 * is public. One private address in the answer rejects the whole name.
 * The caller must connect to one of the returned IPs, never to the name again.
 */
export async function resolvePublic(
  hostname: string,
  policy: AddressPolicy,
  timeoutMs: number = DEFAULT_RESOLVE_TIMEOUT_MS,
): Promise<ResolveResult> {
  const bare =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;

  let addresses: ResolvedAddress[];
  const literal = isIP(bare);
  if (literal !== 0) {
    addresses = [{ address: bare, family: literal === 6 ? 6 : 4 }];
  } else {
    const lookup = policy.lookup ?? systemLookup;
    let timer: NodeJS.Timeout | undefined;
    try {
      addresses = await Promise.race([
        lookup(bare),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("dns timeout")), timeoutMs);
        }),
      ]);
    } catch {
      return { ok: false, reason: "unresolvable" };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (addresses.length === 0) return { ok: false, reason: "unresolvable" };
  for (const entry of addresses) {
    if (isIP(entry.address) === 0 || !policy.isPublicAddress(entry.address)) {
      return { ok: false, reason: "blocked_address" };
    }
  }
  return { ok: true, addresses };
}
