import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { log } from "./logger.js";
import type { ProofService } from "./proof.js";

export interface AppDeps {
  proof: ProofService;
}

/**
 * Task 1 server. Two routes only.
 * No handler reads anything from the request: the proof URL is a constant (see proof.ts).
 * Task 3 replaces this with the full API once the safety layer is tested.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/proof.jpg", async (_req, res) => {
    const result = await deps.proof.get();
    if (result.ok) {
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.send(result.image);
      return;
    }
    res.setHeader("Retry-After", String(result.retryAfterSeconds));
    if (result.reason === "busy") {
      res.status(503).json({
        error: { code: "scanner_busy", message: "The ghost is busy. Try again shortly." },
      });
    } else {
      res.status(502).json({
        error: { code: "proof_failed", message: "The browser could not take the screenshot." },
      });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "not_found", message: "Not found." } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log("error", "unhandled error", {
      error: err instanceof Error ? err.message.split("\n")[0] : "unknown",
    });
    res.status(500).json({ error: { code: "internal_error", message: "Something went wrong." } });
  });

  return app;
}
