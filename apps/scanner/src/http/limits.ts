import type { Request, RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { sendError } from "./errors.js";

export interface LimitConfig {
  scanRateLimitPerHour: number;
  readRateLimitPerMinute: number;
}

export interface Limiters {
  /** Every POST /api/scans, valid or not. Bounds DNS and validation work. */
  postBurst: RequestHandler;
  /** Scans actually accepted, per client, per hour. Invalid and busy requests do not count. */
  scanHourly: RequestHandler;
  /** Status and screenshot reads, per client, per minute. */
  read: RequestHandler;
}

const POST_BURST_PER_MINUTE = 30;

/** Seconds until the limiter's window resets, for Retry-After. */
function secondsUntilReset(req: Request, fallback: number): number {
  const info = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit;
  const reset = info?.resetTime?.getTime();
  return reset === undefined ? fallback : Math.max(1, Math.ceil((reset - Date.now()) / 1000));
}

function limiter(options: {
  windowMs: number;
  limit: number;
  message: string;
  skipFailedRequests?: boolean;
}): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    // Retry-After is set by our handler. No other rate-limit headers are exposed.
    standardHeaders: false,
    legacyHeaders: false,
    skipFailedRequests: options.skipFailedRequests ?? false,
    // IPv6 clients are grouped by /56 so one person cannot dodge the limit by rotating addresses.
    keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? "unknown"),
    handler: (req: Request, res: Response) => {
      sendError(
        res,
        429,
        "rate_limited",
        options.message,
        secondsUntilReset(req, options.windowMs / 1000),
      );
    },
  });
}

export function createLimiters(config: LimitConfig): Limiters {
  return {
    postBurst: limiter({
      windowMs: 60_000,
      limit: POST_BURST_PER_MINUTE,
      message: "Too many requests. Wait a moment and try again.",
    }),
    scanHourly: limiter({
      windowMs: 60 * 60_000,
      limit: config.scanRateLimitPerHour,
      message: "You have used all your scans for this hour. Try again later.",
      skipFailedRequests: true,
    }),
    read: limiter({
      windowMs: 60_000,
      limit: config.readRateLimitPerMinute,
      message: "Too many requests. Wait a moment and try again.",
    }),
  };
}
