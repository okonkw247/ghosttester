import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createScan, formatWait, getScan, messageFor, screenshotUrl } from "./api";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

afterEach(() => vi.unstubAllGlobals());

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error("expected a rejection");
}

describe("createScan", () => {
  it("posts the url with consent true and returns the scan id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(202, { scanId: "abcDEF123_-xyz" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createScan("https://example.com")).resolves.toEqual({ scanId: "abcDEF123_-xyz" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/scans$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ url: "https://example.com", consent: true });
  });

  it("rejects a scan id that could escape the path", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(202, { scanId: "../admin" })));
    expect((await failure(createScan("https://example.com"))).code).toBe("unknown");
  });

  it.each([
    ["invalid_url", 400],
    ["blocked_target", 400],
    ["unresolvable_host", 400],
    ["consent_required", 400],
    ["origin_not_allowed", 403],
  ])("maps %s to a friendly message", async (code, status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json(status, { error: { code, message: "raw" } })),
    );
    const err = await failure(createScan("https://example.com"));
    expect(err.code).toBe(code);
    expect(err.message).not.toBe("raw");
    expect(err.message.length).toBeGreaterThan(20);
  });

  it("scanner_busy includes the wait time from Retry-After", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          json(503, { error: { code: "scanner_busy", message: "x" } }, { "Retry-After": "40" }),
        ),
    );
    const err = await failure(createScan("https://example.com"));
    expect(err.code).toBe("scanner_busy");
    expect(err.retryAfterSeconds).toBe(40);
    expect(err.message).toContain("40 seconds");
  });

  it("rate_limited includes the wait in minutes", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          json(429, { error: { code: "rate_limited", message: "x" } }, { "Retry-After": "1800" }),
        ),
    );
    expect((await failure(createScan("https://example.com"))).message).toContain("30 minutes");
  });

  it("still gives a message when Retry-After is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json(503, { error: { code: "scanner_busy", message: "x" } })),
    );
    expect((await failure(createScan("https://example.com"))).message).toContain(
      "Try again in a minute",
    );
  });

  it("explains a non-JSON 403 from the network edge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>Forbidden</html>", { status: 403 })),
    );
    const err = await failure(createScan("http://2130706433"));
    expect(err.code).toBe("blocked_by_edge");
    expect(err.message).not.toContain("<html>");
  });

  it("maps a network failure and a timeout", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    expect((await failure(createScan("https://example.com"))).code).toBe("network");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("t", "TimeoutError")));
    expect((await failure(createScan("https://example.com"))).code).toBe("timeout");
  });

  it("waits at least 60 s before giving up", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(202, { scanId: "abcDEF123_-xyz" })));
    await createScan("https://example.com");
    expect(spy.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(60_000);
    spy.mockRestore();
  });
});

describe("getScan", () => {
  it("returns not_found for 404 and for an id that is not a scan id, without a request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json(404, { error: { code: "not_found", message: "" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getScan("abcDEF123_-xyz")).toEqual({ kind: "not_found" });
    fetchMock.mockClear();
    expect(await getScan("../etc")).toEqual({ kind: "not_found" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a 200 that is not a snapshot as a failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(200, { hello: "world" })));
    expect((await failure(getScan("abcDEF123_-xyz"))).code).toBe("unknown");
  });

  it("treats 429 and 5xx as failures, not as not-found", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json(429, { error: { code: "rate_limited", message: "" } })),
    );
    expect((await failure(getScan("abcDEF123_-xyz"))).code).toBe("rate_limited");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad gateway", { status: 502 })));
    expect((await failure(getScan("abcDEF123_-xyz"))).code).toBe("unknown");
  });
});

describe("helpers", () => {
  it("formats waits", () => {
    expect(formatWait(1)).toBe("1 seconds");
    expect(formatWait(45)).toBe("45 seconds");
    expect(formatWait(120)).toBe("2 minutes");
  });

  it("builds screenshot urls with encoded parts", () => {
    expect(screenshotUrl("a/b", "c d")).toMatch(/\/api\/scans\/a%2Fb\/screenshots\/c%20d\.jpg$/);
  });

  it("has a message for every API error code", () => {
    for (const code of [
      "consent_required",
      "invalid_url",
      "blocked_target",
      "unresolvable_host",
      "invalid_request",
      "origin_not_allowed",
      "unsupported_media_type",
      "rate_limited",
      "scanner_busy",
    ]) {
      expect(messageFor(code, "server text")).not.toBe("server text");
    }
  });
});
