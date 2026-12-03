import { describe, expect, it, vi } from "vitest";
import { ScanStore } from "../store/scan-store.js";
import { ScanLock } from "./lock.js";
import { createRunner } from "./runner.js";
import type { VisitDeps, VisitResult } from "./visit.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const policy = { isPublicAddress: () => true };

function setup(visit: (input: string, deps: VisitDeps) => Promise<VisitResult>) {
  const store = new ScanStore({ ttlMs: 60_000 });
  const lock = new ScanLock();
  const runner = createRunner({ store, policy, scanTimeoutMs: 5000, maxPages: 2, visit });
  const id = store.create();
  const release = lock.tryAcquire()!;
  return { store, lock, runner, id, release };
}

/** Wait until the lock is free, which means the runner has finished. */
async function untilReleased(lock: ScanLock): Promise<void> {
  await vi.waitFor(() => expect(lock.isHeld()).toBe(false));
}

describe("createRunner: success", () => {
  it("finishes with a report, a screenshot, log lines and 100 percent", async () => {
    const { store, lock, runner, id, release } = setup(async (_input, deps) => {
      deps.log("info", "Opening https://example.com");
      return {
        ok: true,
        finalUrl: "https://example.com/",
        status: 200,
        title: "Example",
        screenshot: JPEG,
      };
    });
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);

    const snap = store.snapshot(id)!;
    expect(snap.status).toBe("done");
    expect(snap.progress.percent).toBe(100);
    expect(snap.latestScreenshotId).toBeDefined();
    expect(store.screenshot(id, snap.latestScreenshotId!)).toEqual(JPEG);
    expect(snap.report).toMatchObject({
      scanId: id,
      targetUrl: "https://example.com/",
      completed: true,
      stopReason: "finished",
      pagesVisited: ["https://example.com/"],
      stats: { pages: 1, clicks: 0, linksChecked: 0 },
      findings: [],
    });
    const messages = snap.log.map((l) => l.message);
    expect(messages[0]).toBe("The ghost is waking up");
    expect(messages).toContain("Opening https://example.com");
    expect(messages.at(-1)).toBe("Scan complete");
  });

  it("passes the policy, the log function and the deadline to the visit", async () => {
    const visit = vi.fn(async (): Promise<VisitResult> => ({
      ok: true,
      finalUrl: "https://example.com/",
      status: 200,
      title: "",
      screenshot: JPEG,
    }));
    const { lock, runner, id, release } = setup(visit);
    runner.start(id, "https://example.com/", release);
    await untilReleased(lock);
    expect(visit).toHaveBeenCalledWith(
      "https://example.com/",
      expect.objectContaining({
        policy,
        timeoutMs: 5000,
        maxPages: 2,
        log: expect.any(Function),
      }),
    );
  });

  it("logs a warning when the start page answers with an error status", async () => {
    const { store, lock, runner, id, release } = setup(async () => ({
      ok: true,
      finalUrl: "https://example.com/missing",
      status: 404,
      title: "Not found",
      screenshot: JPEG,
    }));
    runner.start(id, "https://example.com/missing", release);
    await untilReleased(lock);
    expect(store.snapshot(id)!.log.some((l) => /status 404/.test(l.message))).toBe(true);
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
    let finish: (r: VisitResult) => void = () => undefined;
    const { lock, runner, id, release } = setup(
      () => new Promise<VisitResult>((resolve) => (finish = resolve)),
    );
    runner.start(id, "https://example.com/", release);
    await new Promise((r) => setTimeout(r, 20));
    expect(lock.isHeld()).toBe(true);
    finish({ ok: false, code: "load_failed", message: "x" });
    await untilReleased(lock);
  });
});
