import { ProxyAgent, request, type Dispatcher } from "undici";
import { USER_AGENT } from "../constants.js";
import { GUARD_HEADER } from "../safety/egress-proxy.js";
import { parseHttpLink, type LinkTarget } from "./urls.js";

/**
 * Check that the links found on a site work (requirement 5).
 *
 * Every request goes through the egress guard, so the guard's address rules apply here exactly as they do to
 * the browser. Only HEAD and GET are ever sent. The checker never follows a link that looks like an action,
 * because the caller removes those before calling (LinkCollector.select).
 */

export type LinkResult =
  /** Final answer below 400. */
  | { target: LinkTarget; outcome: "ok"; status: number }
  /** Final answer of 400 or more. */
  | { target: LinkTarget; outcome: "status"; status: number }
  /** No answer: the name did not resolve, the connection failed, or the redirects never ended. */
  | { target: LinkTarget; outcome: "failed"; reason: string }
  /** The egress guard refused to connect. That is the scanner's rule, not a broken link. */
  | { target: LinkTarget; outcome: "blocked" }
  /** Could not be checked: it timed out, or the scan ran out of time. Never reported as broken. */
  | { target: LinkTarget; outcome: "unverified"; reason: string };

export interface CheckOptions {
  /** URL of the egress guard. */
  proxyUrl: string;
  /** True when the guard refused a connection to this host (address or port rule). */
  isGuardBlocked: (host: string) => boolean;
  /** True when the guard could not resolve this host name. */
  wasUnresolvable: (host: string) => boolean;
  /** Aborts the whole check, for example when the scan deadline passes. Unchecked links are `unverified`. */
  signal?: AbortSignal;
  /** At most this many requests at once. Default 4. */
  concurrency?: number;
  /** Time limit for one request. Default 8 s. */
  timeoutMs?: number;
  /** Redirects followed per link. Default 5. */
  maxRedirects?: number;
  /** Called after each link is finished. */
  onResult?: (result: LinkResult, done: number, total: number) => void;
}

export const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_REDIRECTS = 5;
/** Most links checked in one scan (requirement 4.7). */
export const MAX_LINKS = 100;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Probe =
  | { kind: "response"; status: number; location: string | undefined; refusedByGuard: boolean }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "error" };

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** One request, HEAD or GET, headers only. The body is never read. */
async function probe(
  url: URL,
  method: "HEAD" | "GET",
  dispatcher: Dispatcher,
  timeoutMs: number,
  outer: AbortSignal | undefined,
): Promise<Probe> {
  if (outer?.aborted) return { kind: "aborted" };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = (): void => controller.abort();
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  try {
    const response = await request(url, {
      method,
      dispatcher,
      signal: controller.signal,
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      headers: {
        "user-agent": USER_AGENT,
        accept: "*/*",
        // Ask for one byte, so a server that honours it sends almost nothing.
        ...(method === "GET" ? { range: "bytes=0-0" } : {}),
      },
    });
    const header = response.headers["location"];
    const location = Array.isArray(header) ? header[0] : header;
    const refusedByGuard = response.headers[GUARD_HEADER] !== undefined;
    // The listener is needed: destroying a body emits an AbortError that would otherwise crash the process.
    response.body.on("error", () => undefined);
    response.body.destroy();
    return { kind: "response", status: response.statusCode, location, refusedByGuard };
  } catch {
    if (outer?.aborted) return { kind: "aborted" };
    if (timedOut) return { kind: "timeout" };
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

async function checkOne(
  target: LinkTarget,
  dispatcher: Dispatcher,
  options: Required<Pick<CheckOptions, "timeoutMs" | "maxRedirects">> & CheckOptions,
): Promise<LinkResult> {
  let url = target.url;
  let method: "HEAD" | "GET" = "HEAD";
  let usedGetForThisUrl = false;
  let hops = 0;

  for (;;) {
    const host = hostOf(url);
    const answer = await probe(url, method, dispatcher, options.timeoutMs, options.signal);

    if (answer.kind === "aborted") {
      return { target, outcome: "unverified", reason: "the scan ran out of time" };
    }
    if (answer.kind === "timeout") {
      return { target, outcome: "unverified", reason: "the request timed out" };
    }

    // The guard refused, or could not connect, on the scanner's behalf. For https links that surfaces as a thrown
    // error. For plain http links the guard answers itself: 403 when it refused, 502 when it could not connect.
    if (answer.kind === "error" || answer.refusedByGuard) {
      if (options.isGuardBlocked(host)) return { target, outcome: "blocked" };
      const connectionError =
        answer.kind === "error" || (answer.kind === "response" && answer.status === 502);
      // A connection error on HEAD gets one try with GET, as requirement 5.2 says.
      if (connectionError && method === "HEAD" && !usedGetForThisUrl) {
        method = "GET";
        usedGetForThisUrl = true;
        continue;
      }
      const reason = options.wasUnresolvable(host)
        ? "the host name could not be found"
        : "the connection failed";
      return { target, outcome: "failed", reason };
    }

    const { status, location } = answer;

    // Some servers refuse HEAD. Ask again with GET.
    if ((status === 405 || status === 501) && method === "HEAD") {
      method = "GET";
      usedGetForThisUrl = true;
      continue;
    }

    if (REDIRECTS.has(status) && location) {
      if (hops >= options.maxRedirects) {
        return {
          target,
          outcome: "failed",
          reason: `it redirects more than ${options.maxRedirects} times`,
        };
      }
      let next: URL | undefined;
      try {
        next = parseHttpLink(new URL(location, url).href);
      } catch {
        next = undefined;
      }
      if (!next) {
        return {
          target,
          outcome: "failed",
          reason: "it redirects to an address that is not a web page",
        };
      }
      hops++;
      url = next;
      method = "HEAD";
      usedGetForThisUrl = false;
      continue;
    }

    return status >= 400
      ? { target, outcome: "status", status }
      : { target, outcome: "ok", status };
  }
}

/**
 * Check every target, a few at a time. Returns one result per target, in the same order.
 * If the signal aborts, targets not yet finished come back as `unverified` and the others keep their results.
 */
export async function checkLinks(
  targets: readonly LinkTarget[],
  options: CheckOptions,
): Promise<LinkResult[]> {
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, DEFAULT_CONCURRENCY),
  );
  const settings = {
    ...options,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
  };
  const results = new Array<LinkResult>(targets.length);
  if (targets.length === 0) return [];

  const dispatcher = new ProxyAgent({ uri: options.proxyUrl, connections: concurrency });
  let next = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      const target = targets[index];
      if (!target) return;
      const result: LinkResult = options.signal?.aborted
        ? { target, outcome: "unverified", reason: "the scan ran out of time" }
        : await checkOne(target, dispatcher, settings);
      results[index] = result;
      done++;
      try {
        options.onResult?.(result, done, targets.length);
      } catch {
        // A broken listener must never stop the check.
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
  return results;
}
