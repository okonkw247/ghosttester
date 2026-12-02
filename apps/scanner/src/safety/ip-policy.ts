import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

/**
 * Extra ranges blocked on top of everything ipaddr.js does not call "unicast".
 * They cover IPv6 forms that embed or alias IPv4 space, plus documentation and
 * special-purpose ranges, so nothing but ordinary global unicast addresses passes.
 */
const EXTRA_BLOCKED_CIDRS = [
  // IPv4
  "192.0.0.0/24", // IETF protocol assignments
  "192.88.99.0/24", // deprecated 6to4 relay anycast
  "198.18.0.0/15", // benchmarking
  // IPv6
  "::/96", // deprecated IPv4-compatible addresses such as ::7f00:1
  "64:ff9b:1::/48", // local-use NAT64
  "100::/64", // discard-only
  "2001::/23", // IETF protocol assignments, includes Teredo and ORCHID
  "2001:db8::/32", // documentation
  "fec0::/10", // deprecated site-local
  "3fff::/20", // documentation
] as const;

const EXTRA_BLOCKED = EXTRA_BLOCKED_CIDRS.map((cidr) => ipaddr.parseCIDR(cidr));

function inExtraBlocked(addr: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  return EXTRA_BLOCKED.some(([range, bits]) => {
    if (addr.kind() !== range.kind()) return false;
    return (addr as ipaddr.IPv4).match(range as ipaddr.IPv4, bits);
  });
}

/**
 * True only for an ordinary, publicly routable unicast address.
 *
 * Blocks loopback, private, link-local (including 169.254.169.254), carrier-grade NAT,
 * unique-local, multicast, unspecified, broadcast, reserved and documentation ranges,
 * IPv4-mapped IPv6 forms of all of those, scoped addresses, and anything that is not
 * a strictly valid IP literal.
 */
export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== "string" || ip.includes("%")) return false;
  // Node's own parser is strict about canonical forms. ipaddr.js is more lenient.
  if (isIP(ip) === 0) return false;

  let addr: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(ip);
  if (addr.kind() === "ipv6" && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
    addr = (addr as ipaddr.IPv6).toIPv4Address();
  }
  if (addr.range() !== "unicast") return false;
  if (inExtraBlocked(addr)) return false;
  return true;
}
