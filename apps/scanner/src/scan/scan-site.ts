import { buildFindings, type Candidate } from "../report/findings.js";
import type { Finding, Progress } from "../types.js";
import type { LogFn } from "./browser.js";
import {
  fromBadResponse,
  fromConsole,
  fromFailedRequest,
  fromLinkResult,
  fromPageError,
  fromStartPageStatus,
  type DetectContext,
} from "./detectors.js";
import type { PageEvents } from "./events.js";
import { checkLinks, MAX_LINKS, type LinkResult } from "./link-checker.js";
import { loadPage } from "./page-load.js";
import { computePercent } from "./progress.js";
import {
  openSession,
  TIMEOUT_FAILURE,
  type Failure,
  type Session,
  type SessionDeps,
} from "./session.js";
import { LinkCollector, planPages } from "./urls.js";

/**
 * Scan one site: the start page, up to `maxPages - 1` more same-site pages, then a check of the links found.
 *
 * Memory, on the 512 MB host:
 *  - one browser and one page at a time (enforced by ContainedBrowser), each page closed after use;
 *  - what a page did is kept as small plain data, never the page itself;
 *  - the browser is CLOSED before the link check, which needs no browser, so Chromium's memory is free again.
 *
 * Nothing here clicks, types or submits. A page is only ever opened by loading its address.
 */

export interface ScanSiteDeps extends SessionDeps {
  /** Store one page's screenshot. Returns its id, or undefined when the per-scan cap is reached. */
  saveScreenshot: (image: Buffer) => string | undefined;
  /** Report progress. Percent only ever goes up (the store enforces it). */
  onProgress: (update: Partial<Progress>) => void;
}

export interface ScanSiteSuccess {
  ok: true;
  stopReason: "finished" | "timeout" | "start_page_failed";
  /** False when the scan was cut short, so the findings are partial. */
  completed: boolean;
  startPage: { finalUrl: string; status: number; title: string };
  pagesVisited: string[];
  findings: Finding[];
  linksChecked: number;
  /**
   * Links the scan did not get an answer for: past the 100-link cap, or checked but unverified (timed out or
   * the scan ran out of time). A problem on one of these could be hiding, so the web app never calls an
   * earlier broken link "banished" unless this is 0.
   */
  linksNotChecked: number;
  durationMs: number;
}

export type ScanSiteResult = ScanSiteSuccess | Failure;

const PAGE_ATTEMPTS_PER_SLOT = 2;

function uniqueCount(candidates: readonly Candidate[]): number {
  return new Set(candidates.map((c) => c.key)).size;
}

export async function scanSite(input: string, deps: ScanSiteDeps): Promise<ScanSiteResult> {
  const startedAt = Date.now();
  const opened = await openSession(input, deps);
  if (!opened.ok) return opened;
  const { session } = opened;
  const { log, onProgress } = deps;

  try {
    return await run(session, deps, log, onProgress, startedAt);
  } catch (err) {
    if (session.timedOut()) return TIMEOUT_FAILURE;
    throw err;
  } finally {
    await session.close();
  }
}

async function run(
  session: Session,
  deps: ScanSiteDeps,
  log: LogFn,
  onProgress: ScanSiteDeps["onProgress"],
  startedAt: number,
): Promise<ScanSiteResult> {
  const { startUrl, maxPages } = session;
  const candidates: Candidate[] = [];
  const screenshotByPage = new Map<string, string>();
  const pagesVisited: string[] = [];
  const links = new LinkCollector(startUrl.hostname);
  let pagesPlanned = maxPages;

  const progress = (extra: Partial<Progress> = {}, linksDone = 0, linksPlanned?: number): void => {
    onProgress({
      percent: computePercent({
        pagesDone: pagesVisited.length,
        pagesPlanned,
        linksDone,
        linksPlanned,
      }),
      pagesDone: pagesVisited.length,
      pagesMax: pagesPlanned,
      findings: uniqueCount(candidates),
      ...extra,
    });
  };

  const detectEvents = (events: PageEvents, ctx: DetectContext): void => {
    for (const e of events.console) {
      const c = fromConsole(e, ctx);
      if (c) candidates.push(c);
    }
    for (const e of events.pageErrors) candidates.push(fromPageError(e, ctx));
    for (const e of events.badResponses) {
      const c = fromBadResponse(e, ctx);
      if (c) candidates.push(c);
    }
    for (const e of events.failedRequests) {
      const c = fromFailedRequest(e, ctx);
      if (c) candidates.push(c);
    }
  };

  // ---- 1. The start page: follow its redirects through the guard, then load it.
  progress({ phase: "visiting" });
  const first = await session.preflight(startUrl);
  if (!first.ok) {
    if (session.timedOut()) return TIMEOUT_FAILURE;
    if (first.code === "redirected_off_site") {
      log("block", `Stopped a redirect to a different site (${first.host})`);
    }
    return { ok: false, code: first.code, message: first.message };
  }

  const browser = await session.launchBrowser();
  const start = await loadPage(session, browser, startUrl);
  if (!start.ok) return session.timedOut() ? TIMEOUT_FAILURE : start;

  const startShot = deps.saveScreenshot(start.screenshot) ?? "";
  const startKey = start.finalUrl.href;
  pagesVisited.push(startKey);
  screenshotByPage.set(startKey, startShot);
  const startPage = { finalUrl: startKey, status: start.status, title: start.title };

  const ctxFor = (pageUrl: string): DetectContext => ({
    pageUrl,
    screenshotId: screenshotByPage.get(pageUrl) ?? "",
    startHost: startUrl.hostname,
    wasGuardBlocked: session.wasGuardBlocked,
  });

  const finish = (
    stopReason: ScanSiteSuccess["stopReason"],
    linksChecked: number,
    linksNotChecked = 0,
  ): ScanSiteSuccess => ({
    ok: true,
    stopReason,
    completed: stopReason === "finished",
    startPage,
    pagesVisited,
    findings: buildFindings(candidates),
    linksChecked,
    linksNotChecked,
    durationMs: Date.now() - startedAt,
  });

  // A start page that answers 4xx or 5xx is the finding. There is nothing further worth scanning.
  const startProblem = fromStartPageStatus(start.status, startKey, startShot);
  if (startProblem) {
    log("warn", `The start page answers ${start.status}, so the scan stops here`);
    candidates.push(startProblem);
    pagesPlanned = 1;
    progress({ phase: "finishing" });
    return finish("start_page_failed", 0);
  }

  detectEvents(start.events, ctxFor(startKey));
  links.add(startKey, start.links);

  // ---- 2. The rest of the pages, one at a time.
  const plan = planPages(start.links, { startUrl, extraPages: maxPages - 1 });
  pagesPlanned = Math.min(maxPages, 1 + plan.length);
  progress();

  let attempts = 0;
  const attemptLimit = Math.max(plan.length, 1) * PAGE_ATTEMPTS_PER_SLOT;
  for (const planned of plan) {
    if (session.timedOut() || pagesVisited.length >= maxPages) break;
    if (++attempts > attemptLimit) break;

    const check = await session.preflight(planned.url);
    if (!check.ok) {
      if (session.timedOut()) break;
      log("warn", `Skipped ${planned.url.pathname}: ${check.message}`);
      pagesPlanned = Math.max(pagesVisited.length, pagesPlanned - 1);
      continue;
    }
    if (check.status >= 400) {
      // The link check reports this as a broken link, so there is no need to spend a page on it.
      log("info", `Skipped ${planned.url.pathname}: it answers ${check.status}`);
      pagesPlanned = Math.max(pagesVisited.length, pagesPlanned - 1);
      continue;
    }

    const loaded = await loadPage(session, browser, check.finalUrl);
    if (!loaded.ok) {
      if (session.timedOut()) break;
      log("warn", `Skipped ${planned.url.pathname}: ${loaded.message}`);
      pagesPlanned = Math.max(pagesVisited.length, pagesPlanned - 1);
      continue;
    }

    const pageKey = loaded.finalUrl.href;
    const shot = deps.saveScreenshot(loaded.screenshot) ?? startShot;
    pagesVisited.push(pageKey);
    screenshotByPage.set(pageKey, shot);
    detectEvents(loaded.events, ctxFor(pageKey));
    links.add(pageKey, loaded.links);
    progress();
  }

  // ---- 3. Free the browser. The link check needs none.
  await session.closeBrowser();
  if (session.timedOut()) return finish("timeout", 0);

  // ---- 4. Check the links that were found.
  const { targets, skippedActions, skippedOverCap } = links.select(MAX_LINKS);
  if (skippedActions > 0) {
    log(
      "info",
      `Did not check ${skippedActions} link(s) that look like actions, such as log out or delete`,
    );
  }
  if (skippedOverCap > 0) {
    log(
      "warn",
      `Checking the first ${MAX_LINKS} links only, ${skippedOverCap} more were not checked`,
    );
  }

  let linksChecked = 0;
  let linksNotChecked = skippedOverCap;
  if (targets.length > 0) {
    log("info", `Checking ${targets.length} link${targets.length === 1 ? "" : "s"}`);
    progress({ phase: "checking_links" }, 0, targets.length);
    const results = await checkLinks(targets, {
      proxyUrl: session.proxy.url,
      isGuardBlocked: session.wasGuardBlocked,
      wasUnresolvable: session.wasUnresolvable,
      signal: session.signal,
      onResult: (_result, done, total) => progress({ phase: "checking_links" }, done, total),
    });
    linksChecked = results.filter((r) => r.outcome !== "unverified").length;
    linksNotChecked += results.length - linksChecked;
    reportLinkOutcome(results, log);
    for (const result of results) {
      const c = fromLinkResult(result, (page) => screenshotByPage.get(page));
      if (c) candidates.push(c);
    }
  }
  progress({ phase: "finishing" }, targets.length, targets.length);

  return finish(session.timedOut() ? "timeout" : "finished", linksChecked, linksNotChecked);
}

/** One plain sentence about the link check. "Broken" counts only what will be reported as a finding. */
function reportLinkOutcome(results: readonly LinkResult[], log: LogFn): void {
  const unverified = results.filter((r) => r.outcome === "unverified").length;
  const blocked = results.filter((r) => r.outcome === "blocked").length;
  const broken = results.filter((r) => fromLinkResult(r, () => undefined) !== undefined).length;
  const checked = results.length - unverified - blocked;
  log(
    "info",
    `Link check finished: ${checked} checked, ${broken === 0 ? "none broken" : `${broken} broken`}`,
  );
  if (blocked > 0)
    log("warn", `${blocked} link(s) were not opened because the address is not allowed`);
  if (unverified > 0)
    log("warn", `${unverified} link(s) could not be verified (timeout or out of time)`);
}
