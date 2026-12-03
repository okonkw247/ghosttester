import { describe, expect, it, vi } from "vitest";
import { buildFindings, type Candidate } from "../report/findings.js";
import { MAX_SCREENSHOTS, ScanStore } from "../store/scan-store.js";
import { ScanLock } from "./lock.js";
import { createRunner } from "./runner.js";
import type { ScanSiteDeps, ScanSiteResult, ScanSiteSuccess } from "./scan-site.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const policy = { isPublicAddress: () => true };

const candidate = (
  over: Partial<Candidate> & Pick<Candidate, "kind" | "severity" | "key">,
): Candidate => ({
  pageUrl: "https://example.com/",
  screenshotId: "shot00000aa",
  message: "boom",
  ...over,
});

const success = (over: Partial<ScanSiteSuccess> = {}): ScanSiteSuccess => ({
  ok: true,
  stopReason: "finished",
  completed: true,
  startPage: { finalUrl: "https://example.com/", status: 200, title: "Example" },
  pagesVisited: ["https://example.com/"],
  findings: [],
  linksChecked: 0,
  linksNotChecked: 0,
  durationMs: 1234,
  ...over,
});

type Scan = (input: string, deps: ScanSiteDeps) => Promise<ScanSiteResult>;

function setup(scan: Scan) {
  const store = new ScanStore({ ttlMs: 60_000 });
  const lock = new ScanLock();
  const runner = createRunner({ store, policy, scanTimeoutMs: 5000, maxPages: 2, scan });
  const id = store.create();
  const release = lock.tryAcquire()!;
  return { store, lock, runner, id, release };
}

/** Wait until the lock is free, which means the runner has finished. */
async function untilReleased(lock: ScanLock): Promise<void> {
  await vi.waitFor(() => expect(lock.isHeld()).toBe(false));
}

describe("createRunner: a finished scan", () => {
  it("builds the report from the scan's result and finishes at 100 percent", async () => {
    const findings = buildFindings([
      candidate({ kind: "page_error", severity: "high", key: "a" }),
      candidate({ kind: "console_error", severity: "medium", key: "b" }),
      candidate({ kind: "console_error", severity: "medium", key: "c" }),
    ]);
    const { store, lock, runner, id, release } = setup(async () =>
      success({
        findings,
        pagesVisited: ["https://example.com/", "https://example.com/features.html"],
        linksChecked: 7,
        linksNotChecked: 3,
      }),
    );
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);

    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("done");
    expect(snap.progress.percent).toBe(100);
    expect(snap.report).toMatchObject({
      scanId: id,
      targetUrl: "https://example.com/",
      completed: true,
      stopReason: "finished",
      durationMs: 1234,
      pagesVisited: ["https://example.com/", "https://example.com/features.html"],
      stats: { pages: 2, clicks: 0, linksChecked: 7, linksNotChecked: 3 },
    });
    expect(snap.report?.findings).toEqual(findings);
    expect(snap.report?.score.counts).toEqual({ critical: 0, high: 1, medium: 2, low: 0 });
  });

  it("puts the score, its label and the formula in the report", async () => {
    const findings = buildFindings([
      candidate({ kind: "page_error", severity: "high", key: "a" }),
      candidate({ kind: "console_error", severity: "medium", key: "b" }),
      candidate({ kind: "console_error", severity: "medium", key: "c" }),
    ]);
    const { store, lock, runner, id, release } = setup(async () => success({ findings }));
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    // one high and two medium: 100 - (10 + 8) = 82
    expect(store.snapshot(id)!.report?.score).toMatchObject({
      value: 82,
      label: "A few spooks",
      formula: expect.stringContaining("20 x critical"),
      counts: { critical: 0, high: 1, medium: 2, low: 0 },
    });
  });

  it("logs how many problems were found, and when there were none", async () => {
    const some = setup(async () =>
      success({
        findings: buildFindings([candidate({ kind: "page_error", severity: "high", key: "a" })]),
      }),
    );
    some.runner.start(some.id, "https://example.com/", some.release);
    await untilReleased(some.lock);
    expect(some.store.snapshot(some.id)!.log.map((l) => l.message)).toContain("Found 1 problem");

    const none = setup(async () => success());
    none.runner.start(none.id, "https://example.com/", none.release);
    await untilReleased(none.lock);
    expect(none.store.snapshot(none.id)!.log.map((l) => l.message)).toContain("No problems found");
  });

  it("passes the policy, the deadline, the page limit and working callbacks to the scan", async () => {
    const scan = vi.fn<Scan>(async () => success());
    const { lock, runner, id, release } = setup(scan);
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    expect(scan).toHaveBeenCalledWith(
      "https://example.com/",
      expect.objectContaining({
        policy,
        timeoutMs: 5000,
        maxPages: 2,
        log: expect.any(Function),
        saveScreenshot: expect.any(Function),
        onProgress: expect.any(Function),
      }),
    );
  });

  it("stores screenshots the scan saves, and shows the latest one", async () => {
    let first: string | undefined;
    let second: string | undefined;
    const { store, lock, runner, id, release } = setup(async (_url, deps) => {
      first = deps.saveScreenshot(Buffer.from("one"));
      second = deps.saveScreenshot(Buffer.from("two"));
      return success();
    });
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    expect(store.screenshot(id, first!)?.toString()).toBe("one");
    expect(store.snapshot(id)!.latestScreenshotId).toBe(second);
  });

  it("hands back undefined and warns once the screenshot cap is reached", async () => {
    let lastResult: string | undefined = "unset";
    const { store, lock, runner, id, release } = setup(async (_url, deps) => {
      for (let i = 0; i < MAX_SCREENSHOTS + 1; i++) lastResult = deps.saveScreenshot(JPEG);
      return success();
    });
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    expect(lastResult).toBeUndefined();
    expect(store.snapshot(id)!.log.some((l) => l.message === "Screenshot limit reached")).toBe(
      true,
    );
  });

  it("feeds the scan's progress and log lines to the store, and percent never goes down", async () => {
    const { store, lock, runner, id, release } = setup(async (_url, deps) => {
      deps.onProgress({ percent: 40, phase: "visiting", pagesDone: 1, pagesMax: 2 });
      deps.onProgress({ percent: 20, phase: "checking_links" }); // an estimate that fell
      deps.onProgress({ percent: 70, findings: 3 });
      deps.log("info", "Loaded /features.html (status 200)");
      return success();
    });
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    const snap = store.snapshot(id)!;
    expect(snap.progress).toMatchObject({
      percent: 100,
      phase: "checking_links",
      findings: 3,
      pagesDone: 1,
      pagesMax: 2,
    });
    expect(snap.log.map((l) => l.message)).toContain("Loaded /features.html (status 200)");
  });
});

describe("createRunner: partial and early results", () => {
  it("a timeout keeps what was found, says the report is partial and is not marked complete", async () => {
    const findings = buildFindings([
      candidate({ kind: "console_error", severity: "medium", key: "a" }),
    ]);
    const { store, lock, runner, id, release } = setup(async () =>
      success({ stopReason: "timeout", completed: false, findings }),
    );
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("done");
    expect(snap.report).toMatchObject({ completed: false, stopReason: "timeout" });
    expect(snap.report?.findings).toHaveLength(1);
    expect(snap.log.map((l) => l.message)).toContain(
      "The scan ran out of time, so this report is partial",
    );
  });

  it("a start page that fails is a finished scan with a critical finding, not a failed scan", async () => {
    const findings = buildFindings([
      candidate({ kind: "page_load_failed", severity: "critical", key: "p", status: 503 }),
    ]);
    const { store, lock, runner, id, release } = setup(async () =>
      success({ stopReason: "start_page_failed", completed: false, findings }),
    );
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("done");
    expect(snap.report).toMatchObject({ stopReason: "start_page_failed" });
    expect(snap.report?.score.counts.critical).toBe(1);
  });
});

describe("createRunner: failures", () => {
  it.each([
    "blocked_target",
    "redirected_off_site",
    "load_failed",
    "timeout",
    "invalid_url",
  ] as const)("reports %s to the user and releases the lock", async (code) => {
    const { store, lock, runner, id, release } = setup(async () => ({
      ok: false,
      code,
      message: `message for ${code}`,
    }));
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("failed");
    expect(snap.error).toEqual({ code, message: `message for ${code}` });
    expect(snap.progress.percent).toBeLessThan(100);
    expect(snap.report).toBeUndefined();
  });

  it("turns an unexpected exception into a generic scanner_error without leaking internals", async () => {
    const { store, lock, runner, id, release } = setup(async () => {
      throw new Error("ECONNRESET secret internal path /srv/app/x.js");
    });
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("failed");
    expect(snap.error?.code).toBe("scanner_error");
    expect(JSON.stringify(snap)).not.toContain("secret internal path");
  });

  it("maps an unknown failure code to scanner_error", async () => {
    const { store, lock, runner, id, release } = setup(async () => ({
      ok: false,
      code: "something_new" as never,
      message: "odd",
    }));
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    expect(store.snapshot(id)!.error?.code).toBe("scanner_error");
  });

  it("keeps the lock while running and frees it only after the scan ends", async () => {
    let finish: (r: ScanSiteResult) => void = () => undefined;
    const { lock, runner, id, release } = setup(
      () => new Promise<ScanSiteResult>((resolve) => (finish = resolve)),
    );
    runner.start(id, "https://example.com/", release);
    await new Promise((r) => setTimeout(r, 20));
    expect(lock.isHeld()).toBe(true);
    finish({ ok: false, code: "load_failed", message: "x" });
    await untilReleased(lock);
  });
});
