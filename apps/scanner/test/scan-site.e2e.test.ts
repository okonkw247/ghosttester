/**
 * Behaviour of scanSite beyond the demo (real Chromium, real egress guard, local fixture):
 * partial results on a timeout, a start page that fails, links that look like actions, and the link cap.
 *
 * Needs Chromium: `npx playwright install chromium`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { scanSite, type ScanSiteResult, type ScanSiteSuccess } from "../src/scan/scan-site.js";
import type { AddressPolicy, ResolvedAddress } from "../src/safety/resolve.js";
import { startFixture, type Fixture } from "./fixtures/site.js";

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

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
  fx.methodsB.length = 0;
});

function policy(): AddressPolicy {
  return {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    allowedPorts: [fx.portA, fx.portB],
    lookup: async (host) => {
      if (host === "site.test" || host === "other.test") return [v4("127.0.0.1")];
      throw new Error("ENOTFOUND");
    },
  };
}

async function scan(path: string, maxPages = 2, timeoutMs = 60_000) {
  const logs: string[] = [];
  const shots: Buffer[] = [];
  const result: ScanSiteResult = await scanSite(`http://site.test:${fx.portA}${path}`, {
    policy: policy(),
    log: (_l, m) => logs.push(m),
    timeoutMs,
    maxPages,
    saveScreenshot: (image) => {
      shots.push(image);
      return `shot${String(shots.length).padStart(7, "0")}`;
    },
    onProgress: () => undefined,
  });
  return { result, logs, shots };
}

function succeeded(result: ScanSiteResult): ScanSiteSuccess {
  if (!result.ok) throw new Error(`scan failed: ${result.code}: ${result.message}`);
  return result;
}

describe("a start page that fails", () => {
  it("is a critical page_load_failed finding with its own screenshot, and the scan stops there", async () => {
    const { result, logs, shots } = await scan("/broken-start");
    const r = succeeded(result);
    expect(r.stopReason).toBe("start_page_failed");
    expect(r.completed).toBe(false);
    expect(r.startPage.status).toBe(503);
    expect(r.pagesVisited).toHaveLength(1);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      kind: "page_load_failed",
      severity: "critical",
      error: { status: 503 },
    });
    expect(r.findings[0]?.screenshotId).toBe("shot0000001");
    expect(shots).toHaveLength(1);
    expect(logs).toContain("The start page answers 503, so the scan stops here");
  });

  it("does not follow the page's links or check any link", async () => {
    await scan("/broken-start");
    expect(fx.countA("/about")).toBe(0);
  });

  it("a start page that works is not flagged", async () => {
    const r = succeeded((await scan("/about")).result);
    expect(r.stopReason).toBe("finished");
    expect(r.findings).toEqual([]);
  });
});

describe("a scan cut short by the time limit", () => {
  it("keeps the findings it already has and says the report is partial", async () => {
    // The start page has a console error and links to a page that never answers. The deadline falls while that page loads.
    const { result } = await scan("/with-error", 2, 3_500);
    const r = succeeded(result);
    expect(r.stopReason).toBe("timeout");
    expect(r.completed).toBe(false);
    expect(r.pagesVisited).toHaveLength(1);
    expect(r.findings.map((f) => f.title)).toEqual(["Console error: fixture: planted error"]);
  });

  it("returns before the browser or the guard is left running, and the next scan works", async () => {
    const started = Date.now();
    const first = succeeded((await scan("/with-error", 2, 3_500)).result);
    expect(first.stopReason).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(12_000);
    const next = succeeded((await scan("/about")).result);
    expect(next.stopReason).toBe("finished");
  });

  it("is a plain failure, not a report, when the very first page never answers", async () => {
    const { result } = await scan("/hang", 2, 2_500);
    expect(result).toMatchObject({ ok: false, code: "timeout" });
  });

  it("a finished scan is complete", async () => {
    const r = succeeded((await scan("/about")).result);
    expect(r).toMatchObject({ stopReason: "finished", completed: true });
  });
});

describe("links that look like actions", () => {
  it("never requests or visits /logout, /account/delete/12 or /checkout, not even to check them", async () => {
    const { result, logs } = await scan("/action-links", 5);
    const r = succeeded(result);
    expect(fx.countA("/logout")).toBe(0);
    expect(fx.countA("/account/delete/12")).toBe(0);
    expect(fx.countA("/checkout")).toBe(0);
    expect(logs).toContain(
      "Did not check 3 link(s) that look like actions, such as log out or delete",
    );
    // The ordinary page was still visited and checked, once, although it is linked twice.
    expect(r.pagesVisited.map((u) => new URL(u).pathname)).toEqual(["/action-links", "/about"]);
    expect(fx.countA("/about")).toBeGreaterThan(0);
  });

  it("treats a link that differs only by a tracking parameter as the same page", async () => {
    const { result } = await scan("/action-links", 5);
    const r = succeeded(result);
    expect(r.pagesVisited).toHaveLength(2);
  });
});

describe("limits", () => {
  it("checks at most 100 links, and says how many it left out", async () => {
    const { result, logs } = await scan("/many-links", 1);
    const r = succeeded(result);
    expect(r.linksChecked).toBeLessThanOrEqual(100);
    // The links over the cap are counted, so a rescan never calls an earlier broken link "banished" on their word.
    expect(r.linksNotChecked).toBeGreaterThan(0);
    expect(logs).toContain("Checking 100 links");
    expect(
      logs.some((l) => /Checking the first 100 links only, \d+ more were not checked/.test(l)),
    ).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("never opens more pages than the limit", async () => {
    const r = succeeded((await scan("/action-links", 1)).result);
    expect(r.pagesVisited).toHaveLength(1);
  });
});

describe("a site that sends the ghost somewhere else", () => {
  it("fails the whole scan when the start page redirects off-site, and never contacts the other site", async () => {
    const { result } = await scan("/redirect-other-site");
    expect(result).toMatchObject({ ok: false, code: "redirected_off_site" });
    expect(fx.totalB()).toBe(0);
  });

  it("fails when the start page's script navigates off-site", async () => {
    const { result } = await scan("/client-redirect");
    expect(result).toMatchObject({ ok: false, code: "redirected_off_site" });
    expect(fx.totalB()).toBe(0);
  });

  it("a linked page that redirects off-site is skipped, never loaded in the browser, and the scan still finishes", async () => {
    const { result, logs } = await scan("/offsite-links", 3);
    const r = succeeded(result);
    expect(r.stopReason).toBe("finished");
    expect(r.pagesVisited.map((u) => new URL(u).pathname)).toEqual(["/offsite-links", "/about"]);
    expect(logs.some((l) => /Skipped \/redirect-other-site/.test(l))).toBe(true);
    // The link check does look at the link, as it does for every link (requirement 5). That is one HEAD to the
    // other site. The browser never went there, so no page was loaded from it and nothing but HEAD was sent.
    expect(fx.methodsB.length).toBeGreaterThan(0);
    expect(new Set(fx.methodsB)).toEqual(new Set(["HEAD"]));
  });
});
