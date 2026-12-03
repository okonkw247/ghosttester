import { startEgressProxy, type EgressProxy, type GuardEvent } from "../safety/egress-proxy.js";
import type { AddressPolicy } from "../safety/resolve.js";
import { parseTarget } from "../safety/url-validate.js";
import { launchContained, type ContainedBrowser, type LogFn } from "./browser.js";
import { followRedirects, type ChainResult } from "./redirect-chain.js";

/**
 * One scan's shared resources: the egress guard, the single deadline, and the browser.
 *
 * - One deadline covers everything: redirect checks, browser launch, page loads and the link check.
 *   When it fires, the browser and the guard are closed together, so nothing keeps running.
 * - The browser is created on demand and can be closed early. The scan closes it before the link check, so
 *   Chromium's memory is freed while the (browser-free) link check runs.
 */

export type ScanFailureCode =
  "invalid_url" | "blocked_target" | "redirected_off_site" | "load_failed" | "timeout";

export interface Failure {
  ok: false;
  code: ScanFailureCode;
  message: string;
}

export const TIMEOUT_FAILURE: Failure = {
  ok: false,
  code: "timeout",
  message: "The site took too long to respond.",
};

export interface SessionDeps {
  /** Production passes PRODUCTION_POLICY. Tests pass their own. There is no env switch. */
  policy: AddressPolicy;
  log: LogFn;
  /** The whole scan's time limit. */
  timeoutMs: number;
  /** Most pages the browser may open. */
  maxPages: number;
}

export interface Session {
  readonly startUrl: URL;
  readonly log: LogFn;
  readonly maxPages: number;
  readonly proxy: EgressProxy;
  /** Aborts when the deadline passes. */
  readonly signal: AbortSignal;
  timedOut(): boolean;
  /** True when the guard refused a connection to this host (address or port rule). */
  wasGuardBlocked(host: string): boolean;
  /** True when the guard could not resolve this host name. */
  wasUnresolvable(host: string): boolean;
  /** Follow a URL's redirects through the guard before the browser opens it. */
  preflight(url: URL): Promise<ChainResult>;
  launchBrowser(): Promise<ContainedBrowser>;
  closeBrowser(): Promise<void>;
  /** Close the browser and the guard, and stop the deadline. Safe to call more than once. */
  close(): Promise<void>;
}

function describeBlock(reason: string): string {
  switch (reason) {
    case "address":
      return "private or internal address";
    case "port":
      return "port not allowed";
    case "scheme":
      return "scheme not allowed";
    case "busy":
      return "too many connections";
    default:
      return "malformed request";
  }
}

const normaliseHost = (host: string): string => host.replace(/^\[|\]$/g, "").toLowerCase();

export async function openSession(
  input: string,
  deps: SessionDeps,
): Promise<{ ok: true; session: Session } | Failure> {
  const parsed = parseTarget(input, {
    allowedPorts: deps.policy.allowedPorts,
    isPublicAddress: deps.policy.isPublicAddress,
  });
  if (!parsed.ok) return { ok: false, code: parsed.code, message: parsed.message };
  const startUrl = parsed.url;
  const { log } = deps;

  const blockedHosts = new Set<string>();
  const unresolvableHosts = new Set<string>();
  const onGuardEvent = (event: GuardEvent): void => {
    if (event.type === "blocked") {
      if (event.reason === "address" || event.reason === "port") {
        blockedHosts.add(normaliseHost(event.host));
      }
      log("block", `Refused connection to ${event.host} (${describeBlock(event.reason)})`);
    } else if (event.type === "unresolvable") {
      // A link is tried with HEAD and then GET, so the same host can be reported twice. Say it once.
      const host = normaliseHost(event.host);
      if (!unresolvableHosts.has(host)) log("warn", `Could not resolve ${event.host}`);
      unresolvableHosts.add(host);
    } else if (event.type === "byte_cap") {
      log("warn", `Stopped a transfer from ${event.host}: size limit reached`);
    } else if (event.type === "idle_timeout") {
      log("warn", `Closed an idle connection to ${event.host}`);
    }
  };

  const proxy = await startEgressProxy({ policy: deps.policy, onEvent: onGuardEvent });
  let browser: ContainedBrowser | undefined;
  let launching: Promise<ContainedBrowser> | undefined;
  let timedOut = false;
  let closed = false;
  const controller = new AbortController();

  // Every caller waits for the same shutdown. If the deadline starts closing the browser and the scan's own
  // cleanup calls this too, the second caller must not return until Chromium has actually gone, or the next
  // scan could start while the browser slot is still taken.
  let closingBrowser: Promise<void> | undefined;
  const closeBrowser = (): Promise<void> => {
    closingBrowser ??= (async () => {
      const existing = browser ?? (await launching?.catch(() => undefined));
      browser = undefined;
      launching = undefined;
      await existing?.close();
    })();
    return closingBrowser;
  };

  const deadline = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void closeBrowser();
    void proxy.close();
  }, deps.timeoutMs);

  const session: Session = {
    startUrl,
    log,
    maxPages: deps.maxPages,
    proxy,
    signal: controller.signal,
    timedOut: () => timedOut,
    wasGuardBlocked: (host) => blockedHosts.has(normaliseHost(host)),
    wasUnresolvable: (host) => unresolvableHosts.has(normaliseHost(host)),
    preflight: (url) =>
      followRedirects(url, {
        proxyUrl: proxy.url,
        isGuardBlocked: session.wasGuardBlocked,
        signal: controller.signal,
        // A same-site redirect is fine. Anything that leaves the start page's site is not.
        siteHost: startUrl.hostname,
      }),
    launchBrowser: async () => {
      if (browser) return browser;
      if (timedOut || closed || closingBrowser) throw new Error("The scan is over.");
      launching ??= launchContained({
        proxyUrl: proxy.url,
        startUrl,
        maxPages: deps.maxPages,
        log,
      });
      try {
        browser = await launching;
      } finally {
        launching = undefined;
      }
      return browser;
    },
    closeBrowser,
    close: async () => {
      closed = true;
      clearTimeout(deadline);
      await closeBrowser();
      await proxy.close();
    },
  };
  return { ok: true, session };
}
