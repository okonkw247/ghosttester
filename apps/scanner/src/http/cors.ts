import type { RequestHandler } from "express";
import { sendError } from "./errors.js";

/**
 * Origin guard and CORS for /api/*.
 *
 *  - No Origin header (curl, server-to-server): allowed. CORS is not authentication.
 *  - Origin on the allowlist: allowed and echoed back.
 *  - Any other Origin, including "null" and an empty allowlist: 403, and the handler never runs.
 *    Browsers always send Origin on cross-site POSTs, so another website cannot drive scans
 *    through its visitors' browsers.
 *
 * Matching is exact, so there is no wildcard and no suffix matching.
 */
export function originGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    res.vary("Origin");
    const origin = req.headers.origin;
    if (origin === undefined) {
      next();
      return;
    }
    if (!allowed.has(origin)) {
      sendError(res, 403, "origin_not_allowed", "This website is not allowed to use the scanner.");
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Expose-Headers", "Retry-After");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "600");
      res.status(204).end();
      return;
    }
    next();
  };
}
