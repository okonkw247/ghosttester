import type { Candidate } from "../report/findings.js";
import { cleanBlock, cleanLine } from "../report/sanitize.js";
import { isSameSite } from "../safety/request-policy.js";
import type { Severity } from "../types.js";
import type {
  BadResponseEvent,
  ConsoleEvent,
  FailedRequestEvent,
  PageErrorEvent,
} from "./events.js";
import type { LinkResult } from "./link-checker.js";

/**
 * Pure functions that turn raw events into candidate findings (requirements 5 to 7).
 * They decide what counts as a problem and how severe it is. Nothing here touches a browser or the network.
 */

export interface DetectContext {
  /** Page the event happened on. */
  pageUrl: string;
  /** Screenshot taken of that page. */
  screenshotId: string;
  /** Host of the scanned site, to tell the site's own requests from third parties. */
  startHost: string;
  /** True when the scanner's egress guard refused a connection to this host. That is the scanner, not the site. */
  wasGuardBlocked: (host: string) => boolean;
}

/** URL without query or fragment, for keys and for comparing locations. Falls back to the input. */
function withoutQuery(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value;
  }
}

function hostOf(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

function normaliseMessage(value: string): string {
  return cleanLine(value, 500);
}

// ---------------------------------------------------------------------------------------------
// Console and page errors (requirement 6)

/** Chromium logs "Failed to load resource" for every failed request. The request detectors report those. */
const RESOURCE_LOAD_NOTE = /^Failed to load resource\b/i;

export function fromConsole(event: ConsoleEvent, ctx: DetectContext): Candidate | undefined {
  if (RESOURCE_LOAD_NOTE.test(event.text.trim())) return undefined;
  const message = normaliseMessage(event.text);
  if (message === "") return undefined;
  const where = event.location
    ? `${withoutQuery(event.location.url)}:${event.location.line}:${event.location.column}`
    : "";
  return {
    kind: "console_error",
    severity: "medium",
    key: `console_error|${message}|${where}`,
    pageUrl: ctx.pageUrl,
    screenshotId: ctx.screenshotId,
    message,
  };
}

/** The message and the first stack frames: the header line plus five frames. */
function firstFrames(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  return cleanBlock(stack.split("\n").slice(0, 6).join("\n"), 1000);
}

export function fromPageError(event: PageErrorEvent, ctx: DetectContext): Candidate {
  const message = normaliseMessage(event.message);
  const stack = firstFrames(event.stack);
  // The first stack frame says where it was thrown, which tells two errors with the same text apart.
  const frame = stack?.split("\n").find((line) => /^\s*at /.test(line)) ?? "";
  const candidate: Candidate = {
    kind: "page_error",
    severity: "high",
    key: `page_error|${message}|${cleanLine(frame, 200)}`,
    pageUrl: ctx.pageUrl,
    screenshotId: ctx.screenshotId,
    message,
  };
  if (stack) candidate.stack = stack;
  return candidate;
}

// ---------------------------------------------------------------------------------------------
// Failed network requests (requirement 7)

/** Resource types that break a page when they fail. */
const CRITICAL_TYPES: ReadonlySet<string> = new Set(["script", "stylesheet", "fetch", "xhr"]);

/** `high` for the site's own script, stylesheet, fetch and xhr, `medium` for its other resources, `low` for third parties. */
export function requestSeverity(resourceType: string, sameSite: boolean): Severity {
  if (!sameSite) return "low";
  return CRITICAL_TYPES.has(resourceType) ? "high" : "medium";
}

/** Failures the scanner caused itself, or that are not failures: cancelled loads and our own aborts. */
const IGNORED_ERRORS = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|blockedbyclient/i;

/**
 * A response with status 400 or more. The page loader never passes the main page's own document here, because it
 * reports that itself (a start page that fails is a `page_load_failed` finding).
 */
export function fromBadResponse(
  event: BadResponseEvent,
  ctx: DetectContext,
): Candidate | undefined {
  if (event.guardRefused) return undefined;
  const host = hostOf(event.url);
  if (host === undefined) return undefined;
  const sameSite = isSameSite(host, ctx.startHost);
  const method = event.method.toUpperCase();
  return {
    kind: "failed_request",
    severity: requestSeverity(event.resourceType, sameSite),
    key: `failed_request|${method}|${withoutQuery(event.url)}|${event.status}`,
    pageUrl: ctx.pageUrl,
    screenshotId: ctx.screenshotId,
    message: `${method} ${withoutQuery(event.url)} answered ${event.status}`,
    status: event.status,
    url: withoutQuery(event.url),
    method,
  };
}

export function fromFailedRequest(
  event: FailedRequestEvent,
  ctx: DetectContext,
): Candidate | undefined {
  if (IGNORED_ERRORS.test(event.error)) return undefined;
  const host = hostOf(event.url);
  if (host === undefined) return undefined;
  if (ctx.wasGuardBlocked(host)) return undefined;
  const sameSite = isSameSite(host, ctx.startHost);
  const method = event.method.toUpperCase();
  const failure = cleanLine(event.error.replace(/^net::/, ""), 80);
  return {
    kind: "failed_request",
    severity: requestSeverity(event.resourceType, sameSite),
    key: `failed_request|${method}|${withoutQuery(event.url)}|${failure}`,
    pageUrl: ctx.pageUrl,
    screenshotId: ctx.screenshotId,
    message: `${method} ${withoutQuery(event.url)} failed: ${failure}`,
    url: withoutQuery(event.url),
    method,
    failure,
  };
}

// ---------------------------------------------------------------------------------------------
// Broken links (requirement 5)

/** An external site answering these is usually refusing a robot, not a broken link. They are never reported. */
export const EXTERNAL_IGNORED_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 999]);

/**
 * Same-site: any 4xx or 5xx is broken (`high`). External: only 404, 410, 5xx or a connection failure (`medium`).
 * A link the scanner refused to open, or could not finish checking in time, is not reported as broken.
 */
export function fromLinkResult(
  result: LinkResult,
  screenshotIdFor: (pageUrl: string) => string | undefined,
): Candidate | undefined {
  if (result.outcome === "ok" || result.outcome === "blocked" || result.outcome === "unverified") {
    return undefined;
  }
  const { target } = result;
  const screenshotId = screenshotIdFor(target.foundOn) ?? "";

  let severity: Severity;
  let status: number | undefined;
  let failure: string | undefined;

  if (result.outcome === "status") {
    status = result.status;
    if (target.internal) {
      severity = "high";
    } else {
      if (EXTERNAL_IGNORED_STATUSES.has(status)) return undefined;
      const broken = status === 404 || status === 410 || status >= 500;
      if (!broken) return undefined;
      severity = "medium";
    }
  } else {
    failure = result.reason;
    severity = target.internal ? "high" : "medium";
  }

  const url = target.url.href;
  const candidate: Candidate = {
    kind: "broken_link",
    severity,
    key: `broken_link|${withoutQuery(url)}|${status ?? failure}`,
    pageUrl: target.foundOn,
    screenshotId,
    message:
      status !== undefined
        ? `The link answers ${status}`
        : `The link cannot be reached: ${failure}`,
    url,
    linkText: target.text,
    occurrences: target.pages.length,
  };
  if (status !== undefined) candidate.status = status;
  if (failure !== undefined) candidate.failure = failure;
  return candidate;
}

// ---------------------------------------------------------------------------------------------
// The start page itself (requirement 7.5)

export function fromStartPageStatus(
  status: number,
  pageUrl: string,
  screenshotId: string,
): Candidate | undefined {
  if (status < 400) return undefined;
  return {
    kind: "page_load_failed",
    severity: "critical",
    key: `page_load_failed|${withoutQuery(pageUrl)}|${status}`,
    pageUrl,
    screenshotId,
    message: `The start page answers ${status}`,
    status,
    url: pageUrl,
  };
}
