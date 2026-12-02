import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { USER_AGENT } from "../constants.js";
import { decideRequest } from "../safety/request-policy.js";

export type LogLevel = "info" | "warn" | "block";
export type LogFn = (level: LogLevel, message: string) => void;

/**
 * Chromium flags that keep traffic on the egress guard.
 *  - WebRTC may only use proxied connections, so it cannot open UDP sockets to arbitrary IPs.
 *  - QUIC (UDP) is off, so everything goes over TCP through the proxy.
 *  - Local DNS always fails (except for the proxy's own 127.0.0.1). The proxy resolves names,
 *    so a request that somehow skipped the proxy could not resolve a host name anyway.
 */
export const CONTAINMENT_LAUNCH_ARGS = [
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
] as const;

export interface ContainedBrowser {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** Host of the most recent off-site navigation of the scanned page (not popups) that was aborted, if any. */
  blockedNavigationHost(): string | undefined;
  close(): Promise<void>;
}

export interface LaunchContainedOptions {
  /** URL of the egress guard, for example http://127.0.0.1:41234 */
  proxyUrl: string;
  /** The page being scanned. Top-level navigation may not leave its site. */
  startUrl: URL;
  log: LogFn;
}

/**
 * Start Chromium so that it can only reach the network through the egress guard,
 * in a fresh incognito context with downloads, permissions, service workers, popups and dialogs locked down.
 */
export async function launchContained(options: LaunchContainedOptions): Promise<ContainedBrowser> {
  const { proxyUrl, startUrl, log } = options;

  const browser = await chromium.launch({
    args: [...CONTAINMENT_LAUNCH_ARGS],
    // Chromium sends loopback traffic straight out unless "<-loopback>" removes it from the
    // implicit bypass list. Without it a redirect to http://127.0.0.1 would skip the guard.
    proxy: { server: proxyUrl, bypass: "<-loopback>" },
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: USER_AGENT,
      acceptDownloads: false,
      permissions: [],
      serviceWorkers: "block",
      ignoreHTTPSErrors: false,
    });
    const page = await context.newPage();
    let blockedHost: string | undefined;

    await context.route("**/*", async (route) => {
      const request = route.request();
      // Any top-level frame counts, so a popup cannot navigate to another site before we close it.
      // If we cannot tell, fail closed and treat it as a top-level navigation.
      let isMainFrameNavigation: boolean;
      let inScannedPage: boolean;
      try {
        isMainFrameNavigation =
          request.isNavigationRequest() && request.frame().parentFrame() === null;
        inScannedPage = request.frame() === page.mainFrame();
      } catch {
        isMainFrameNavigation = true;
        inScannedPage = false;
      }
      const decision = decideRequest({
        url: request.url(),
        isMainFrameNavigation,
        startHost: startUrl.hostname,
      });
      try {
        if (decision.action === "allow") {
          await route.continue();
          return;
        }
        if (decision.reason === "offsite_navigation") {
          // Only the scanned page leaving the site counts against the scan. A popup is closed anyway.
          if (inScannedPage) blockedHost = decision.host;
          log("block", `Blocked navigation to a different site (${decision.host})`);
        } else {
          log("block", `Blocked a request with a disallowed scheme (${decision.host})`);
        }
        await route.abort("blockedbyclient");
      } catch {
        // The page or context closed while the request was in flight.
      }
    });

    context.on("page", (popup) => {
      if (popup === page) return;
      log("block", "Closed a popup window");
      void popup.close().catch(() => undefined);
    });
    page.on("dialog", (dialog) => {
      log("info", `Dismissed a dialog (${dialog.type()})`);
      void dialog.dismiss().catch(() => undefined);
    });
    page.on("download", (download) => {
      log("block", "Cancelled a file download");
      void download.cancel().catch(() => undefined);
    });

    return {
      browser,
      context,
      page,
      blockedNavigationHost: () => blockedHost,
      close: async () => {
        await context.close().catch(() => undefined);
        await browser.close().catch(() => undefined);
      },
    };
  } catch (err) {
    await browser.close().catch(() => undefined);
    throw err;
  }
}
