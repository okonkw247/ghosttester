/**
 * Browser-side request policy. Pure, so it can be tested without a browser.
 *
 * The egress guard decides WHERE a connection may go. This decides WHAT the browser may ask for:
 *   - only http(s) leaves the machine (plus data:, blob: and about: which never touch the network),
 *   - the top-level page may only navigate within the site being scanned.
 */

/** Lower-case host, no trailing dot, "www." folded away. "www.example.com" and "example.com" match. */
export function siteKey(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

export function isSameSite(a: string, b: string): boolean {
  return siteKey(a) === siteKey(b);
}

export type RequestDecision =
  { action: "allow" } | { action: "block"; reason: "scheme" | "offsite_navigation"; host: string };

export interface RequestInfo {
  url: string;
  /** True when this request navigates the top-level frame (not an iframe). */
  isMainFrameNavigation: boolean;
  /** Host of the URL being scanned. */
  startHost: string;
}

const NETWORK_SCHEMES = new Set(["http:", "https:"]);
const LOCAL_ONLY_SCHEMES = new Set(["data:", "blob:", "about:"]);

export function decideRequest(info: RequestInfo): RequestDecision {
  let url: URL;
  try {
    url = new URL(info.url);
  } catch {
    return { action: "block", reason: "scheme", host: "(unparseable)" };
  }

  if (NETWORK_SCHEMES.has(url.protocol)) {
    if (info.isMainFrameNavigation && !isSameSite(url.hostname, info.startHost)) {
      return { action: "block", reason: "offsite_navigation", host: url.host };
    }
    return { action: "allow" };
  }

  if (LOCAL_ONLY_SCHEMES.has(url.protocol) && !info.isMainFrameNavigation) {
    return { action: "allow" };
  }

  // file:, ftp:, chrome:, view-source:, javascript: and the rest never leave the browser sandbox here.
  return { action: "block", reason: "scheme", host: url.protocol };
}
