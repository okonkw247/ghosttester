import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { PRODUCTION_POLICY, type AddressPolicy, type ResolvedAddress } from "../safety/resolve.js";
import { ScanLock } from "../scan/lock.js";
import type { Runner } from "../scan/runner.js";
import { createApp, type AppDeps } from "../server.js";
import { isScanId, ScanStore } from "../store/scan-store.js";
import type { Report } from "../types.js";

const ORIGIN = "https://app.example.com";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

/** Real address rule, stubbed DNS. */
const policy: AddressPolicy = {
  ...PRODUCTION_POLICY,
  lookup: async (host) => {
    switch (host) {
      case "example.com":
      case "www.example.com":
        return [v4("93.184.216.34")];
      case "internal.test":
        return [v4("10.0.0.5")];
      case "mixed.example":
        return [v4("93.184.216.34"), v4("10.0.0.5")];
      case "metadata.example":
        return [v4("169.254.169.254")];
      default:
        throw new Error("ENOTFOUND");
    }
  },
};

const emptyReport = (scanId: string): Report => ({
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

interface Started {
  id: string;
  url: string;
  release: () => void;
}

function harness(
  overrides: {
    config?: Partial<AppDeps["config"]>;
    store?: ScanStore;
    /** "instant": finish and release immediately. "manual": the test finishes the scan. */
    mode?: "instant" | "manual";
    startThrows?: boolean;
  } = {},
) {
  const store = overrides.store ?? new ScanStore({ ttlMs: 60_000 });
  const lock = new ScanLock();
  const started: Started[] = [];
  const runner: Runner = {
    start: vi.fn((id, url, release) => {
      if (overrides.startThrows) throw new Error("boom secret detail");
      started.push({ id, url, release });
      if ((overrides.mode ?? "instant") === "instant") {
        store.complete(id, emptyReport(id));
        release();
      }
    }),
  };
  const config: AppDeps["config"] = {
    allowedOrigins: [ORIGIN],
    trustProxyHops: 1,
    scanRateLimitPerHour: 6,
    readRateLimitPerMinute: 240,
    ...overrides.config,
  };
  const app = createApp({ config, store, runner, lock, policy });
  return { app, store, lock, runner, started };
}

const postScan = (
  app: ReturnType<typeof createApp>,
  body: unknown = { url: "https://example.com", consent: true },
) =>
  request(app)
    .post("/api/scans")
    .set("Content-Type", "application/json")
    .send(JSON.stringify(body));

// ---------------------------------------------------------------------------------------------
describe("headers and health", () => {
  it("GET /healthz returns ok, with the commit when known", async () => {
    expect((await request(harness().app).get("/healthz")).body).toEqual({ ok: true });
    const withCommit = harness({ config: { commit: "5fff953" } });
    expect((await request(withCommit.app).get("/healthz")).body).toEqual({
      ok: true,
      commit: "5fff953",
    });
  });

  it("sets security headers, hides Express and defaults to no-store", async () => {
    const res = await request(harness().app).get("/healthz");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it.each([
    ["GET", "/"],
    ["GET", "/proof.jpg"],
    ["POST", "/proof.jpg"],
    ["GET", "/api"],
    ["GET", "/api/scans"],
    ["DELETE", "/api/scans/abc"],
    ["PUT", "/api/scans"],
  ])("%s %s is a JSON 404 and never starts a scan", async (method, path) => {
    const { app, runner } = harness();
    const res = await request(app)[method.toLowerCase() as "get" | "post" | "put" | "delete"](path);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
    expect(runner.start).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
describe("POST /api/scans: rejected inputs never reach the runner", () => {
  it.each([
    ["http://localhost", "blocked_target"],
    ["http://127.0.0.1", "blocked_target"],
    ["http://169.254.169.254", "blocked_target"],
    ["http://169.254.169.254/latest/meta-data/", "blocked_target"],
    ["http://[::1]", "blocked_target"],
    ["http://0x7f.1", "blocked_target"],
    ["http://2130706433", "blocked_target"],
    ["http://10.0.0.1", "blocked_target"],
    ["http://192.168.1.1", "blocked_target"],
    ["https://router.local", "blocked_target"],
    ["file:///etc/passwd", "invalid_url"],
    ["ftp://example.com", "invalid_url"],
    ["javascript:alert(1)", "invalid_url"],
    ["https://user:pw@example.com", "invalid_url"],
    ["https://example.com:8443", "invalid_url"],
    ["example.com", "invalid_url"],
    ["", "invalid_url"],
    ["https://example.com/" + "a".repeat(2100), "invalid_url"],
    ["https://example.com/" + "a".repeat(3900), "invalid_url"],
  ])("%j gives 400 %s", async (url, code) => {
    const { app, runner, lock, store } = harness();
    const res = await postScan(app, { url, consent: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(code);
    expect(typeof res.body.error.message).toBe("string");
    expect(runner.start).not.toHaveBeenCalled();
    expect(lock.isHeld()).toBe(false);
    expect(store.size()).toBe(0);
  });

  it("rejects a name that resolves to an internal address (DNS check)", async () => {
    for (const host of ["internal.test", "mixed.example", "metadata.example"]) {
      const { app, runner } = harness();
      const res = await postScan(app, { url: `https://${host}`, consent: true });
      expect(res.status, host).toBe(400);
      expect(res.body.error.code, host).toBe("blocked_target");
      expect(runner.start).not.toHaveBeenCalled();
    }
  });

  it("reports a name that does not resolve as unresolvable_host", async () => {
    const { app, runner } = harness();
    const res = await postScan(app, { url: "https://no-such-site.example", consent: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("unresolvable_host");
    expect(runner.start).not.toHaveBeenCalled();
  });
});

describe("POST /api/scans: consent and body", () => {
  it.each([
    ["missing", { url: "https://example.com" }],
    ["false", { url: "https://example.com", consent: false }],
    ["the string true", { url: "https://example.com", consent: "true" }],
    ["the number 1", { url: "https://example.com", consent: 1 }],
    ["null", { url: "https://example.com", consent: null }],
    ["missing along with the url", {}],
  ])("consent %s gives consent_required", async (_label, body) => {
    const { app, runner, lock } = harness();
    const res = await postScan(app, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("consent_required");
    expect(runner.start).not.toHaveBeenCalled();
    expect(lock.isHeld()).toBe(false);
  });

  it("consent is checked before the URL, so a blocked URL without consent says consent_required", async () => {
    const res = await postScan(harness().app, { url: "http://localhost" });
    expect(res.body.error.code).toBe("consent_required");
  });

  it.each([
    ["no url", { consent: true }],
    ["a number url", { url: 5, consent: true }],
    ["an object url", { url: { href: "https://example.com" }, consent: true }],
    ["an array url", { url: ["https://example.com"], consent: true }],
    ["a null url", { url: null, consent: true }],
  ])("%s gives invalid_url", async (_label, body) => {
    const res = await postScan(harness().app, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_url");
  });

  it.each([
    ["an unknown field", { url: "https://example.com", consent: true, extra: 1 }],
    ["an array body", []],
  ])("%s gives invalid_request", async (_label, body) => {
    const { app, runner } = harness();
    const res = await postScan(app, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_request");
    expect(runner.start).not.toHaveBeenCalled();
  });

  it("answers 415 to anything but application/json, so a cross-site form cannot start a scan", async () => {
    const { app, runner } = harness();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const res = await request(app)
        .post("/api/scans")
        .set("Content-Type", type)
        .send('{"url":"https://example.com","consent":true}');
      expect(res.status, type).toBe(415);
      expect(res.body.error.code).toBe("unsupported_media_type");
    }
    const none = await request(app).post("/api/scans");
    expect(none.status).toBe(415);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it("accepts application/json with a charset", async () => {
    const res = await request(harness().app)
      .post("/api/scans")
      .set("Content-Type", "application/json; charset=utf-8")
      .send(JSON.stringify({ url: "https://example.com", consent: true }));
    expect(res.status).toBe(202);
  });

  it("answers 400 invalid_request to malformed JSON and bare JSON values", async () => {
    const { app } = harness();
    for (const raw of ["{not json", "null", '"a string"', "42", "[1,"]) {
      const res = await request(app)
        .post("/api/scans")
        .set("Content-Type", "application/json")
        .send(raw);
      expect(res.status, JSON.stringify(raw)).toBe(400);
      expect(res.body.error.code, JSON.stringify(raw)).toBe("invalid_request");
    }
  });

  it("treats an empty JSON body as missing consent", async () => {
    const res = await request(harness().app)
      .post("/api/scans")
      .set("Content-Type", "application/json")
      .send("");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("consent_required");
  });

  it("accepts a URL of exactly the maximum length, so the body limit never rejects a legal URL", async () => {
    const base = "https://example.com/";
    const url = base + "a".repeat(2048 - base.length);
    expect(url).toHaveLength(2048);
    const res = await postScan(harness().app, { url, consent: true });
    expect(res.status).toBe(202);
  });

  it("answers 413 to a body over 4 KB", async () => {
    const { app, runner } = harness();
    const res = await postScan(app, {
      url: "https://example.com/" + "a".repeat(5000),
      consent: true,
    });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("invalid_request");
    expect(runner.start).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
describe("POST /api/scans: accepted scans", () => {
  it("answers 202 with an unguessable scanId and starts the runner with the normalised URL", async () => {
    const { app, runner, started, store } = harness({ mode: "manual" });
    const res = await postScan(app, { url: "  https://EXAMPLE.com/Path?q=1#frag ", consent: true });
    expect(res.status).toBe(202);
    expect(Object.keys(res.body)).toEqual(["scanId"]);
    expect(isScanId(res.body.scanId)).toBe(true);
    expect(runner.start).toHaveBeenCalledTimes(1);
    expect(started[0]).toMatchObject({ id: res.body.scanId, url: "https://example.com/Path?q=1" });
    expect(store.snapshot(res.body.scanId)?.status).toBe("running");
  });

  it("holds the lock until the runner releases it", async () => {
    const { app, lock, started } = harness({ mode: "manual" });
    await postScan(app);
    expect(lock.isHeld()).toBe(true);
    started[0]!.release();
    expect(lock.isHeld()).toBe(false);
  });

  it("answers 503 scanner_busy with Retry-After while a scan runs, then accepts again", async () => {
    const { app, runner, started } = harness({ mode: "manual" });
    expect((await postScan(app)).status).toBe(202);

    const busy = await postScan(app);
    expect(busy.status).toBe(503);
    expect(busy.body.error.code).toBe("scanner_busy");
    expect(Number(busy.headers["retry-after"])).toBeGreaterThan(0);
    expect(runner.start).toHaveBeenCalledTimes(1);

    started[0]!.release();
    expect((await postScan(app)).status).toBe(202);
    expect(runner.start).toHaveBeenCalledTimes(2);
  });

  it("validation errors win over busy, so the user can fix the URL while a scan runs", async () => {
    const { app, started } = harness({ mode: "manual" });
    await postScan(app);
    const res = await postScan(app, { url: "http://localhost", consent: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("blocked_target");
    started[0]!.release();
  });

  it("frees the lock and fails the record when the runner cannot start, without leaking details", async () => {
    const { app, lock, store } = harness({ startThrows: true });
    const res = await postScan(app);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(JSON.stringify(res.body)).not.toContain("secret detail");
    expect(lock.isHeld()).toBe(false);
    expect(store.size()).toBe(1); // the record exists but is failed, not left running
  });

  it("only POST /api/scans can start a scan", async () => {
    const { app, runner } = harness();
    await request(app).get("/api/scans?url=https://example.com").expect(404);
    await request(app).get("/api/scans/https%3A%2F%2Fexample.com").expect(404);
    await request(app).put("/api/scans").send({ url: "https://example.com", consent: true });
    expect(runner.start).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
describe("rate limits", () => {
  it("allows SCAN_RATE_LIMIT_PER_HOUR accepted scans, then 429 with Retry-After", async () => {
    const { app, runner } = harness({ config: { scanRateLimitPerHour: 2 } });
    expect((await postScan(app)).status).toBe(202);
    expect((await postScan(app)).status).toBe(202);
    const limited = await postScan(app);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    const retry = Number(limited.headers["retry-after"]);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    expect(runner.start).toHaveBeenCalledTimes(2);
  });

  it("does not count rejected requests against the hourly scan limit", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 2 } });
    for (let i = 0; i < 8; i++) {
      expect((await postScan(app, { url: "http://localhost", consent: true })).status).toBe(400);
    }
    expect((await postScan(app)).status).toBe(202);
    expect((await postScan(app)).status).toBe(202);
    expect((await postScan(app)).status).toBe(429);
  });

  it("does not count busy responses against the hourly scan limit", async () => {
    const { app, started } = harness({ mode: "manual", config: { scanRateLimitPerHour: 2 } });
    expect((await postScan(app)).status).toBe(202);
    for (let i = 0; i < 5; i++) expect((await postScan(app)).status).toBe(503);
    started[0]!.release();
    expect((await postScan(app)).status).toBe(202); // the second and last allowed scan
  });

  it("limits all POSTs per minute, valid or not (bounds DNS and validation work)", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1000 } });
    for (let i = 0; i < 30; i++) {
      expect((await postScan(app, { url: "http://localhost", consent: true })).status).toBe(400);
    }
    const limited = await postScan(app, { url: "http://localhost", consent: true });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("limits reads per minute, and counts 404s too", async () => {
    const { app } = harness({ config: { readRateLimitPerMinute: 10 } });
    for (let i = 0; i < 10; i++) {
      expect((await request(app).get(`/api/scans/${"a".repeat(22)}`)).status).toBe(404);
    }
    const limited = await request(app).get(`/api/scans/${"a".repeat(22)}`);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("does not limit /healthz", async () => {
    const { app } = harness({ config: { readRateLimitPerMinute: 10 } });
    for (let i = 0; i < 40; i++) expect((await request(app).get("/healthz")).status).toBe(200);
  });
});

describe("rate limits: which address counts as the client", () => {
  const withXff = (app: ReturnType<typeof createApp>, xff: string) =>
    request(app)
      .post("/api/scans")
      .set("Content-Type", "application/json")
      .set("X-Forwarded-For", xff)
      .send(JSON.stringify({ url: "https://example.com", consent: true }));

  it("with one trusted proxy, uses the entry that proxy added and ignores entries the client forged", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1, trustProxyHops: 1 } });
    expect((await withXff(app, "9.9.9.9, 203.0.113.7")).status).toBe(202);
    // Same real client (last entry), different forged first entry: same bucket.
    expect((await withXff(app, "8.8.8.8, 203.0.113.7")).status).toBe(429);
    expect((await withXff(app, "1.1.1.1, 2.2.2.2, 203.0.113.7")).status).toBe(429);
    // A different real client has its own bucket.
    expect((await withXff(app, "9.9.9.9, 203.0.113.8")).status).toBe(202);
  });

  it("with two trusted proxies, uses the second entry from the right", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1, trustProxyHops: 2 } });
    expect((await withXff(app, "forged, 198.51.100.1, 10.1.1.1")).status).toBe(202);
    expect((await withXff(app, "other, 198.51.100.1, 10.1.1.2")).status).toBe(429);
    expect((await withXff(app, "other, 198.51.100.2, 10.1.1.1")).status).toBe(202);
  });

  it("with zero trusted proxies, ignores X-Forwarded-For entirely", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1, trustProxyHops: 0 } });
    expect((await withXff(app, "203.0.113.1")).status).toBe(202);
    expect((await withXff(app, "203.0.113.2")).status).toBe(429);
  });

  it("groups IPv6 clients by /56 so rotating addresses does not dodge the limit", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1, trustProxyHops: 1 } });
    expect((await withXff(app, "2001:db8:aaaa:bb00::1")).status).toBe(202);
    expect((await withXff(app, "2001:db8:aaaa:bb00:ffff:ffff:ffff:2")).status).toBe(429);
    expect((await withXff(app, "2001:db8:aaaa:bbff::9")).status).toBe(429); // still the same /56
    expect((await withXff(app, "2001:db8:aaaa:cc00::1")).status).toBe(202); // a different /56
  });
});

// ---------------------------------------------------------------------------------------------
describe("GET /api/scans/:id", () => {
  it("returns the full snapshot of a running scan, without a report", async () => {
    const { app, store } = harness();
    const id = store.create();
    store.log(id, "info", "Opening https://example.com");
    store.setProgress(id, { percent: 15, phase: "visiting", pagesMax: 1 });
    const res = await request(app).get(`/api/scans/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({
      id,
      status: "running",
      progress: { percent: 15, phase: "visiting", pagesMax: 1 },
      log: [{ seq: 1, level: "info", message: "Opening https://example.com" }],
    });
    expect("report" in res.body).toBe(false);
    expect("error" in res.body).toBe(false);
  });

  it("returns the report when done and the error when failed", async () => {
    const { app, store } = harness();
    const done = store.create();
    store.complete(done, emptyReport(done));
    const failed = store.create();
    store.fail(failed, { code: "redirected_off_site", message: "The site redirected." });

    const d = await request(app).get(`/api/scans/${done}`);
    expect(d.body.status).toBe("done");
    expect(d.body.progress.percent).toBe(100);
    expect(d.body.report.scanId).toBe(done);

    const f = await request(app).get(`/api/scans/${failed}`);
    expect(f.body.status).toBe("failed");
    expect(f.body.error).toEqual({ code: "redirected_off_site", message: "The site redirected." });
    expect("report" in f.body).toBe(false);
  });

  it("includes latestScreenshotId once a screenshot exists", async () => {
    const { app, store } = harness();
    const id = store.create();
    const shot = store.addScreenshot(id, JPEG)!;
    expect((await request(app).get(`/api/scans/${id}`)).body.latestScreenshotId).toBe(shot);
  });

  it("returns 404 for unknown and malformed ids", async () => {
    const { app } = harness();
    for (const id of [
      "a".repeat(22),
      "abc",
      "a".repeat(21),
      "a".repeat(23),
      "..%2F..%2Fetc%2Fpasswd",
      "%00",
      "a".repeat(21) + "!",
      "a".repeat(200),
    ]) {
      const res = await request(app).get(`/api/scans/${id}`);
      expect(res.status, id).toBe(404);
      expect(res.body.error.code, id).toBe("not_found");
    }
  });

  it("returns 404 once the result has expired", async () => {
    let t = 1_000_000;
    const store = new ScanStore({ ttlMs: 30 * 60_000, now: () => t });
    const { app } = harness({ store });
    const id = store.create();
    store.complete(id, emptyReport(id));
    expect((await request(app).get(`/api/scans/${id}`)).status).toBe(200);
    t += 30 * 60_000;
    expect((await request(app).get(`/api/scans/${id}`)).status).toBe(404);
  });

  it("answers 500 with a generic message when the store fails", async () => {
    const store = new ScanStore({ ttlMs: 60_000 });
    vi.spyOn(store, "snapshot").mockImplementation(() => {
      throw new Error("secret internal detail");
    });
    const { app } = harness({ store });
    const res = await request(app).get(`/api/scans/${"a".repeat(22)}`);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(JSON.stringify(res.body)).not.toContain("secret internal detail");
  });
});

describe("GET /api/scans/:id/screenshots/:file", () => {
  it("serves the JPEG with safe headers", async () => {
    const { app, store } = harness();
    const id = store.create();
    const shot = store.addScreenshot(id, JPEG)!;
    const res = await request(app)
      .get(`/api/scans/${id}/screenshots/${shot}.jpg`)
      .responseType("blob");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("private, max-age=1800");
    expect(Buffer.from(res.body)).toEqual(JPEG);
  });

  it("returns 404 for the wrong extension, unknown ids, other scans and path tricks", async () => {
    const { app, store } = harness();
    const a = store.create();
    const b = store.create();
    const shot = store.addScreenshot(a, JPEG)!;
    const paths = [
      `/api/scans/${a}/screenshots/${shot}.png`,
      `/api/scans/${a}/screenshots/${shot}`,
      `/api/scans/${a}/screenshots/${shot}.jpg.exe`,
      `/api/scans/${a}/screenshots/${shot}.JPG`,
      `/api/scans/${a}/screenshots/unknownshot.jpg`,
      `/api/scans/${b}/screenshots/${shot}.jpg`,
      `/api/scans/${"x".repeat(22)}/screenshots/${shot}.jpg`,
      `/api/scans/${a}/screenshots/..%2F${shot}.jpg`,
      `/api/scans/${a}/screenshots/%2e%2e%2f%2e%2e%2fetc%2fpasswd.jpg`,
      `/api/scans/${a}/screenshots/.jpg`,
    ];
    for (const path of paths) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(404);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("origin guard and CORS", () => {
  it("allows a request with no Origin header (curl, server to server)", async () => {
    expect((await postScan(harness().app)).status).toBe(202);
  });

  it("echoes an allowed origin and exposes Retry-After", async () => {
    const { app } = harness();
    const res = await request(app)
      .post("/api/scans")
      .set("Origin", ORIGIN)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ url: "https://example.com", consent: true }));
    expect(res.status).toBe(202);
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-expose-headers"]).toBe("Retry-After");
    expect(res.headers["vary"]).toContain("Origin");
  });

  it("answers an allowed preflight with 204 and the allowed methods and headers", async () => {
    const res = await request(harness().app)
      .options("/api/scans")
      .set("Origin", ORIGIN)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-allow-methods"]).toBe("GET, POST, OPTIONS");
    expect(res.headers["access-control-allow-headers"]).toBe("Content-Type");
  });

  it.each([
    "https://evil.example",
    "http://app.example.com", // same host, different scheme
    "https://app.example.com:8443", // same host, different port
    "https://sub.app.example.com",
    "https://app.example.com.evil.example",
    "https://evilapp.example.com",
    "null",
    "*",
  ])("refuses the origin %j on POST with 403 and never starts a scan", async (origin) => {
    const { app, runner, lock, store } = harness();
    const res = await request(app)
      .post("/api/scans")
      .set("Origin", origin)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ url: "https://example.com", consent: true }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("origin_not_allowed");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(runner.start).not.toHaveBeenCalled();
    expect(lock.isHeld()).toBe(false);
    expect(store.size()).toBe(0);
  });

  it("refuses a disallowed origin on preflight and on reads", async () => {
    const { app, store } = harness();
    const pre = await request(app)
      .options("/api/scans")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "POST");
    expect(pre.status).toBe(403);
    expect(pre.headers["access-control-allow-origin"]).toBeUndefined();

    const id = store.create();
    const read = await request(app).get(`/api/scans/${id}`).set("Origin", "https://evil.example");
    expect(read.status).toBe(403);
  });

  it("refuses every Origin when the allowlist is empty (fail closed)", async () => {
    const { app } = harness({ config: { allowedOrigins: [] } });
    const res = await request(app)
      .post("/api/scans")
      .set("Origin", ORIGIN)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ url: "https://example.com", consent: true }));
    expect(res.status).toBe(403);
  });

  it("does not apply the origin guard to /healthz", async () => {
    const res = await request(harness().app).get("/healthz").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
  });

  it("does not spend rate-limit budget on refused origins", async () => {
    const { app } = harness({ config: { scanRateLimitPerHour: 1 } });
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post("/api/scans")
        .set("Origin", "https://evil.example")
        .set("Content-Type", "application/json")
        .send("{}");
    }
    expect((await postScan(app)).status).toBe(202);
  });
});

describe("GET /api/client-ip (temporary diagnostic)", () => {
  it("returns only the caller's own address, the hop setting and the raw header", async () => {
    const { app } = harness({ config: { trustProxyHops: 1 } });
    const res = await request(app)
      .get("/api/client-ip")
      .set("X-Forwarded-For", "9.9.9.9, 203.0.113.7");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ip: "203.0.113.7",
      hops: 1,
      forwardedFor: "9.9.9.9, 203.0.113.7",
    });
  });
});
