import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Config } from "./config.js";
import { originGuard } from "./http/cors.js";
import { notFound, sendError } from "./http/errors.js";
import { createLimiters } from "./http/limits.js";
import { scansRouter } from "./http/scans.js";
import { log } from "./logger.js";
import type { AddressPolicy } from "./safety/resolve.js";
import type { ScanLock } from "./scan/lock.js";
import type { Runner } from "./scan/runner.js";
import type { ScanStore } from "./store/scan-store.js";

export interface AppDeps {
  config: Pick<
    Config,
    | "allowedOrigins"
    | "trustProxyHops"
    | "scanRateLimitPerHour"
    | "readRateLimitPerMinute"
    | "commit"
  >;
  store: ScanStore;
  runner: Runner;
  lock: ScanLock;
  /** Production passes PRODUCTION_POLICY. Tests pass their own. There is no env switch. */
  policy: AddressPolicy;
}

/** Seconds suggested to a client that hit "scanner busy". A scan lasts at most about 90 s. */
const BUSY_RETRY_AFTER_SECONDS = 15;

export function createApp(deps: AppDeps): Express {
  const { config } = deps;
  const app = express();
  app.disable("x-powered-by");
  // Number of reverse proxies in front of the scanner. Decides which X-Forwarded-For entry is the client.
  app.set("trust proxy", config.trustProxyHops);

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json(config.commit ? { ok: true, commit: config.commit } : { ok: true });
  });

  const limiters = createLimiters(config);

  app.use("/api", originGuard(config.allowedOrigins));

  // TEMPORARY (task 3.10): shows how Render's proxies present the client address, so TRUST_PROXY_HOPS
  // can be set correctly. It returns only the caller's own address. Delete after verification.
  app.get("/api/client-ip", limiters.read, (req, res) => {
    res.json({
      ip: req.ip ?? null,
      hops: config.trustProxyHops,
      forwardedFor: req.headers["x-forwarded-for"] ?? null,
    });
  });

  app.use(
    "/api/scans",
    scansRouter({
      store: deps.store,
      runner: deps.runner,
      lock: deps.lock,
      policy: deps.policy,
      limiters,
      busyRetryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
    }),
  );

  app.use((_req, res) => {
    notFound(res);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string } | null)?.type;
    if (type === "entity.parse.failed") {
      sendError(res, 400, "invalid_request", "The request body is not valid JSON.");
      return;
    }
    if (type === "entity.too.large") {
      sendError(res, 413, "invalid_request", "The request body is too large.");
      return;
    }
    log("error", "unhandled error", {
      error: err instanceof Error ? err.message.split("\n")[0] : "unknown",
    });
    sendError(res, 500, "internal_error", "Something went wrong.");
  });

  return app;
}
