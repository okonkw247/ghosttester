import { GUARD_HEADER, startEgressProxy, type GuardEvent } from "../safety/egress-proxy.js";
import type { AddressPolicy } from "../safety/resolve.js";
import { isSameSite } from "../safety/request-policy.js";
import { parseTarget } from "../safety/url-validate.js";
import { launchContained, type LogFn } from "./browser.js";
import { followRedirects } from "./redirect-chain.js";

/**
 * Open the start page through the egress guard and screenshot it.
 * Task 5 builds the crawler and detectors on top of this. The only caller is the scan runner, after
 * the API has validated the URL, checked consent and taken the scan lock.
 *
 * One deadline covers everything: redirect preflight, browser launch, page load and screenshot.
 * When it fires, the guard and the browser are closed together, so nothing is left running.
 */

export type VisitFailureCode =
  "invalid_url" | "blocked_target" | "redirected_off_site" | "load_failed" | "timeout";

export type VisitResult =
  | { ok: true; finalUrl: string; status: number; title: string; screenshot: Buffer }
  | { ok: false; code: VisitFailureCode; message: string };

export interface VisitDeps {
  /** Production passes PRODUCTION_POLICY. Tests pass their own. There is no env switch. */
  policy: AddressPolicy;
  log: LogFn;
  /** Whole-visit time limit. Default 30 s. */
  timeoutMs?: number;
  /** Most pages the browser may open. This visit uses one. */
  maxPages: number;
}

const TIMEOUT_RESULT: VisitResult = {
  ok: false,
  code: "timeout",
  message: "The site took too long to respond.",
};

const PAGE_LOAD_TIMEOUT_MS = 15_000;

export async function visitStartPage(input: string, deps: VisitDeps): Promise<VisitResult> {
  const parsed = parseTarget(input, {
    allowedPorts: deps.policy.allowedPorts,
    isPublicAddress: deps.policy.isPublicAddress,
  });
  if (!parsed.ok) return { ok: false, code: parsed.code, message: parsed.message };
  const startUrl = parsed.url;
  const { log } = deps;

  const guardBlockedHosts = new Set<string>();
  const wasGuardBlocked = (host: string): boolean =>
    guardBlockedHosts.has(host.replace(/^\[|\]$/g, "").toLowerCase());
  const onGuardEvent = (event: GuardEvent): void => {
    if (event.type === "blocked") {
      if (event.reason === "address" || event.reason === "port") guardBlockedHosts.add(event.host);
      log("block", `Refused connection to ${event.host} (${describeBlock(event.reason)})`);
    } else if (event.type === "unresolvable") {
      log("warn", `Could not resolve ${event.host}`);
    } else if (event.type === "byte_cap") {
      log("warn", `Stopped a transfer from ${event.host}: size limit reached`);
    } else if (event.type === "idle_timeout") {
      log("warn", `Closed an idle connection to ${event.host}`);
    }
  };

  const proxy = await startEgressProxy({ policy: deps.policy, onEvent: onGuardEvent });
  let contained: Awaited<ReturnType<typeof launchContained>> | undefined;
  let timedOut = false;
  const controller = new AbortController();
  const deadline = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void contained?.close();
    void proxy.close();
  }, deps.timeoutMs ?? 30_000);

  const attempt = async (): Promise<VisitResult> => {
    // Follow redirects through the guard first. Playwright cannot intercept redirect hops, so this is
    // what stops a redirect to another site before the browser contacts it.
    const chain = await followRedirects(startUrl, {
      proxyUrl: proxy.url,
      isGuardBlocked: wasGuardBlocked,
      signal: controller.signal,
    });
    if (!chain.ok) {
      if (chain.code === "redirected_off_site") {
        log("block", `Stopped a redirect to a different site (${chain.host})`);
      }
      return { ok: false, code: chain.code, message: chain.message };
    }

    contained = await launchContained({
      proxyUrl: proxy.url,
      startUrl,
      maxPages: deps.maxPages,
      log,
    });
    const active = contained;

    log("info", `Opening ${startUrl.origin}`);
    // withPage opens one page, closes it afterwards and refuses a second one while it is open.
    return active.withPage(async (page): Promise<VisitResult> => {
      let status: number;
      try {
        const response = await page.goto(startUrl.href, {
          waitUntil: "load",
          timeout: PAGE_LOAD_TIMEOUT_MS,
        });
        status = response?.status() ?? 0;
        // For plain http, Chromium shows the guard's refusal as an ordinary page. The marker header tells them apart.
        if (response?.headers()[GUARD_HEADER] !== undefined) {
          return wasGuardBlocked(startUrl.hostname)
            ? {
                ok: false,
                code: "blocked_target",
                message: "That address points to a private or internal network.",
              }
            : { ok: false, code: "load_failed", message: `Could not reach ${startUrl.host}.` };
        }
      } catch (err) {
        const offSite = active.blockedNavigationHost();
        if (offSite) {
          return {
            ok: false,
            code: "redirected_off_site",
            message: `The site redirected to a different site (${offSite}). GhostTester only scans one site at a time.`,
          };
        }
        if (wasGuardBlocked(startUrl.hostname)) {
          return {
            ok: false,
            code: "blocked_target",
            message: "That address points to a private or internal network.",
          };
        }
        return { ok: false, code: "load_failed", message: summarise(err) };
      }

      // Best effort: let scripts run and any navigation attempt happen (and be blocked) before we look.
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => undefined);

      // A script on the page tried to send the browser to another site and the route policy aborted it.
      const scriptOffSite = active.blockedNavigationHost();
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

      const screenshot = await page.screenshot({ type: "jpeg", quality: 60 });
      const title = await page.title();
      log("info", `Loaded ${finalUrl.pathname} (status ${status})`);
      return { ok: true, finalUrl: finalUrl.href, status, title, screenshot };
    });
  };

  try {
    const result = await attempt();
    return timedOut ? TIMEOUT_RESULT : result;
  } catch (err) {
    return timedOut ? TIMEOUT_RESULT : { ok: false, code: "load_failed", message: summarise(err) };
  } finally {
    clearTimeout(deadline);
    await contained?.close();
    await proxy.close();
  }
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

/** First line only, with browser internals removed, so error text is short and safe to show. */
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
