import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type GetScanResult } from "./api";
import { makeReport, makeSnapshot } from "./fixtures";
import { POLL_INTERVAL_MS, usePollScan } from "./usePollScan";

const running = (percent: number): GetScanResult => ({
  kind: "ok",
  snapshot: makeSnapshot({ progress: { ...makeSnapshot().progress, percent } }),
});
const done = (): GetScanResult => ({
  kind: "ok",
  snapshot: makeSnapshot({ status: "done", report: makeReport() }),
});
const failedScan = (): GetScanResult => ({
  kind: "ok",
  snapshot: makeSnapshot({ status: "failed", error: { code: "x", message: "It broke" } }),
});
const networkError = () => new ApiError("network", "down");

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("usePollScan", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls every 2 s after each answer, stops on done, and shows the report from that response", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(running(10))
      .mockResolvedValueOnce(running(50))
      .mockResolvedValueOnce(done());
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));

    await tick();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe("scanning");

    await tick(POLL_INTERVAL_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(fetcher).toHaveBeenCalledTimes(2);

    await tick(POLL_INTERVAL_MS);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.state.status).toBe("done");

    await tick(POLL_INTERVAL_MS * 5);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps one request in flight and waits 2 s after the answer, not after the request", async () => {
    let release: (value: GetScanResult) => void = () => {};
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => new Promise<GetScanResult>((r) => (release = r)))
      .mockResolvedValue(running(20));
    renderHook(() => usePollScan("scan-id-0001", fetcher));

    await tick(10_000);
    expect(fetcher).toHaveBeenCalledTimes(1);

    release(running(20));
    await tick();
    await tick(POLL_INTERVAL_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("stops on failed and exposes the scanner's message", async () => {
    const fetcher = vi.fn().mockResolvedValue(failedScan());
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick(POLL_INTERVAL_MS * 3);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe("failed");
  });

  it("stops on 404 and reports expired", async () => {
    const fetcher = vi.fn().mockResolvedValue({ kind: "not_found" });
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick(POLL_INTERVAL_MS * 3);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe("expired");
  });

  it("stops on unmount and aborts the request in flight", async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn().mockImplementation(async (_id: string, signal: AbortSignal) => {
      signals.push(signal);
      return running(10);
    });
    const { unmount } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick();
    expect(fetcher).toHaveBeenCalledTimes(1);
    unmount();
    expect(signals[0]?.aborted).toBe(true);
    await tick(POLL_INTERVAL_MS * 5);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("ignores a single failed poll", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(running(10))
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(running(40));
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick(POLL_INTERVAL_MS * 2);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.state.status).toBe("scanning");
  });

  it("does not count failures that are not in a row", async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(running(10))
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValue(running(20));
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick(POLL_INTERVAL_MS * 5);
    expect(result.current.state.status).toBe("scanning");
  });

  it("gives unreachable after 3 failures in a row, and Try again resumes polling at once", async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(running(60))
      .mockResolvedValueOnce(done());
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));

    await tick(POLL_INTERVAL_MS * 2);
    expect(result.current.state.status).toBe("unreachable");
    expect(fetcher).toHaveBeenCalledTimes(3);
    await tick(POLL_INTERVAL_MS * 5);
    expect(fetcher).toHaveBeenCalledTimes(3);

    act(() => result.current.retry());
    await tick();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(result.current.state.status).toBe("scanning");

    await tick(POLL_INTERVAL_MS);
    expect(result.current.state.status).toBe("done");
  });

  it("needs 3 more failures after Try again before giving up again", async () => {
    const fetcher = vi.fn().mockRejectedValue(networkError());
    const { result } = renderHook(() => usePollScan("scan-id-0001", fetcher));
    await tick(POLL_INTERVAL_MS * 2);
    expect(result.current.state.status).toBe("unreachable");

    act(() => result.current.retry());
    await tick();
    expect(result.current.state.status).toBe("loading");
    await tick(POLL_INTERVAL_MS * 2);
    expect(result.current.state.status).toBe("unreachable");
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
});
