import { chromium } from "playwright";
import { USER_AGENT } from "./constants.js";
import { log } from "./logger.js";

/**
 * Deploy proof (task 1). The URL is a constant. Nothing a client sends can change it.
 * This whole module is deleted in task 3, when the safety layer lets user URLs in.
 */
export const PROOF_URL = "https://example.com";

const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["example.com", "www.example.com"]);

const CACHE_MS = 5 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 30 * 1000;
const PAGE_LOAD_TIMEOUT_MS = 20 * 1000;
const HARD_KILL_MS = 30 * 1000;

/** True only for https requests to example.com or www.example.com on port 443 with no credentials. */
export function isAllowedProofRequest(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  return ALLOWED_HOSTS.has(url.hostname);
}

/** Opens PROOF_URL in Chromium and returns a JPEG. Takes no input. */
export async function captureProof(): Promise<Buffer> {
  const browser = await chromium.launch({ args: ["--disable-dev-shm-usage", "--disable-gpu"] });
  // Last resort: closing the browser makes any pending call below reject.
  const killer = setTimeout(() => void browser.close().catch(() => undefined), HARD_KILL_MS);
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: USER_AGENT,
      acceptDownloads: false,
      permissions: [],
      serviceWorkers: "block",
    });
    await context.route("**/*", async (route) => {
      const target = route.request().url();
      if (isAllowedProofRequest(target)) {
        await route.continue();
      } else {
        log("warn", "proof: blocked request", { host: safeHost(target) });
        await route.abort("blockedbyclient");
      }
    });
    const page = await context.newPage();
    await page.goto(PROOF_URL, { waitUntil: "load", timeout: PAGE_LOAD_TIMEOUT_MS });
    return await page.screenshot({ type: "jpeg", quality: 60 });
  } finally {
    clearTimeout(killer);
    await browser.close().catch(() => undefined);
  }
}

function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return "(unparseable)";
  }
}

export type ProofResult =
  | { ok: true; image: Buffer; cached: boolean }
  | { ok: false; reason: "busy" | "failed"; retryAfterSeconds: number };

export interface ProofService {
  get(): Promise<ProofResult>;
}

export interface ProofServiceOptions {
  /** Takes no arguments on purpose: the capture cannot depend on request input. */
  capture: () => Promise<Buffer>;
  now?: () => number;
  cacheMs?: number;
  failureCooldownMs?: number;
}

/** Wraps a capture function with a 5-minute cache, a one-at-a-time lock and a failure cooldown. */
export function createProofService(options: ProofServiceOptions): ProofService {
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? CACHE_MS;
  const cooldownMs = options.failureCooldownMs ?? FAILURE_COOLDOWN_MS;

  let cached: { image: Buffer; at: number } | undefined;
  let lastFailureAt: number | undefined;
  let running = false;

  return {
    async get(): Promise<ProofResult> {
      const t = now();

      if (cached && t - cached.at < cacheMs) {
        return { ok: true, image: cached.image, cached: true };
      }
      if (lastFailureAt !== undefined && t - lastFailureAt < cooldownMs) {
        return {
          ok: false,
          reason: "failed",
          retryAfterSeconds: Math.ceil((cooldownMs - (t - lastFailureAt)) / 1000),
        };
      }
      if (running) {
        return { ok: false, reason: "busy", retryAfterSeconds: 10 };
      }

      running = true;
      try {
        const image = await options.capture();
        cached = { image, at: now() };
        lastFailureAt = undefined;
        return { ok: true, image, cached: false };
      } catch (err) {
        lastFailureAt = now();
        log("error", "proof: capture failed", {
          error: err instanceof Error ? err.message.split("\n")[0] : "unknown",
        });
        return { ok: false, reason: "failed", retryAfterSeconds: Math.ceil(cooldownMs / 1000) };
      } finally {
        running = false;
      }
    },
  };
}
