import { countBySeverity } from "../report/findings.js";
import { log as writeLog } from "../logger.js";
import type { AddressPolicy } from "../safety/resolve.js";
import type { ScanStore } from "../store/scan-store.js";
import type { Report } from "../types.js";
import type { LogFn } from "./browser.js";
import { scanSite, type ScanSiteDeps, type ScanSiteResult } from "./scan-site.js";

export interface Runner {
  /**
   * Start a scan in the background. The caller has already validated the URL, checked consent and
   * taken the scan lock. `release` MUST be called exactly when the scan is over, and the runner
   * guarantees that it is, whatever the outcome.
   */
  start(scanId: string, url: string, release: () => void): void;
}

export interface RunnerDeps {
  store: ScanStore;
  /** Production passes PRODUCTION_POLICY. Tests pass their own. There is no env switch. */
  policy: AddressPolicy;
  scanTimeoutMs: number;
  /** Most pages one scan may open. */
  maxPages: number;
  now?: () => number;
  /** Replaceable in tests. Defaults to the real browser scan. */
  scan?: (input: string, deps: ScanSiteDeps) => Promise<ScanSiteResult>;
}

/** Failure codes the API shows to the user. Anything else becomes a generic scanner_error. */
const USER_VISIBLE_CODES = new Set([
  "invalid_url",
  "blocked_target",
  "redirected_off_site",
  "load_failed",
  "timeout",
]);

export function createRunner(deps: RunnerDeps): Runner {
  const { store, policy, scanTimeoutMs, maxPages } = deps;
  const now = deps.now ?? Date.now;
  const scan = deps.scan ?? scanSite;

  async function run(scanId: string, url: string): Promise<void> {
    const startedAt = now();
    const log: LogFn = (level, message) => store.log(scanId, level, message);

    store.log(scanId, "info", "The ghost is waking up");
    store.setProgress(scanId, { percent: 5, phase: "starting", pagesMax: maxPages });

    const result = await scan(url, {
      policy,
      log,
      timeoutMs: scanTimeoutMs,
      maxPages,
      saveScreenshot: (image) => {
        const id = store.addScreenshot(scanId, image);
        if (id === undefined) log("warn", "Screenshot limit reached");
        return id;
      },
      onProgress: (update) => store.setProgress(scanId, update),
    });

    if (!result.ok) {
      const code = USER_VISIBLE_CODES.has(result.code) ? result.code : "scanner_error";
      store.log(scanId, "warn", result.message);
      store.fail(scanId, { code, message: result.message });
      return;
    }

    const counts = countBySeverity(result.findings);
    const total = result.findings.length;
    if (result.stopReason === "timeout") {
      log("warn", "The scan ran out of time, so this report is partial");
    }
    log(
      "info",
      total === 0 ? "No problems found" : `Found ${total} problem${total === 1 ? "" : "s"}`,
    );

    const report: Report = {
      scanId,
      targetUrl: url,
      startedAt: new Date(startedAt).toISOString(),
      durationMs: result.durationMs,
      completed: result.completed,
      stopReason: result.stopReason,
      pagesVisited: result.pagesVisited,
      stats: { pages: result.pagesVisited.length, clicks: 0, linksChecked: result.linksChecked },
      // The score and the fix prompts arrive in task 7. Until then the score is marked as pending.
      score: { value: 0, label: "pending", formula: "", counts },
      findings: result.findings,
    };
    log("info", "Scan complete");
    store.complete(scanId, report);
  }

  return {
    start(scanId, url, release) {
      void run(scanId, url)
        .catch((err: unknown) => {
          // Never show internals to the user, and never leave the scan "running".
          writeLog("error", "scan crashed", {
            scanId,
            error: err instanceof Error ? err.message.split("\n")[0] : "unknown",
          });
          store.fail(scanId, {
            code: "scanner_error",
            message: "The scan could not be completed. Please try again.",
          });
        })
        .finally(release);
    },
  };
}
