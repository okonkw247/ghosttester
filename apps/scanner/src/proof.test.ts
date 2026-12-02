import { describe, expect, it, vi } from "vitest";
import { createProofService, isAllowedProofRequest, PROOF_URL } from "./proof.js";

describe("PROOF_URL", () => {
  it("is the fixed example.com URL", () => {
    expect(PROOF_URL).toBe("https://example.com");
  });
});

describe("isAllowedProofRequest", () => {
  it.each([
    "https://example.com",
    "https://example.com/",
    "https://example.com/index.html?x=1",
    "https://www.example.com/",
    "https://EXAMPLE.com/",
    "https://example.com:443/",
  ])("allows %s", (url) => {
    expect(isAllowedProofRequest(url)).toBe(true);
  });

  it.each([
    "http://example.com/",
    "https://example.com.evil.test/",
    "https://evil.test/?u=example.com",
    "https://evil.test/example.com",
    "https://notexample.com/",
    "https://sub.example.com/",
    "https://example.com./",
    "https://user:pw@example.com/",
    "https://user@example.com/",
    "https://example.com:8443/",
    "https://example.com:80/",
    "http://localhost/",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "https://[::1]/",
    "file:///etc/passwd",
    "ftp://example.com/",
    "chrome://version",
    "data:text/html,hi",
    "not a url",
    "",
  ])("blocks %j", (url) => {
    expect(isAllowedProofRequest(url)).toBe(false);
  });
});

describe("createProofService", () => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

  function clock(start = 1_000_000) {
    let t = start;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  }

  it("captures once and serves the cache for 5 minutes", async () => {
    const capture = vi.fn(async () => image);
    const c = clock();
    const service = createProofService({ capture, now: c.now });

    const first = await service.get();
    c.advance(4 * 60 * 1000);
    const second = await service.get();

    expect(first).toMatchObject({ ok: true, cached: false });
    expect(second).toMatchObject({ ok: true, cached: true });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("captures again after the cache expires", async () => {
    const capture = vi.fn(async () => image);
    const c = clock();
    const service = createProofService({ capture, now: c.now });

    await service.get();
    c.advance(5 * 60 * 1000 + 1);
    const again = await service.get();

    expect(again).toMatchObject({ ok: true, cached: false });
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("calls capture with no arguments", async () => {
    const capture = vi.fn(async () => image);
    await createProofService({ capture }).get();
    expect(capture).toHaveBeenCalledWith();
  });

  it("runs one browser at a time and reports busy to the second caller", async () => {
    let release: (b: Buffer) => void = () => undefined;
    const capture = vi.fn(() => new Promise<Buffer>((resolve) => (release = resolve)));
    const service = createProofService({ capture });

    const first = service.get();
    const second = await service.get();
    release(image);

    expect(second).toMatchObject({ ok: false, reason: "busy" });
    expect(await first).toMatchObject({ ok: true });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("releases the lock after a failure", async () => {
    const capture = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(image);
    const c = clock();
    const service = createProofService({ capture, now: c.now, failureCooldownMs: 1000 });

    const failed = await service.get();
    c.advance(1001);
    const recovered = await service.get();

    expect(failed).toMatchObject({ ok: false, reason: "failed" });
    expect(recovered).toMatchObject({ ok: true });
  });

  it("does not relaunch the browser during the failure cooldown", async () => {
    const capture = vi.fn().mockRejectedValue(new Error("boom"));
    const c = clock();
    const service = createProofService({ capture, now: c.now, failureCooldownMs: 30_000 });

    await service.get();
    c.advance(10_000);
    const during = await service.get();

    expect(during).toMatchObject({ ok: false, reason: "failed" });
    expect(during.ok === false && during.retryAfterSeconds).toBe(20);
    expect(capture).toHaveBeenCalledTimes(1);
  });
});
