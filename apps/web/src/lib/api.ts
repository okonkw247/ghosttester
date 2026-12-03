import type { ScanSnapshot } from "./types";

const DEFAULT_SCANNER_URL = "http://localhost:8080";

/** Base URL of the scanner. Read at build time, so it is set in Vercel before the build. */
export const SCANNER_URL = (process.env.NEXT_PUBLIC_SCANNER_URL || DEFAULT_SCANNER_URL).replace(
  /\/+$/,
  "",
);

/** A Render Free instance needs about 33 s to wake up. Leave room beyond that. */
export const CREATE_TIMEOUT_MS = 75_000;
/** A status poll should be quick. A wake-up during a poll is covered by the 3-failure rule. */
export const POLL_TIMEOUT_MS = 15_000;

/** Scan IDs are base64url. Anything else cannot be a real scan, so we never send it. */
const SCAN_ID = /^[A-Za-z0-9_-]{8,128}$/;
export const isScanId = (value: string): boolean => SCAN_ID.test(value);

export class ApiError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: string, message: string, status?: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function formatWait(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} seconds`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** One friendly sentence per error code: what happened and what to do next. */
export function messageFor(
  code: string,
  serverMessage?: string,
  retryAfterSeconds?: number,
): string {
  const wait = retryAfterSeconds
    ? ` Try again in about ${formatWait(retryAfterSeconds)}.`
    : " Try again in a minute.";
  switch (code) {
    case "consent_required":
      return "Tick the box to confirm you own this site or have permission to test it.";
    case "invalid_url":
      return "That does not look like a website address. Use something like https://your-site.com.";
    case "blocked_target":
      return "The ghost only visits public websites. Addresses on private or local networks are not allowed.";
    case "unresolvable_host":
      return "The ghost could not find that site. Check the spelling and try again.";
    case "invalid_request":
      return "The scanner could not read that request. Check the address and try again.";
    case "scanner_busy":
      return `The ghost is busy haunting another site.${wait}`;
    case "rate_limited":
      return `You have released the ghost a lot lately.${wait}`;
    case "origin_not_allowed":
      return "This web app is not allowed to use that scanner yet. If this is your deployment, add this site's address to ALLOWED_ORIGINS on the scanner.";
    case "unsupported_media_type":
      return "The scanner could not read that request. Reload the page and try again.";
    case "blocked_by_edge":
      return "The scanner's network blocked that address before the ghost could look at it. Check the address and try again.";
    case "timeout":
      return "The ghost took too long to wake up. Try again in a moment.";
    case "network":
      return "Could not reach the scanner. Check your connection and try again.";
    default:
      return serverMessage || "Something went wrong. Try again in a moment.";
  }
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Reads `{ error: { code, message } }`. Returns undefined for anything else, such as an HTML page. */
async function readErrorBody(
  res: Response,
): Promise<{ code: string; message: string } | undefined> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null && "error" in body) {
      const error = (body as { error: unknown }).error;
      if (typeof error === "object" && error !== null) {
        const { code, message } = error as { code?: unknown; message?: unknown };
        if (typeof code === "string") {
          return { code, message: typeof message === "string" ? message : "" };
        }
      }
    }
  } catch {
    /* not JSON */
  }
  return undefined;
}

async function toApiError(res: Response): Promise<ApiError> {
  const retryAfter = parseRetryAfter(res.headers);
  const body = await readErrorBody(res);
  if (body) {
    return new ApiError(
      body.code,
      messageFor(body.code, body.message, retryAfter),
      res.status,
      retryAfter,
    );
  }
  // A 403 that is not our JSON comes from the network edge in front of the scanner.
  const code = res.status === 403 ? "blocked_by_edge" : "unknown";
  return new ApiError(code, messageFor(code), res.status, retryAfter);
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function toNetworkError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof DOMException && err.name === "TimeoutError") {
    return new ApiError("timeout", messageFor("timeout"));
  }
  return new ApiError("network", messageFor("network"));
}

export async function createScan(
  url: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<{ scanId: string }> {
  let res: Response;
  try {
    res = await fetch(`${SCANNER_URL}/api/scans`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, consent: true }),
      signal: withTimeout(options.signal, options.timeoutMs ?? CREATE_TIMEOUT_MS),
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw toNetworkError(err);
  }
  if (res.status !== 202 && !res.ok) throw await toApiError(res);
  try {
    const body: unknown = await res.json();
    const scanId = (body as { scanId?: unknown } | null)?.scanId;
    if (typeof scanId === "string" && isScanId(scanId)) return { scanId };
  } catch {
    /* fall through */
  }
  throw new ApiError("unknown", messageFor("unknown"), res.status);
}

export type GetScanResult = { kind: "ok"; snapshot: ScanSnapshot } | { kind: "not_found" };

function isSnapshot(value: unknown): value is ScanSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    (v.status === "running" || v.status === "done" || v.status === "failed") &&
    typeof v.progress === "object" &&
    v.progress !== null &&
    Array.isArray(v.log)
  );
}

export async function getScan(id: string, signal?: AbortSignal): Promise<GetScanResult> {
  if (!isScanId(id)) return { kind: "not_found" };
  let res: Response;
  try {
    res = await fetch(`${SCANNER_URL}/api/scans/${encodeURIComponent(id)}`, {
      cache: "no-store",
      signal: withTimeout(signal, POLL_TIMEOUT_MS),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw toNetworkError(err);
  }
  if (res.status === 404) return { kind: "not_found" };
  if (!res.ok) throw await toApiError(res);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError("unknown", messageFor("unknown"), res.status);
  }
  if (!isSnapshot(body)) throw new ApiError("unknown", messageFor("unknown"), res.status);
  return { kind: "ok", snapshot: body };
}

export function screenshotUrl(scanId: string, shotId: string): string {
  return `${SCANNER_URL}/api/scans/${encodeURIComponent(scanId)}/screenshots/${encodeURIComponent(shotId)}.jpg`;
}

/** Wakes a sleeping host. The answer is never read, so no CORS rule applies. */
export function wakeScanner(): void {
  try {
    void fetch(`${SCANNER_URL}/healthz`, { mode: "no-cors", cache: "no-store" }).catch(() => {});
  } catch {
    /* best effort */
  }
}
