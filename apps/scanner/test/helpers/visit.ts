/**
 * Test helper: scan just the start page of a site and return the simple result the safety tests were written
 * against. It runs the REAL production path (scanSite) with the page limit set to 1, so it exercises the same
 * session, guard, redirect checks and browser containment as a real scan. Nothing is stubbed.
 */
import type { AddressPolicy } from "../../src/safety/resolve.js";
import type { LogFn } from "../../src/scan/browser.js";
import { scanSite } from "../../src/scan/scan-site.js";
import type { Failure } from "../../src/scan/session.js";

export type VisitResult =
  { ok: true; finalUrl: string; status: number; title: string; screenshot: Buffer } | Failure;

export interface VisitDeps {
  policy: AddressPolicy;
  log: LogFn;
  timeoutMs?: number;
  /** Ignored: the helper always visits one page. Kept so existing call sites read the same. */
  maxPages?: number;
}

export async function visitStartPage(input: string, deps: VisitDeps): Promise<VisitResult> {
  let screenshot: Buffer | undefined;
  const result = await scanSite(input, {
    policy: deps.policy,
    log: deps.log,
    timeoutMs: deps.timeoutMs ?? 30_000,
    maxPages: 1,
    saveScreenshot: (image) => {
      screenshot = image;
      return "testshot000";
    },
    onProgress: () => undefined,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    finalUrl: result.startPage.finalUrl,
    status: result.startPage.status,
    title: result.startPage.title,
    screenshot: screenshot ?? Buffer.alloc(0),
  };
}
