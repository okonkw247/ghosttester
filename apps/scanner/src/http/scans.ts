import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { log } from "../logger.js";
import type { ScanLock } from "../scan/lock.js";
import type { Runner } from "../scan/runner.js";
import { resolvePublic, type AddressPolicy } from "../safety/resolve.js";
import { parseTarget } from "../safety/url-validate.js";
import { isScanId, isShotId, type ScanStore } from "../store/scan-store.js";
import { notFound, sendError } from "./errors.js";
import type { Limiters } from "./limits.js";

export interface ScansDeps {
  store: ScanStore;
  runner: Runner;
  lock: ScanLock;
  policy: AddressPolicy;
  limiters: Limiters;
  /** Seconds to suggest in Retry-After when a scan is already running. */
  busyRetryAfterSeconds: number;
}

const bodySchema = z.strictObject({
  url: z.string().max(4096),
  consent: z.literal(true),
});

/** Route params are typed string | string[]. Anything but a single string is treated as "not found". */
function param(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

const requireJson: RequestHandler = (req, res, next) => {
  if (!req.is("application/json")) {
    sendError(res, 415, "unsupported_media_type", "Send the request as application/json.");
    return;
  }
  next();
};

/**
 * The scan routes.
 *
 * POST / is the ONLY place a user-supplied URL enters the scanner. Its order is fixed and tested:
 *   consent -> parseTarget -> resolvePublic -> scan lock -> runner.start
 * Nothing reaches a browser or the network before the first three have passed.
 */
export function scansRouter(deps: ScansDeps): Router {
  const router = Router();

  router.post(
    "/",
    deps.limiters.postBurst,
    deps.limiters.scanHourly,
    requireJson,
    // 4 KB: room for a URL of the maximum 2048 characters plus the JSON wrapper.
    express.json({ limit: "4kb", type: "application/json", strict: true }),
    async (req, res) => {
      // 1. Shape and consent
      const body = bodySchema.safeParse(req.body);
      if (!body.success) {
        const fields = new Set(body.error.issues.map((issue) => issue.path[0]));
        if (fields.has("consent")) {
          sendError(
            res,
            400,
            "consent_required",
            "Confirm that you own this site or have permission to test it.",
          );
        } else if (fields.has("url")) {
          sendError(res, 400, "invalid_url", "Enter a website address.");
        } else {
          sendError(res, 400, "invalid_request", "The request is not valid.");
        }
        return;
      }

      // 2. URL rules: scheme, credentials, port, internal names and IP literals
      const target = parseTarget(body.data.url, {
        allowedPorts: deps.policy.allowedPorts,
        isPublicAddress: deps.policy.isPublicAddress,
      });
      if (!target.ok) {
        sendError(res, 400, target.code, target.message);
        return;
      }

      // 3. DNS: every address the name resolves to must be public
      const resolved = await resolvePublic(target.url.hostname, deps.policy);
      if (!resolved.ok) {
        if (resolved.reason === "blocked_address") {
          sendError(
            res,
            400,
            "blocked_target",
            "That address points to a private or internal network.",
          );
        } else {
          sendError(
            res,
            400,
            "unresolvable_host",
            "We could not find that website. Check the address and try again.",
          );
        }
        return;
      }

      // 4. One scan at a time
      const release = deps.lock.tryAcquire();
      if (!release) {
        sendError(
          res,
          503,
          "scanner_busy",
          "The ghost is busy haunting another site. Try again in a moment.",
          deps.busyRetryAfterSeconds,
        );
        return;
      }

      // 5. Start. From here the runner owns the lock and always releases it.
      let scanId: string | undefined;
      try {
        scanId = deps.store.create();
        deps.runner.start(scanId, target.url.href, release);
      } catch (err) {
        release();
        if (scanId !== undefined) {
          deps.store.fail(scanId, { code: "internal_error", message: "The scan could not start." });
        }
        log("error", "could not start scan", {
          error: err instanceof Error ? err.message.split("\n")[0] : "unknown",
        });
        sendError(res, 500, "internal_error", "Something went wrong. Please try again.");
        return;
      }
      log("info", "scan accepted", { scanId });
      res.status(202).json({ scanId });
    },
  );

  router.get("/:id", deps.limiters.read, (req, res) => {
    const id = param(req.params["id"]);
    const snapshot = isScanId(id) ? deps.store.snapshot(id) : undefined;
    if (!snapshot) {
      notFound(res);
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(snapshot);
  });

  router.get("/:id/screenshots/:file", deps.limiters.read, (req, res) => {
    const id = param(req.params["id"]);
    const file = param(req.params["file"]);
    const match = /^([A-Za-z0-9_-]+)\.jpg$/.exec(file);
    const shotId = match?.[1] ?? "";
    const image = isScanId(id) && isShotId(shotId) ? deps.store.screenshot(id, shotId) : undefined;
    if (!image) {
      notFound(res);
      return;
    }
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=1800");
    res.send(image);
  });

  return router;
}
