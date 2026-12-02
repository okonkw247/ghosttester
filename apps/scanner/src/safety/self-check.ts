import { isPublicAddress } from "./ip-policy.js";

/**
 * Startup self-check for the address rule. Call it before the server starts listening
 * (wired into main.ts in task 3). If a dependency changes behaviour, or the wrong copy of ipaddr.js
 * is loaded, the process refuses to start instead of running with a weaker guard.
 */

const MUST_BLOCK = [
  "127.0.0.1",
  "10.0.0.1",
  "172.16.0.1",
  "192.168.1.1",
  "169.254.169.254",
  "100.64.0.1",
  "0.0.0.0",
  "224.0.0.1",
  "255.255.255.255",
  "198.18.0.1",
  "192.0.0.1",
  "::1",
  "::",
  "fe80::1",
  "fc00::1",
  "fec0::1",
  "ff02::1",
  "2001:db8::1",
  "100::1",
  "::ffff:127.0.0.1",
  "::ffff:169.254.169.254",
  "::7f00:1",
  "64:ff9b::7f00:1",
  "2002:7f00:1::",
] as const;

const MUST_ALLOW = [
  "8.8.8.8",
  "1.1.1.1",
  "93.184.216.34",
  "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
] as const;

export function runSafetySelfCheck(rule: (ip: string) => boolean = isPublicAddress): void {
  const wronglyAllowed = MUST_BLOCK.filter((ip) => rule(ip));
  const wronglyBlocked = MUST_ALLOW.filter((ip) => !rule(ip));
  if (wronglyAllowed.length > 0 || wronglyBlocked.length > 0) {
    throw new Error(
      `Safety self-check failed. Allowed but must block: [${wronglyAllowed.join(", ")}]. ` +
        `Blocked but must allow: [${wronglyBlocked.join(", ")}].`,
    );
  }
}
