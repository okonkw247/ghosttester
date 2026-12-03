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
 *
 * Nothing here trades correctness for memory: images, scripts, fonts and media all load, so a missing
 * image is still a finding. Site isolation stays on.
 */
export const CONTAINMENT_LAUNCH_ARGS = [
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
] as const;

/** A second browser was requested while one is still running. */
export class BrowserBusyError extends Error {
  constructor() {
    super("A browser is already running. Only one browser may run at a time.");
    this.name = "BrowserBusyError";
  }
}

/** A second page was requested while one is still open. */
export class PageBusyError extends Error {
  constructor() {
    super("A page is already open. Only one page may be open at a time.");
    this.name = "PageBusyError";
  }
}

/** The scan has already opened as many pages as it is allowed to. */
export class PageLimitError extends Error {
  constructor(readonly limit: number) {
    super(`Page limit reached (${limit}).`);
    this.name = "PageLimitError";
  }
}

export interface ContainedBrowser {
  /**
   * Run `fn` with a fresh page. The browser, the context and the page are never handed out directly, so
   * these rules cannot be bypassed:
   *  - one page open at a time (a second concurrent call throws PageBusyError),
   *  - the page is always closed afterwards, even when `fn` throws,
   *  - at most `maxPages` pages over the life of the browser (the next call throws PageLimitError).
   */
  withPage<T>(fn: (page: Page) => Promise<T>): Promise<T>;
  /** Host of the last off-site navigation of the current or most recent page that was aborted, if any. */
  blockedNavigationHost(): string | undefined;
  /** How many pages have been opened so far. */
  pagesOpened(): number;
  /** Close everything. Safe to call more than once and from several places at the same time. */
  close(): Promise<void>;
}

export interface LaunchContainedOptions {
  /** URL of the egress guard, for example http://127.0.0.1:41234 */
  proxyUrl: string;
  /** The page being scanned. Top-level navigation may not leave its site. */
  startUrl: URL;
  /** Most pages this browser may open in total. */
  maxPages: number;
  log: LogFn;
}

/** True while a browser launched by launchContained is running. */
let browserRunning = false;

/**
 * Start Chromium so that it can only reach the network through the egress guard,
 * in a fresh incognito context with downloads, permissions, service workers, popups and dialogs locked down.
 *
 * Only one browser may exist at a time in this process. Chromium is the biggest memory user on the 512 MB
 * host, so a second browser is refused outright instead of risking the machine. The scan lock already
 * ensures this. This is the second line of defence.
 */
export async function launchContained(options: LaunchContainedOptions): Promise<ContainedBrowser> {
  const { proxyUrl, startUrl, maxPages, log } = options;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError("maxPages must be a whole number of at least 1");
  }
  if (browserRunning) throw new BrowserBusyError();
  browserRunning = true;

  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      args: [...CONTAINMENT_LAUNCH_ARGS],
      // Chromium sends loopback traffic straight out unless "<-loopback>" removes it from the
      // implicit bypass list. Without it a redirect to http://127.0.0.1 would skip the guard.
      proxy: { server: proxyUrl, bypass: "<-loopback>" },
    });
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: USER_AGENT,
      acceptDownloads: false,
      permissions: [],
      serviceWorkers: "block",
      ignoreHTTPSErrors: false,
    });

    // State shared by the route handler and withPage.
    let activePage: Page | undefined;
    let busy = false;
    let creating = false;
    let opened = 0;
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
        inScannedPage = activePage !== undefined && request.frame() === activePage.mainFrame();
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

    // Pages we open ourselves set `creating`. Anything else that appears is a popup, and is closed.
    context.on("page", (popup) => {
      if (creating) return;
      log("block", "Closed a popup window");
      void popup.close().catch(() => undefined);
    });

    const openBrowser = browser;
    let closing: Promise<void> | undefined;

    return {
      async withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
        if (closing) throw new Error("The browser is closed.");
        if (busy) throw new PageBusyError();
        if (opened >= maxPages) throw new PageLimitError(maxPages);
        busy = true; // set before the first await, so two concurrent calls cannot both get in
        opened++;
        blockedHost = undefined;
        let page: Page | undefined;
        try {
          creating = true;
          try {
            page = await context.newPage();
          } finally {
            creating = false;
          }
          activePage = page;
          page.on("dialog", (dialog) => {
            log("info", `Dismissed a dialog (${dialog.type()})`);
            void dialog.dismiss().catch(() => undefined);
          });
          page.on("download", (download) => {
            log("block", "Cancelled a file download");
            void download.cancel().catch(() => undefined);
          });
          return await fn(page);
        } finally {
          activePage = undefined;
          // Free the page's renderer memory before the next page opens.
          if (page) await page.close().catch(() => undefined);
          busy = false;
        }
      },
      blockedNavigationHost: () => blockedHost,
      pagesOpened: () => opened,
      close: () => {
        closing ??= (async () => {
          try {
            await context.close().catch(() => undefined);
            await openBrowser.close().catch(() => undefined);
          } finally {
            browserRunning = false;
          }
        })();
        return closing;
      },
    };
  } catch (err) {
    await browser?.close().catch(() => undefined);
    browserRunning = false;
    throw err;
  }
}
