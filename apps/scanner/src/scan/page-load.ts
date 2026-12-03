import type { Page } from "playwright";
import { GUARD_HEADER } from "../safety/egress-proxy.js";
import { isSameSite } from "../safety/request-policy.js";
import type { ContainedBrowser } from "./browser.js";
import { emptyEvents, MAX_EVENTS_PER_KIND, type PageEvents } from "./events.js";
import { TIMEOUT_FAILURE, type Failure, type Session } from "./session.js";
import { parseRawLinks, type RawLink } from "./urls.js";

/**
 * Load one page inside the browser's single page slot, watch what it does, and take its screenshot.
 *
 * Everything is collected as plain data while the page is open, and the page is closed straight afterwards
 * (ContainedBrowser.withPage), so a finished page holds no memory. Nothing here clicks, types or submits.
 */

const PAGE_LOAD_TIMEOUT_MS = 15_000;
const NETWORK_IDLE_WAIT_MS = 3_000;

export interface LoadedPage {
  ok: true;
  finalUrl: URL;
  status: number;
  title: string;
  screenshot: Buffer;
  links: RawLink[];
  events: PageEvents;
}

/**
 * Runs inside the page to list its links. Passed as text, so this project needs no DOM types.
 * The answer is validated by parseRawLinks, because the page's own scripts can change what these calls return.
 */
const EXTRACT_LINKS = `(() => {
  const out = [];
  for (const a of document.querySelectorAll('a[href]')) {
    if (out.length >= 400) break;
    if (typeof a.href !== 'string') continue;
    const text = (a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '');
    out.push({ href: a.href, text: text, inNav: !!a.closest('nav, header, [role="navigation"]') });
  }
  return out;
})()`;

/** Main-frame navigations are the page itself, which loadPage reports through its own result. */
function isMainNavigation(request: {
  isNavigationRequest(): boolean;
  frame(): { parentFrame(): unknown };
}): boolean {
  try {
    return request.isNavigationRequest() && request.frame().parentFrame() === null;
  } catch {
    return true; // cannot tell, so do not treat it as a subresource problem
  }
}

function watch(page: Page, events: PageEvents): void {
  page.on("console", (message) => {
    if (message.type() !== "error" || events.console.length >= MAX_EVENTS_PER_KIND) return;
    const where = message.location();
    events.console.push({
      text: message.text(),
      ...(where.url
        ? { location: { url: where.url, line: where.lineNumber, column: where.columnNumber } }
        : {}),
    });
  });
  page.on("pageerror", (error) => {
    if (events.pageErrors.length >= MAX_EVENTS_PER_KIND) return;
    events.pageErrors.push({
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
    });
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400 || events.badResponses.length >= MAX_EVENTS_PER_KIND) return;
    const request = response.request();
    if (isMainNavigation(request)) return;
    events.badResponses.push({
      url: response.url(),
      status,
      method: request.method(),
      resourceType: request.resourceType(),
      guardRefused: response.headers()[GUARD_HEADER] !== undefined,
    });
  });
  page.on("requestfailed", (request) => {
    if (events.failedRequests.length >= MAX_EVENTS_PER_KIND || isMainNavigation(request)) return;
    events.failedRequests.push({
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      error: request.failure()?.errorText ?? "failed",
    });
  });
}

function summarise(err: unknown): string {
  const first = err instanceof Error ? (err.message.split("\n")[0] ?? "") : "";
  const cleaned = first
    .replace(/^page\.goto:\s*/i, "")
    .replace(/net::ERR_/, "")
    .slice(0, 160);
  return cleaned === ""
    ? "The page could not be loaded."
    : `The page could not be loaded (${cleaned}).`;
}

/**
 * Open `url`, wait for it to settle, then return its status, screenshot, links and what it logged.
 * The caller must already have followed the URL's redirects (Session.preflight).
 */
export async function loadPage(
  session: Session,
  browser: ContainedBrowser,
  url: URL,
): Promise<LoadedPage | Failure> {
  const { startUrl, log } = session;
  // The start page is announced by its origin, later pages by their path.
  log("info", `Opening ${url.href === startUrl.href ? url.origin : url.pathname}`);

  return browser.withPage(async (page): Promise<LoadedPage | Failure> => {
    const events = emptyEvents();
    watch(page, events);

    let status: number;
    try {
      const response = await page.goto(url.href, {
        waitUntil: "load",
        timeout: PAGE_LOAD_TIMEOUT_MS,
      });
      status = response?.status() ?? 0;
      // For plain http, Chromium shows the guard's refusal as an ordinary page. The marker header tells them apart.
      if (response?.headers()[GUARD_HEADER] !== undefined) {
        return session.wasGuardBlocked(url.hostname)
          ? {
              ok: false,
              code: "blocked_target",
              message: "That address points to a private or internal network.",
            }
          : { ok: false, code: "load_failed", message: `Could not reach ${url.host}.` };
      }
    } catch (err) {
      if (session.timedOut()) return TIMEOUT_FAILURE;
      const offSite = browser.blockedNavigationHost();
      if (offSite) {
        return {
          ok: false,
          code: "redirected_off_site",
          message: `The site redirected to a different site (${offSite}). GhostTester only scans one site at a time.`,
        };
      }
      if (session.wasGuardBlocked(url.hostname)) {
        return {
          ok: false,
          code: "blocked_target",
          message: "That address points to a private or internal network.",
        };
      }
      return { ok: false, code: "load_failed", message: summarise(err) };
    }

    // Best effort: let scripts run and any navigation attempt happen (and be blocked) before we look.
    await page
      .waitForLoadState("networkidle", { timeout: NETWORK_IDLE_WAIT_MS })
      .catch(() => undefined);

    // A script on the page tried to send the browser to another site and the route policy aborted it.
    const scriptOffSite = browser.blockedNavigationHost();
    if (scriptOffSite) {
      return {
        ok: false,
        code: "redirected_off_site",
        message: `The page tried to send the browser to a different site (${scriptOffSite}). GhostTester only scans one site at a time.`,
      };
    }

    let finalUrl: URL;
    try {
      finalUrl = new URL(page.url());
    } catch {
      return { ok: false, code: "load_failed", message: "The page could not be loaded." };
    }
    if (!isSameSite(finalUrl.hostname, startUrl.hostname)) {
      // Should be unreachable because the route policy and the preflight both stop this. Fail closed.
      return {
        ok: false,
        code: "redirected_off_site",
        message: `The site redirected to a different site (${finalUrl.host}).`,
      };
    }

    const links = await page.evaluate(EXTRACT_LINKS).then(
      (value) => parseRawLinks(value),
      // A page that breaks its own DOM APIs simply yields no links.
      (): RawLink[] => [],
    );
    const screenshot = await page.screenshot({ type: "jpeg", quality: 60 });
    const title = await page.title().catch(() => "");
    log("info", `Loaded ${finalUrl.pathname} (status ${status})`);
    return { ok: true, finalUrl, status, title, screenshot, links, events };
  });
}
