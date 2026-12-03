import { ProxyAgent, request } from "undici";
import { USER_AGENT } from "../constants.js";
import { GUARD_HEADER } from "../safety/egress-proxy.js";
import { isSameSite } from "../safety/request-policy.js";

/**
 * Follow a URL's redirects one hop at a time, through the egress guard, BEFORE the browser opens it.
 *
 * Why: Playwright's request routing does not see server-side redirect hops, so Chromium follows
 * a 302 to another site on its own. Checking each hop here means an off-site hop is rejected
 * without ever contacting the other site. The guard still validates every connection at connect time.
 */

export type ChainFailure =
  | { ok: false; code: "redirected_off_site"; message: string; host: string }
  | { ok: false; code: "blocked_target"; message: string }
  | { ok: false; code: "load_failed"; message: string };

export type ChainResult = { ok: true; finalUrl: URL; status: number; hops: number } | ChainFailure;

export interface RedirectChainOptions {
  /** URL of the egress guard. */
  proxyUrl: string;
  /** True when the guard refused a connection to this host (address or port rule). */
  isGuardBlocked: (host: string) => boolean;
  maxHops?: number;
  /** Per-request time limit. Default 8 s. */
  hopTimeoutMs?: number;
  /** Abort the whole chain, for example when the scan deadline passes. */
  signal?: AbortSignal;
  /**
   * Host of the site being scanned. A redirect that leaves this site is refused. Defaults to the host of the URL
   * the chain starts from, which is right for the start page. Later pages pass the start page's host.
   */
  siteHost?: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function followRedirects(
  start: URL,
  options: RedirectChainOptions,
): Promise<ChainResult> {
  const maxHops = options.maxHops ?? 5;
  const timeout = options.hopTimeoutMs ?? 8000;
  const dispatcher = new ProxyAgent({ uri: options.proxyUrl });
  let current = new URL(start.href);

  try {
    for (let hop = 0; hop <= maxHops; hop++) {
      let status: number;
      let location: string | undefined;
      try {
        const response = await request(current, {
          method: "GET",
          dispatcher,
          headersTimeout: timeout,
          bodyTimeout: timeout,
          signal: options.signal
            ? AbortSignal.any([AbortSignal.timeout(timeout * 2), options.signal])
            : AbortSignal.timeout(timeout * 2),
          headers: { "user-agent": USER_AGENT, accept: "text/html,*/*;q=0.8" },
        });
        status = response.statusCode;
        const header = response.headers["location"];
        location = Array.isArray(header) ? header[0] : header;
        const refused = response.headers[GUARD_HEADER] !== undefined;
        // Only the status line and headers matter. Do not download the body.
        // The error listener is needed: destroying a body emits an AbortError that would otherwise crash the process.
        response.body.on("error", () => undefined);
        response.body.destroy();
        if (refused) return blockedOrFailed(current, options);
      } catch {
        return blockedOrFailed(current, options);
      }

      if (!REDIRECT_STATUSES.has(status) || !location) {
        return { ok: true, finalUrl: current, status, hops: hop };
      }

      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, code: "load_failed", message: "The site sent an invalid redirect." };
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        return {
          ok: false,
          code: "load_failed",
          message: "The site redirected to an address that is not http or https.",
        };
      }
      if (!isSameSite(next.hostname, options.siteHost ?? start.hostname)) {
        return {
          ok: false,
          code: "redirected_off_site",
          host: next.host,
          message: `The site redirected to a different site (${next.host}). GhostTester only scans one site at a time.`,
        };
      }
      next.hash = "";
      current = next;
    }
    return {
      ok: false,
      code: "load_failed",
      message: `The site redirected more than ${maxHops} times.`,
    };
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
}

function blockedOrFailed(url: URL, options: RedirectChainOptions): ChainFailure {
  if (options.isGuardBlocked(url.hostname)) {
    return {
      ok: false,
      code: "blocked_target",
      message: "That address points to a private or internal network.",
    };
  }
  return {
    ok: false,
    code: "load_failed",
    message: `Could not reach ${url.host}.`,
  };
}
