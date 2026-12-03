/**
 * Memory discipline for the 512 MB host (real Chromium).
 *
 * Chromium is what fills the instance, so these rules are enforced in the only code that can open a browser:
 *   - one browser at a time,
 *   - one page at a time,
 *   - every page closed after use,
 *   - a page limit per scan.
 * And one rule that must never be traded for memory: images and other resources keep loading, so a
 * missing image is still visible to the detectors added in task 5.
 *
 * Needs Chromium: `npx playwright install chromium`.
 */
import { chromium } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BrowserBusyError,
  launchContained,
  PageBusyError,
  PageLimitError,
  type ContainedBrowser,
  type LogLevel,
} from "../src/scan/browser.js";
import { startEgressProxy, type EgressProxy } from "../src/safety/egress-proxy.js";
import { type AddressPolicy } from "../src/safety/resolve.js";
import { startFixture, type Fixture } from "./fixtures/site.js";

let fx: Fixture;
let proxy: EgressProxy;
let logs: Array<{ level: LogLevel; message: string }>;
const opened: ContainedBrowser[] = [];

beforeAll(async () => {
  fx = await startFixture();
  const policy: AddressPolicy = {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    allowedPorts: [fx.portA, fx.portB],
  };
  proxy = await startEgressProxy({ policy });
});
afterAll(async () => {
  await proxy.close();
  await fx.close();
});
beforeEach(() => {
  logs = [];
  fx.hitsA.clear();
  fx.hitsB.clear();
});
afterEach(async () => {
  // A test that fails must not leave a browser behind, or every later test would be refused.
  while (opened.length > 0) await opened.pop()!.close();
  vi.restoreAllMocks();
});

const log = (level: LogLevel, message: string): void => {
  logs.push({ level, message });
};
const startUrl = () => new URL(`http://127.0.0.1:${fx.portA}/`);
const url = (path: string) => `http://127.0.0.1:${fx.portA}${path}`;

async function launch(maxPages: number): Promise<ContainedBrowser> {
  const browser = await launchContained({
    proxyUrl: proxy.url,
    startUrl: startUrl(),
    maxPages,
    log,
  });
  opened.push(browser);
  return browser;
}

// ---------------------------------------------------------------------------------------------
describe("one browser at a time", () => {
  it("refuses a second browser while one is running", async () => {
    await launch(1);
    await expect(
      launchContained({ proxyUrl: proxy.url, startUrl: startUrl(), maxPages: 1, log }),
    ).rejects.toBeInstanceOf(BrowserBusyError);
  });

  it("refuses two browsers requested at the same moment", async () => {
    const results = await Promise.allSettled([
      launchContained({ proxyUrl: proxy.url, startUrl: startUrl(), maxPages: 1, log }),
      launchContained({ proxyUrl: proxy.url, startUrl: startUrl(), maxPages: 1, log }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BrowserBusyError);
    for (const r of fulfilled) await (r as PromiseFulfilledResult<ContainedBrowser>).value.close();
  });

  it("accepts a new browser once the previous one is closed", async () => {
    const first = await launch(1);
    await first.close();
    opened.length = 0;
    const second = await launch(1);
    expect(await second.withPage(async (p) => (await p.goto(url("/about")))?.status())).toBe(200);
  });

  it("close() is idempotent, can be called from two places at once, and frees the slot once", async () => {
    const browser = await launch(1);
    await Promise.all([browser.close(), browser.close()]);
    await browser.close();
    opened.length = 0;
    const next = await launch(1);
    expect(next.pagesOpened()).toBe(0);
  });

  it("frees the slot when the browser fails to launch", async () => {
    vi.spyOn(chromium, "launch").mockRejectedValueOnce(new Error("no browser here"));
    await expect(
      launchContained({ proxyUrl: proxy.url, startUrl: startUrl(), maxPages: 1, log }),
    ).rejects.toThrow("no browser here");
    const ok = await launch(1);
    expect(ok.pagesOpened()).toBe(0);
  });

  it("rejects a page limit that is not a whole number of at least 1", async () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      await expect(
        launchContained({ proxyUrl: proxy.url, startUrl: startUrl(), maxPages: bad, log }),
      ).rejects.toBeInstanceOf(RangeError);
    }
    // None of those attempts may have taken the browser slot.
    expect((await launch(1)).pagesOpened()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("one page at a time, closed after use", () => {
  it("opens no page until one is asked for", async () => {
    const browser = await launch(2);
    expect(browser.pagesOpened()).toBe(0);
  });

  it("refuses a second page while one is open, and the first page is unharmed", async () => {
    const browser = await launch(3);
    const result = await browser.withPage(async (page) => {
      await page.goto(url("/about"));
      await expect(browser.withPage(async () => "never")).rejects.toBeInstanceOf(PageBusyError);
      return page.title();
    });
    expect(result).toBe("Fixture");
    expect(browser.pagesOpened()).toBe(1); // the refused attempt did not count
  });

  it("refuses two pages requested at the same moment", async () => {
    const browser = await launch(3);
    const [a, b] = await Promise.allSettled([
      browser.withPage(async (p) => (await p.goto(url("/about")))?.status()),
      browser.withPage(async (p) => (await p.goto(url("/about")))?.status()),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["fulfilled", "rejected"]);
    const rejected = [a, b].find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(PageBusyError);
  });

  it("closes the page after use, so its memory is freed before the next one opens", async () => {
    const browser = await launch(2);
    let seen: import("playwright").Page | undefined;
    await browser.withPage(async (page) => {
      seen = page;
      await page.goto(url("/about"));
      expect(page.isClosed()).toBe(false);
    });
    expect(seen!.isClosed()).toBe(true);
    expect(seen!.context().pages()).toHaveLength(0);
  });

  it("closes the page even when the work throws, and passes the error on", async () => {
    const browser = await launch(2);
    let seen: import("playwright").Page | undefined;
    await expect(
      browser.withPage(async (page) => {
        seen = page;
        throw new Error("the scan step failed");
      }),
    ).rejects.toThrow("the scan step failed");
    expect(seen!.isClosed()).toBe(true);
    // And the slot is free again for the next page.
    await expect(browser.withPage(async (p) => p.isClosed())).resolves.toBe(false);
  });

  it("never has more than one page open across a sequence of pages", async () => {
    const browser = await launch(3);
    const counts: number[] = [];
    for (const path of ["/", "/about", "/images"]) {
      await browser.withPage(async (page) => {
        await page.goto(url(path));
        counts.push(page.context().pages().length);
      });
    }
    expect(counts).toEqual([1, 1, 1]);
  });

  it("closes a popup instead of treating it as a page, and does not count it", async () => {
    const browser = await launch(2);
    await browser.withPage(async (page) => {
      await page.goto(url("/popup"));
      await page.waitForTimeout(400);
      expect(page.context().pages()).toHaveLength(1);
    });
    expect(logs.map((l) => l.message)).toContain("Closed a popup window");
    expect(browser.pagesOpened()).toBe(1);
  });

  it("refuses new pages after close()", async () => {
    const browser = await launch(2);
    await browser.close();
    opened.length = 0;
    await expect(browser.withPage(async () => 1)).rejects.toThrow(/closed/i);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the page limit", () => {
  it("allows exactly maxPages pages, then refuses with PageLimitError", async () => {
    const browser = await launch(2);
    await browser.withPage(async (p) => p.goto(url("/")));
    await browser.withPage(async (p) => p.goto(url("/about")));
    expect(browser.pagesOpened()).toBe(2);
    const refused = browser.withPage(async (p) => p.goto(url("/images")));
    await expect(refused).rejects.toBeInstanceOf(PageLimitError);
    await expect(refused).rejects.toMatchObject({ limit: 2 });
    expect(browser.pagesOpened()).toBe(2);
    expect(fx.countA("/images")).toBe(0); // the refused page never loaded anything
  });

  it("counts a page whose work failed, so errors cannot be used to open extra pages", async () => {
    const browser = await launch(2);
    await browser
      .withPage(async () => {
        throw new Error("boom");
      })
      .catch(() => undefined);
    await browser.withPage(async (p) => p.goto(url("/")));
    await expect(browser.withPage(async (p) => p.goto(url("/about")))).rejects.toBeInstanceOf(
      PageLimitError,
    );
  });

  it("a limit of 1 allows the start page only", async () => {
    const browser = await launch(1);
    await browser.withPage(async (p) => p.goto(url("/")));
    await expect(browser.withPage(async (p) => p.goto(url("/about")))).rejects.toBeInstanceOf(
      PageLimitError,
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("nothing is hidden to save memory", () => {
  it("still loads images, and a missing image is still requested and still broken", async () => {
    const browser = await launch(1);
    const requests: Array<{ path: string; status: number | undefined }> = [];
    const result = await browser.withPage(async (page) => {
      page.on("response", (res) =>
        requests.push({ path: new URL(res.url()).pathname, status: res.status() }),
      );
      await page.goto(url("/images"), { waitUntil: "load" });
      // Runs inside the page. A string keeps DOM types out of this Node-only project.
      return page.evaluate<Array<{ id: string; complete: boolean; naturalWidth: number }>>(
        `[...document.images].map((img) => ({ id: img.id, complete: img.complete, naturalWidth: img.naturalWidth }))`,
      );
    });

    // Both images were really requested from the server.
    expect(fx.countA("/pixel")).toBe(1);
    expect(fx.countA("/missing.png")).toBe(1);
    expect(requests).toContainEqual({ path: "/pixel", status: 200 });
    expect(requests).toContainEqual({ path: "/missing.png", status: 404 });
    // The good one rendered, the missing one is a broken image.
    expect(result).toContainEqual({ id: "ok", complete: true, naturalWidth: 1 });
    expect(result).toContainEqual({ id: "gone", complete: true, naturalWidth: 0 });
  });

  it("launches Chromium without any flag that would switch off images, scripts or site isolation", async () => {
    const { CONTAINMENT_LAUNCH_ARGS } = await import("../src/scan/browser.js");
    const joined = CONTAINMENT_LAUNCH_ARGS.join(" ");
    for (const forbidden of [
      "imagesEnabled",
      "blink-settings",
      "disable-images",
      "disable-javascript",
      "disable-site-isolation",
      "disable-web-security",
      "renderer-process-limit",
      "single-process",
      "in-process-gpu",
      "no-sandbox",
      "disable-setuid-sandbox",
      "ignore-certificate-errors",
      "allow-running-insecure-content",
      "proxy-bypass-list",
      "no-proxy-server",
    ]) {
      expect(joined, `launch args contain ${forbidden}`).not.toContain(forbidden);
    }
  });
});
