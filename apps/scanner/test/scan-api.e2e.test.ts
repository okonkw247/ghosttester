/**
 * The whole scanner end to end (task 3.6): real Express app, real store, lock and runner, real Chromium
 * and the local fixture. Requests go over real HTTP, the way the web app will call them.
 *
 * Production policy = real address rules and real DNS. Test policy = loopback allowed, names mapped to the fixture.
 * Needs Chromium: `npx playwright install chromium`.
 */
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PRODUCTION_POLICY,
  type AddressPolicy,
  type ResolvedAddress,
} from "../src/safety/resolve.js";
import { ScanLock } from "../src/scan/lock.js";
import { createRunner } from "../src/scan/runner.js";
import { createApp } from "../src/server.js";
import { ScanStore } from "../src/store/scan-store.js";
import type { ScanSnapshot } from "../src/types.js";
import { startFixture, type Fixture } from "./fixtures/site.js";
import { startStaticServer, type StaticServer } from "./helpers/static-server.js";
import { join } from "node:path";

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });
const ORIGIN = "https://app.example.com";

let fx: Fixture;
beforeAll(async () => {
  fx = await startFixture();
});
afterAll(async () => {
  await fx.close();
});
beforeEach(() => {
  fx.hitsA.clear();
  fx.hitsB.clear();
});

function testPolicy(): AddressPolicy {
  return {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    allowedPorts: [fx.portA, fx.portB],
    lookup: async (host) => {
      switch (host) {
        case "site.test":
        case "other.test":
          return [v4("127.0.0.1")];
        case "internal.test":
          return [v4("10.0.0.5")];
        default:
          throw new Error("ENOTFOUND");
      }
    },
  };
}

interface Running {
  base: string;
  store: ScanStore;
  lock: ScanLock;
  close: () => Promise<void>;
}

async function startScanner(policy: AddressPolicy, scanTimeoutMs = 20_000): Promise<Running> {
  const store = new ScanStore({ ttlMs: 60_000 });
  const lock = new ScanLock();
  const runner = createRunner({ store, policy, scanTimeoutMs, maxPages: 2 });
  const app = createApp({
    config: {
      allowedOrigins: [ORIGIN],
      trustProxyHops: 0,
      scanRateLimitPerHour: 100,
      readRateLimitPerMinute: 1000,
    },
    store,
    runner,
    lock,
    policy,
  });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    store,
    lock,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The scan id from a 202 answer. Fails the test loudly if it is missing. */
function scanIdOf(res: { body: { scanId?: string } }): string {
  const id = res.body.scanId;
  if (typeof id !== "string") throw new Error(`expected a scanId, got ${JSON.stringify(res.body)}`);
  return id;
}

/** The error from a non-2xx answer. Fails the test loudly if it is missing. */
function errorOf(res: { body: { error?: { code: string; message: string } } }) {
  const error = res.body.error;
  if (!error) throw new Error(`expected an error, got ${JSON.stringify(res.body)}`);
  return error;
}

/** What POST /api/scans can answer: a scan id, or an error. */
interface PostBody {
  scanId?: string;
  error?: { code: string; message: string };
}

async function post(base: string, body: unknown) {
  const res = await fetch(`${base}/api/scans`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: (await res.json()) as PostBody,
  };
}

/** Poll like the web app will: GET the snapshot until the scan is no longer running. */
async function pollUntilFinished(
  base: string,
  id: string,
  timeoutMs = 30_000,
): Promise<ScanSnapshot> {
  const deadline = Date.now() + timeoutMs;
  const seenPercents: number[] = [];
  for (;;) {
    const res = await fetch(`${base}/api/scans/${id}`);
    expect(res.status).toBe(200);
    const snap = (await res.json()) as ScanSnapshot;
    seenPercents.push(snap.progress.percent);
    expect(seenPercents).toEqual([...seenPercents].sort((a, b) => a - b)); // never goes backwards
    if (snap.status !== "running") return snap;
    if (Date.now() > deadline) throw new Error("scan did not finish in time");
    await new Promise((r) => setTimeout(r, 200));
  }
}

const site = (path = "/") => `http://site.test:${fx.portA}${path}`;

// ---------------------------------------------------------------------------------------------
describe("a successful scan, over HTTP", () => {
  let s: Running;
  beforeAll(async () => {
    s = await startScanner(testPolicy());
  });
  afterAll(async () => {
    await s.close();
  });

  it("accepts, polls to done, and serves a real screenshot", async () => {
    const accepted = await post(s.base, { url: site("/"), consent: true });
    expect(accepted.status).toBe(202);
    const id = scanIdOf(accepted);
    expect(id).toHaveLength(22);

    const snap = await pollUntilFinished(s.base, id);
    expect(snap.status).toBe("done");
    expect(snap.progress.percent).toBe(100);
    expect(snap.report).toMatchObject({
      scanId: id,
      completed: true,
      stopReason: "finished",
      // The fixture home page links to /about, so the scan visits it and checks that one link.
      stats: { pages: 2, clicks: 0, linksChecked: 1 },
    });
    expect(snap.report?.pagesVisited).toEqual([site("/"), site("/about")]);
    expect(snap.report?.findings).toEqual([]);
    expect(snap.report?.score).toMatchObject({
      value: 100,
      label: "Spotless",
      counts: { critical: 0, high: 0, medium: 0, low: 0 },
    });
    expect(snap.log.map((l) => l.message)).toEqual(
      expect.arrayContaining(["The ghost is waking up", "Scan complete"]),
    );
    expect(snap.latestScreenshotId).toBeDefined();

    const img = await fetch(`${s.base}/api/scans/${id}/screenshots/${snap.latestScreenshotId}.jpg`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    const bytes = Buffer.from(await img.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it("frees the lock after the scan, so the next one is accepted", async () => {
    const first = await post(s.base, { url: site("/about"), consent: true });
    expect(first.status).toBe(202);
    await pollUntilFinished(s.base, scanIdOf(first));
    expect(s.lock.isHeld()).toBe(false);
    const second = await post(s.base, { url: site("/about"), consent: true });
    expect(second.status).toBe(202);
    await pollUntilFinished(s.base, scanIdOf(second));
  });

  it("answers 503 scanner_busy to a second scan while the first runs, then accepts it", async () => {
    const first = await post(s.base, { url: site("/"), consent: true });
    expect(first.status).toBe(202);
    const busy = await post(s.base, { url: site("/about"), consent: true });
    expect(busy.status).toBe(503);
    expect(errorOf(busy).code).toBe("scanner_busy");
    expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
    await pollUntilFinished(s.base, scanIdOf(first));
    const after = await post(s.base, { url: site("/about"), consent: true });
    expect(after.status).toBe(202);
    await pollUntilFinished(s.base, scanIdOf(after));
  });

  it("answers CORS for the allowed origin and refuses another", async () => {
    const ok = await fetch(`${s.base}/api/scans/${"a".repeat(22)}`, {
      headers: { Origin: ORIGIN },
    });
    expect(ok.status).toBe(404);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const bad = await fetch(`${s.base}/api/scans/${"a".repeat(22)}`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(bad.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
describe("scans that must fail safely", () => {
  let s: Running;
  beforeAll(async () => {
    s = await startScanner(testPolicy());
  });
  afterAll(async () => {
    await s.close();
  });

  it("a redirect to another site ends as failed/redirected_off_site and never touches that site", async () => {
    const accepted = await post(s.base, { url: site("/redirect-other-site"), consent: true });
    expect(accepted.status).toBe(202);
    const snap = await pollUntilFinished(s.base, scanIdOf(accepted));
    expect(snap.status).toBe("failed");
    expect(snap.error?.code).toBe("redirected_off_site");
    expect(snap.error?.message).toContain("other.test");
    expect(snap.report).toBeUndefined();
    expect(snap.progress.percent).toBeLessThan(100);
    expect(fx.totalB()).toBe(0);
    expect(s.lock.isHeld()).toBe(false);
  });

  it("a page that sends the browser to another site by script fails the same way", async () => {
    const accepted = await post(s.base, { url: site("/client-redirect"), consent: true });
    const snap = await pollUntilFinished(s.base, scanIdOf(accepted));
    expect(snap.status).toBe("failed");
    expect(snap.error?.code).toBe("redirected_off_site");
    expect(fx.totalB()).toBe(0);
  });

  it("a host that does not resolve is rejected up front, before any scan exists", async () => {
    const before = s.store.size();
    const res = await post(s.base, { url: `http://nosuch.test:${fx.portA}/`, consent: true });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe("unresolvable_host");
    expect(s.store.size()).toBe(before);
  });

  it("a name that resolves to an internal address is rejected up front", async () => {
    const before = s.store.size();
    const res = await post(s.base, { url: `http://internal.test:${fx.portA}/`, consent: true });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe("blocked_target");
    expect(s.store.size()).toBe(before);
  });

  it("a download is cancelled and reported as failed, not hung", async () => {
    const accepted = await post(s.base, { url: site("/download"), consent: true });
    const snap = await pollUntilFinished(s.base, scanIdOf(accepted));
    expect(snap.status).toBe("failed");
    expect(snap.log.some((l) => l.message.includes("Cancelled a file download"))).toBe(true);
    expect(s.lock.isHeld()).toBe(false);
  });

  it("dialogs do not hang the scan", async () => {
    const accepted = await post(s.base, { url: site("/dialog"), consent: true });
    const snap = await pollUntilFinished(s.base, scanIdOf(accepted));
    expect(snap.status).toBe("done");
    expect(snap.log.some((l) => l.message.includes("Dismissed a dialog"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the scan deadline", () => {
  it("a site that never answers fails with timeout, releases the lock and leaves nothing running", async () => {
    const s = await startScanner(testPolicy(), 2000);
    try {
      const started = Date.now();
      const accepted = await post(s.base, { url: site("/hang"), consent: true });
      expect(accepted.status).toBe(202);
      const snap = await pollUntilFinished(s.base, scanIdOf(accepted), 15_000);
      const elapsed = Date.now() - started;
      expect(snap.status).toBe("failed");
      expect(snap.error?.code).toBe("timeout");
      expect(elapsed).toBeLessThan(8000); // the 2 s deadline plus cleanup, nowhere near the 8 s hop limit x2
      expect(s.lock.isHeld()).toBe(false);
      // The next scan works, so nothing was left holding the lock or a browser.
      const next = await post(s.base, { url: site("/about"), consent: true });
      expect(next.status).toBe(202);
      const done = await pollUntilFinished(s.base, scanIdOf(next));
      expect(done.status).toBe("done");
    } finally {
      await s.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("PRODUCTION policy over HTTP: nothing internal is reachable", () => {
  let s: Running;
  beforeAll(async () => {
    // Real address rules and real DNS. Only the port list is widened, so the fixture's port is not what blocks us.
    s = await startScanner({ ...PRODUCTION_POLICY, allowedPorts: [fx.portA, fx.portB] });
  });
  afterAll(async () => {
    await s.close();
  });

  it.each([
    `http://127.0.0.1:PORT/`,
    `http://localhost:PORT/`,
    `http://[::1]:PORT/`,
    `http://0x7f.1:PORT/`,
    `http://2130706433:PORT/`,
    `http://[::ffff:127.0.0.1]:PORT/`,
    `http://169.254.169.254:PORT/latest/meta-data/`,
    `http://10.0.0.1:PORT/`,
    `http://192.168.1.1:PORT/`,
  ])("POST %s is refused with blocked_target and the fixture is never hit", async (template) => {
    const url = template.replace("PORT", String(fx.portA));
    const res = await post(s.base, { url, consent: true });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe("blocked_target");
    expect(fx.countA("/")).toBe(0);
    expect(s.store.size()).toBe(0);
    expect(s.lock.isHeld()).toBe(false);
  });

  it.each([
    ["file:///etc/passwd", "invalid_url"],
    ["ftp://example.com/", "invalid_url"],
    ["https://user:pw@example.com/", "invalid_url"],
    ["https://example.com:8443/", "invalid_url"],
  ])("POST %s is refused with %s", async (url, code) => {
    const res = await post(s.base, { url, consent: true });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe(code);
  });

  it("refuses a scan without consent even for a harmless URL", async () => {
    const res = await post(s.base, { url: "https://example.com/" });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe("consent_required");
  });
});

// ---------------------------------------------------------------------------------------------
describe("scanning the demo site over HTTP, the way the web app will", () => {
  let demo: StaticServer;
  let s: Running;
  beforeAll(async () => {
    demo = await startStaticServer(join(import.meta.dirname, "..", "..", "demo"));
    s = await startScanner({
      isPublicAddress: (ip) => ip === "127.0.0.1",
      allowedPorts: [demo.port, 80, 443],
    });
  });
  afterAll(async () => {
    await s.close();
    await demo.close();
  });

  // TEMP-VIDEO: bug 1 (pricing-old.html) is fixed for the demo video, so five findings. Six when it is restored.
  it("polls to done and returns the five remaining planted findings, most severe first, each with a screenshot that can be fetched", async () => {
    const accepted = await post(s.base, { url: `${demo.origin}/`, consent: true });
    expect(accepted.status).toBe(202);
    const snap = await pollUntilFinished(s.base, scanIdOf(accepted), 60_000);

    expect(snap.status).toBe("done");
    expect(snap.progress.percent).toBe(100);
    expect(snap.progress.findings).toBe(5);
    const report = snap.report!;
    expect(report).toMatchObject({
      completed: true,
      stopReason: "finished",
      stats: { pages: 2, clicks: 0, linksChecked: 5 },
    });
    expect(report.pagesVisited.map((u) => new URL(u).pathname)).toEqual(["/", "/features.html"]);
    expect(report.score.counts).toEqual({ critical: 0, high: 2, medium: 3, low: 0 });
    expect(report.findings.map((f) => f.severity)).toEqual([
      "high",
      "high",
      "medium",
      "medium",
      "medium",
    ]);
    expect(report.findings.map((f) => f.kind).sort()).toEqual([
      "broken_link",
      "console_error",
      "failed_request",
      "failed_request",
      "page_error",
    ]);

    // Every screenshot the findings refer to can be fetched as a real JPEG.
    const ids = new Set(report.findings.map((f) => f.screenshotId));
    expect(ids.size).toBe(2);
    for (const id of ids) {
      const img = await fetch(`${s.base}/api/scans/${scanIdOf(accepted)}/screenshots/${id}.jpg`);
      expect(img.status, id).toBe(200);
      expect(img.headers.get("content-type")).toBe("image/jpeg");
      expect([...Buffer.from(await img.arrayBuffer()).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    }
    expect(snap.log.map((l) => l.message)).toEqual(
      expect.arrayContaining(["Checking 5 links", "Found 5 problems", "Scan complete"]),
    );
  });

  it("shows live progress while it runs: pages, then the link check, never going backwards", async () => {
    const accepted = await post(s.base, { url: `${demo.origin}/`, consent: true });
    const seen = new Set<string>();
    const percents: number[] = [];
    const deadline = Date.now() + 60_000;
    for (;;) {
      const snap = (await (
        await fetch(`${s.base}/api/scans/${scanIdOf(accepted)}`)
      ).json()) as ScanSnapshot;
      seen.add(snap.progress.phase);
      percents.push(snap.progress.percent);
      if (snap.status !== "running" || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBe(100);
    expect(seen.has("visiting") || seen.has("starting")).toBe(true);
  });
});
