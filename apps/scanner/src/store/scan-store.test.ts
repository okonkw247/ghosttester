import { describe, expect, it } from "vitest";
import type { Report } from "../types.js";
import {
  isScanId,
  isShotId,
  MAX_LOG_LINES,
  MAX_MESSAGE_LENGTH,
  MAX_RECORDS,
  MAX_SCREENSHOTS,
  ScanStore,
} from "./scan-store.js";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const report = (scanId: string): Report => ({
  scanId,
  targetUrl: "https://example.com/",
  startedAt: "2026-12-02T00:00:00.000Z",
  durationMs: 1000,
  completed: true,
  stopReason: "finished",
  pagesVisited: ["https://example.com/"],
  stats: { pages: 1, clicks: 0, linksChecked: 0 },
  score: {
    value: 100,
    label: "pending",
    formula: "",
    counts: { critical: 0, high: 0, medium: 0, low: 0 },
  },
  findings: [],
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

describe("scan IDs", () => {
  it("are 128 bits of base64url, so unguessable", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const ids = new Set(Array.from({ length: 200 }, () => store.create()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toHaveLength(22);
      expect(isScanId(id)).toBe(true);
    }
  });

  it.each([
    "",
    "short",
    "a".repeat(21),
    "a".repeat(23),
    "../../etc/passwd",
    "a".repeat(21) + "/",
    "a".repeat(21) + "%",
  ])("isScanId rejects %j", (value) => {
    expect(isScanId(value)).toBe(false);
  });

  it("isShotId accepts what addScreenshot returns and rejects path tricks", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    expect(isShotId(store.addScreenshot(id, JPEG)!)).toBe(true);
    for (const bad of ["", "abc", "../x", "a".repeat(12), "a.b", "a".repeat(10) + "/"]) {
      expect(isShotId(bad)).toBe(false);
    }
  });
});

describe("snapshot", () => {
  it("starts as a running scan with zeroed progress and no report", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    expect(store.snapshot(id)).toEqual({
      id,
      status: "running",
      progress: { percent: 0, phase: "starting", pagesDone: 0, pagesMax: 0, findings: 0 },
      log: [],
    });
  });

  it("returns undefined for unknown ids", () => {
    expect(new ScanStore({ ttlMs: 1000 }).snapshot("x".repeat(22))).toBeUndefined();
  });

  it("carries the report only when done and the error only when failed", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const a = store.create();
    const b = store.create();
    store.complete(a, report(a));
    store.fail(b, { code: "load_failed", message: "Could not reach example.com." });
    const done = store.snapshot(a)!;
    const failed = store.snapshot(b)!;
    expect(done.status).toBe("done");
    expect(done.report?.scanId).toBe(a);
    expect(done.error).toBeUndefined();
    expect(failed.status).toBe("failed");
    expect(failed.error).toEqual({ code: "load_failed", message: "Could not reach example.com." });
    expect(failed.report).toBeUndefined();
  });

  it("returns copies, so callers cannot change stored state", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.log(id, "info", "hello");
    const snap = store.snapshot(id)!;
    snap.log[0]!.message = "tampered";
    snap.progress.percent = 77;
    expect(store.snapshot(id)!.log[0]!.message).toBe("hello");
    expect(store.snapshot(id)!.progress.percent).toBe(0);
  });
});

describe("log ring buffer", () => {
  it("keeps the latest 50 lines, oldest first, with continuing sequence numbers", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    for (let i = 1; i <= 120; i++) store.log(id, "info", `line ${i}`);
    const { log } = store.snapshot(id)!;
    expect(log).toHaveLength(MAX_LOG_LINES);
    expect(log[0]).toMatchObject({ seq: 71, message: "line 71" });
    expect(log.at(-1)).toMatchObject({ seq: 120, message: "line 120" });
    expect(log.map((l) => l.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 71 + i));
  });

  it("truncates long messages and replaces control characters", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.log(id, "warn", "a\u0000b\nc\u001b[31md\u0085e" + "x".repeat(1000));
    const { message } = store.snapshot(id)!.log[0]!;
    expect(message.length).toBe(MAX_MESSAGE_LENGTH);
    expect(message.startsWith("a b c [31md e")).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it("stamps each line with the injected clock", () => {
    const c = clock(Date.parse("2026-12-02T10:00:00.000Z"));
    const store = new ScanStore({ ttlMs: 1000, now: c.now });
    const id = store.create();
    store.log(id, "block", "Refused connection");
    expect(store.snapshot(id)!.log[0]).toMatchObject({
      level: "block",
      ts: "2026-12-02T10:00:00.000Z",
    });
  });

  it("ignores log lines for unknown or finished scans", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    store.log("x".repeat(22), "info", "nobody");
    const id = store.create();
    store.complete(id, report(id));
    store.log(id, "info", "too late");
    expect(store.snapshot(id)!.log).toEqual([]);
  });
});

describe("progress", () => {
  it("never decreases", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.setProgress(id, { percent: 40 });
    store.setProgress(id, { percent: 10 });
    store.setProgress(id, { percent: 40 });
    expect(store.snapshot(id)!.progress.percent).toBe(40);
    store.setProgress(id, { percent: 55 });
    expect(store.snapshot(id)!.progress.percent).toBe(55);
  });

  it("stays at 99 or below until the scan is done, and clamps bad values", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.setProgress(id, { percent: 100 });
    expect(store.snapshot(id)!.progress.percent).toBe(99);
    store.setProgress(id, { percent: 5000 });
    expect(store.snapshot(id)!.progress.percent).toBe(99);
    const other = store.create();
    store.setProgress(other, { percent: -20 });
    expect(store.snapshot(other)!.progress.percent).toBe(0);
    store.setProgress(other, { percent: 33.6 });
    expect(store.snapshot(other)!.progress.percent).toBe(34);
  });

  it("reaches 100 only through complete(), and a failed scan never shows 100", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const ok = store.create();
    const bad = store.create();
    store.setProgress(ok, { percent: 90 });
    store.setProgress(bad, { percent: 60 });
    store.complete(ok, report(ok));
    store.fail(bad, { code: "x", message: "y" });
    expect(store.snapshot(ok)!.progress.percent).toBe(100);
    expect(store.snapshot(bad)!.progress.percent).toBe(60);
  });

  it("updates the other fields freely and ignores updates after the scan ends", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.setProgress(id, { phase: "visiting", pagesDone: 2, pagesMax: 5, findings: 3 });
    expect(store.snapshot(id)!.progress).toMatchObject({
      phase: "visiting",
      pagesDone: 2,
      pagesMax: 5,
      findings: 3,
    });
    store.fail(id, { code: "x", message: "y" });
    store.setProgress(id, { percent: 80, phase: "finishing" });
    expect(store.snapshot(id)!.progress).toMatchObject({ percent: 0, phase: "visiting" });
  });

  it("cannot finish twice", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    store.complete(id, report(id));
    store.fail(id, { code: "x", message: "y" });
    expect(store.snapshot(id)!.status).toBe("done");
  });
});

describe("screenshots", () => {
  it("stores bytes, tracks the latest and serves them by id", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    const first = store.addScreenshot(id, Buffer.from("one"))!;
    const second = store.addScreenshot(id, Buffer.from("two"))!;
    expect(first).not.toBe(second);
    expect(store.snapshot(id)!.latestScreenshotId).toBe(second);
    expect(store.screenshot(id, first)?.toString()).toBe("one");
    expect(store.screenshot(id, second)?.toString()).toBe("two");
    expect(store.screenshot(id, "unknown0000")).toBeUndefined();
  });

  it("does not serve another scan's screenshot", () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const a = store.create();
    const b = store.create();
    const shot = store.addScreenshot(a, JPEG)!;
    expect(store.screenshot(b, shot)).toBeUndefined();
  });

  it(`stops accepting after ${MAX_SCREENSHOTS} and keeps the latest id valid`, () => {
    const store = new ScanStore({ ttlMs: 1000 });
    const id = store.create();
    let last: string | undefined;
    for (let i = 0; i < MAX_SCREENSHOTS; i++) last = store.addScreenshot(id, JPEG);
    expect(last).toBeDefined();
    expect(store.addScreenshot(id, JPEG)).toBeUndefined();
    expect(store.snapshot(id)!.latestScreenshotId).toBe(last);
    expect(store.screenshot(id, last!)).toBeDefined();
  });
});

describe("expiry", () => {
  it("removes a finished scan once the TTL has passed since it finished", () => {
    const c = clock();
    const store = new ScanStore({ ttlMs: 30 * 60_000, now: c.now });
    const id = store.create();
    c.advance(80_000); // the scan itself takes 80 s
    store.complete(id, report(id));
    c.advance(30 * 60_000 - 1);
    expect(store.snapshot(id)).toBeDefined();
    c.advance(1);
    expect(store.snapshot(id)).toBeUndefined();
    expect(store.screenshot(id, "anything000")).toBeUndefined();
  });

  it("also expires scans that never finished, counted from when they started", () => {
    const c = clock();
    const store = new ScanStore({ ttlMs: 60_000, now: c.now });
    const id = store.create();
    c.advance(60_000);
    expect(store.snapshot(id)).toBeUndefined();
  });

  it("sweep removes expired records and reports the count", () => {
    const c = clock();
    const store = new ScanStore({ ttlMs: 60_000, now: c.now });
    const a = store.create();
    store.complete(a, report(a));
    c.advance(30_000);
    const b = store.create();
    store.complete(b, report(b));
    c.advance(30_000); // a is 60 s old, b is 30 s old
    expect(store.sweep()).toBe(1);
    expect(store.size()).toBe(1);
    expect(store.has(b)).toBe(true);
  });

  it("the timer-based sweeper can be stopped", () => {
    const store = new ScanStore({ ttlMs: 60_000 });
    const stop = store.startSweeper(10_000);
    expect(typeof stop).toBe("function");
    stop();
  });
});

describe(`record cap of ${MAX_RECORDS}`, () => {
  it("evicts the oldest finished scan, never a running one", () => {
    const c = clock();
    const store = new ScanStore({ ttlMs: 60 * 60_000, now: c.now });
    const ids: string[] = [];
    for (let i = 0; i < MAX_RECORDS; i++) {
      const id = store.create();
      store.complete(id, report(id));
      ids.push(id);
      c.advance(1000);
    }
    expect(store.size()).toBe(MAX_RECORDS);
    const newest = store.create();
    expect(store.size()).toBe(MAX_RECORDS);
    expect(store.has(ids[0]!)).toBe(false);
    expect(store.has(ids[1]!)).toBe(true);
    expect(store.has(newest)).toBe(true);
  });

  it("keeps a running scan even when it is the oldest", () => {
    const c = clock();
    const store = new ScanStore({ ttlMs: 60 * 60_000, now: c.now });
    const running = store.create();
    c.advance(1000);
    const finished: string[] = [];
    for (let i = 0; i < MAX_RECORDS - 1; i++) {
      const id = store.create();
      store.complete(id, report(id));
      finished.push(id);
      c.advance(1000);
    }
    store.create();
    expect(store.has(running)).toBe(true);
    expect(store.has(finished[0]!)).toBe(false);
    expect(store.size()).toBe(MAX_RECORDS);
  });
});
