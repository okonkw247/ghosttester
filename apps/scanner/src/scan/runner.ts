import { log as writeLog } from "../logger.js";
import type { AddressPolicy } from "../safety/resolve.js";
import type { ScanStore } from "../store/scan-store.js";
import type { Report } from "../types.js";
import type { LogFn } from "./browser.js";
import { visitStartPage, type VisitDeps, type VisitResult } from "./visit.js";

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
  /** Replaceable in tests. Defaults to the real browser visit. */
  visit?: (input: string, deps: VisitDeps) => Promise<VisitResult>;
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
  const visit = deps.visit ?? visitStartPage;

  async function run(scanId: string, url: string): Promise<void> {
    const startedAt = now();
    const log: LogFn = (level, message) => store.log(scanId, level, message);

    store.log(scanId, "info", "The ghost is waking up");
    store.setProgress(scanId, { percent: 5, phase: "starting", pagesMax: 1 });

    store.setProgress(scanId, { percent: 15, phase: "visiting" });
    const result = await visit(url, { policy, log, timeoutMs: scanTimeoutMs, maxPages });

    if (!result.ok) {
      const code = USER_VISIBLE_CODES.has(result.code) ? result.code : "scanner_error";
      store.log(scanId, "warn", result.message);
      store.fail(scanId, { code, message: result.message });
      return;
    }

    store.setProgress(scanId, { percent: 70, phase: "finishing", pagesDone: 1 });
    const shotId = store.addScreenshot(scanId, result.screenshot);
    if (shotId === undefined) store.log(scanId, "warn", "Screenshot limit reached");
    if (result.status >= 400) {
      store.log(scanId, "warn", `The start page answered with status ${result.status}`);
    }

    const finishedAt = now();
    const report: Report = {
      scanId,
      targetUrl: url,
      startedAt: new Date(startedAt).toISOString(),
      durationMs: finishedAt - startedAt,
      completed: true,
      stopReason: "finished",
      pagesVisited: [result.finalUrl],
      stats: { pages: 1, clicks: 0, linksChecked: 0 },
      // Placeholder until task 7 adds the real score and fix prompts. Task 5 adds findings.
      score: {
        value: 100,
        label: "pending",
        formula: "",
        counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
      findings: [],
    };
    store.log(scanId, "info", "Scan complete");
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
