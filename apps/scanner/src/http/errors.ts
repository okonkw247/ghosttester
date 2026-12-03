import type { Response } from "express";

/** Every error the API returns has this shape: { error: { code, message } }. */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  retryAfterSeconds?: number,
): void {
  if (retryAfterSeconds !== undefined) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterSeconds))));
  }
  res.status(status).json({ error: { code, message } });
}

export function notFound(res: Response): void {
  sendError(res, 404, "not_found", "Not found.");
}
