/**
 * Raw things a page did while it was open. Collected by the browser listeners in page-load.ts and turned into
 * findings by detectors.ts. Plain data only, so a closed page holds no memory.
 */

export interface ConsoleEvent {
  text: string;
  location?: { url: string; line: number; column: number };
}

export interface PageErrorEvent {
  message: string;
  stack?: string;
}

export interface BadResponseEvent {
  url: string;
  status: number;
  method: string;
  /** Playwright resource type: script, stylesheet, image, font, media, fetch, xhr, document, other, ... */
  resourceType: string;
  /** True when the scanner's own egress guard produced this answer (the site did not). */
  guardRefused: boolean;
}

export interface FailedRequestEvent {
  url: string;
  method: string;
  resourceType: string;
  /** Browser error text such as net::ERR_CONNECTION_REFUSED. */
  error: string;
}

export interface PageEvents {
  console: ConsoleEvent[];
  pageErrors: PageErrorEvent[];
  badResponses: BadResponseEvent[];
  failedRequests: FailedRequestEvent[];
}

/** Most events kept per page and per kind. A page that logs thousands of errors is one problem, not thousands. */
export const MAX_EVENTS_PER_KIND = 100;

export function emptyEvents(): PageEvents {
  return { console: [], pageErrors: [], badResponses: [], failedRequests: [] };
}
