/**
 * End-to-end safety tests with a real browser (task 2.6).
 *
 * "Production policy" means the real isPublicAddress and the real DNS lookup, so nothing on
 * 127.0.0.1 can be reached. "Test policy" permits 127.0.0.1 so the fixture can be scanned, while still
 * treating 10.0.0.5 as internal. Both are passed in through the factory. There is no env switch.
 *
 * Needs Chromium: `npx playwright install chromium`.
 */
import net from "node:net";
import { chromium } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { launchContained, type LogLevel } from "../src/scan/browser.js";
import { visitStartPage } from "../src/scan/visit.js";
import { GUARD_HEADER, startEgressProxy } from "../src/safety/egress-proxy.js";
import {
  PRODUCTION_POLICY,
  type AddressPolicy,
  type ResolvedAddress,
} from "../src/safety/resolve.js";
import { startFixture, type Fixture } from "./fixtures/site.js";

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

let fx: Fixture;
let logs: Array<{ level: LogLevel; message: string }>;
const lookupCounts = new Map<string, number>();

beforeAll(async () => {
  fx = await startFixture();
});
afterAll(async () => {
  await fx.close();
});
beforeEach(() => {
  logs = [];
  lookupCounts.clear();
  fx.hitsA.clear();
  fx.hitsB.clear();
});

const log = (level: LogLevel, message: string): void => {
  logs.push({ level, message });
};
const logText = (): string => logs.map((l) => l.message).join("\n");

/** Permits 127.0.0.1 only. Names map to fixture addresses, or to 10.0.0.5 which is never allowed. */
function testPolicy(): AddressPolicy {
  return {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    allowedPorts: [fx.portA, fx.portB],
    lookup: async (host) => {
      const n = (lookupCounts.get(host) ?? 0) + 1;
      lookupCounts.set(host, n);
      switch (host) {
        case "site.test":
        case "other.test":
          return [v4("127.0.0.1")];
        case "www.site.test":
        case "internal.test":
          return [v4("10.0.0.5")];
        case "rebind.test":
          // Lookup 1 is the redirect preflight, 2 is the page itself, 3 and later are subresources.
          return n <= 2 ? [v4("127.0.0.1")] : [v4("10.0.0.5")];
        default:
          throw new Error("ENOTFOUND");
      }
    },
  };
}

/** Real rules and real DNS, only the port list widened so the fixture's ports are not what stops us. */
function productionPolicyOnFixturePorts(): AddressPolicy {
  return { ...PRODUCTION_POLICY, allowedPorts: [fx.portA, fx.portB] };
}

const site = (path = "/") => `http://site.test:${fx.portA}${path}`;

// ---------------------------------------------------------------------------------------------
describe("production policy: a fixture on 127.0.0.1 is refused", () => {
  it("rejects http://127.0.0.1 before any browser starts", async () => {
    const result = await visitStartPage(`http://127.0.0.1:${fx.portA}/`, {
      policy: productionPolicyOnFixturePorts(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: false, code: "blocked_target" });
    expect(fx.countA("/")).toBe(0);
  });

  it.each(["localhost", "127.1", "2130706433", "0x7f.0.0.1", "[::1]", "[::ffff:127.0.0.1]"])(
    "rejects http://%s",
    async (host) => {
      const result = await visitStartPage(`http://${host}:${fx.portA}/`, {
        policy: productionPolicyOnFixturePorts(),
        log,
        maxPages: 2,
      });
      expect(result.ok).toBe(false);
      expect(fx.countA("/")).toBe(0);
    },
  );

  it("rejects non-http schemes and credentials without launching a browser", async () => {
    const policy = productionPolicyOnFixturePorts();
    for (const input of [
      "file:///etc/passwd",
      "ftp://example.com/",
      "javascript:alert(1)",
      `http://user:pw@site.test:${fx.portA}/`,
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      const result = await visitStartPage(input, { policy, log, maxPages: 2 });
      expect(result.ok, input).toBe(false);
    }
    expect(logs).toEqual([]); // nothing was opened, so nothing was logged
  });
});

// ---------------------------------------------------------------------------------------------
describe("browser to loopback: proves the <-loopback> setting works", () => {
  it("CONTROL: raw Chromium sends loopback traffic around a proxy", async () => {
    // This is why the guard config needs "<-loopback>". If Chromium ever stops doing this, the
    // control fails and tells us an assumption changed. (Playwright's own `proxy` option already adds
    // the override, so the control uses the raw Chromium flag.)
    const proxy = await startEgressProxy({ policy: productionPolicyOnFixturePorts() });
    const browser = await chromium.launch({ args: [`--proxy-server=${proxy.url}`] });
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${fx.portA}/`);
      expect(fx.countA("/")).toBe(1); // reached directly
      expect(proxy.stats().connections).toBe(0); // the proxy never saw it
    } finally {
      await browser.close();
      await proxy.close();
    }
  });

  it.each(["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "169.254.169.254", "10.0.0.1"])(
    "with the real launch config, the browser's request to %s goes through the guard and is refused",
    async (host) => {
      const events: string[] = [];
      const proxy = await startEgressProxy({
        policy: productionPolicyOnFixturePorts(),
        onEvent: (e) => events.push(e.type),
      });
      // The start URL is on the same host, so the same-site rule allows the navigation and ONLY the guard can stop it.
      const contained = await launchContained({
        proxyUrl: proxy.url,
        startUrl: new URL(`http://${host}:${fx.portA}/`),
        maxPages: 1,
        log,
      });
      try {
        const response = await contained.withPage((page) =>
          page.goto(`http://${host}:${fx.portA}/`, { timeout: 10_000 }).catch(() => null),
        );
        // Either the navigation failed outright, or Chromium shows the guard's own refusal page.
        if (response) {
          expect(response.headers()[GUARD_HEADER]).toBe("refused");
          expect(response.status()).toBe(403);
        }
        expect(fx.countA("/")).toBe(0);
        expect(events).toContain("blocked");
        expect(proxy.stats().blocked).toBeGreaterThan(0);
      } finally {
        await contained.close();
        await proxy.close();
      }
    },
  );
});

// ---------------------------------------------------------------------------------------------
describe("test policy: normal pages work, escapes are stopped", () => {
  it("loads a page through the guard and returns a JPEG screenshot", async () => {
    const result = await visitStartPage(site("/"), { policy: testPolicy(), log, maxPages: 2 });
    expect(result).toMatchObject({ ok: true, status: 200 });
    if (result.ok) {
      expect([...result.screenshot.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      expect(result.screenshot.length).toBeGreaterThan(1000);
    }
    // One request from the redirect preflight and one from the browser.
    expect(fx.countA("/")).toBeGreaterThanOrEqual(1);
  });

  it("redirect to a different site is stopped with redirected_off_site and the other site is never hit", async () => {
    const result = await visitStartPage(site("/redirect-other-site"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: false, code: "redirected_off_site" });
    expect(result.ok === false && result.message).toContain("other.test");
    expect(fx.totalB()).toBe(0);
  });

  it("redirect to loopback is stopped and the target is never hit", async () => {
    const result = await visitStartPage(site("/redirect-loopback"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: false, code: "redirected_off_site" });
    expect(fx.totalB()).toBe(0);
  });

  it("a same-site-looking redirect to an internal address is refused by the guard, not followed", async () => {
    // www.site.test counts as the same site, so the route policy allows it and only the guard stops it.
    const result = await visitStartPage(site("/redirect-to-internal-www"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result.ok).toBe(false);
    expect(fx.countA("/landing")).toBe(0);
    expect(logText()).toContain("Refused connection to www.site.test");
  });

  it("a script that navigates the page to another site is aborted and reported", async () => {
    const result = await visitStartPage(site("/client-redirect"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: false, code: "redirected_off_site" });
    expect(result.ok === false && result.message).toContain("other.test");
    expect(fx.totalB()).toBe(0);
    expect(logText()).toContain("Blocked navigation to a different site (other.test");
  });

  it("a script that navigates to file:// does not read local files", async () => {
    const result = await visitStartPage(site("/file-redirect"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    // Chromium refuses the navigation. Whatever the outcome, no local file content may appear.
    if (result.ok) {
      expect(new URL(result.finalUrl).protocol).toBe("http:");
      expect(result.title).not.toContain("root:");
    } else {
      expect(["redirected_off_site", "load_failed"]).toContain(result.code);
    }
  });

  it("closes popups and never lets them reach another site", async () => {
    const result = await visitStartPage(site("/popup"), { policy: testPolicy(), log, maxPages: 2 });
    expect(result).toMatchObject({ ok: true });
    expect(logText()).toContain("Closed a popup window");
    expect(fx.totalB()).toBe(0);
  });

  it("dismisses alert and confirm dialogs so the page cannot hang the scan", async () => {
    const result = await visitStartPage(site("/dialog"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true });
    expect(logText()).toContain("Dismissed a dialog (alert)");
    expect(logText()).toContain("Dismissed a dialog (confirm)");
  });

  it("cancels downloads", async () => {
    const result = await visitStartPage(site("/download"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result.ok).toBe(false);
    expect(logText()).toContain("Cancelled a file download");
  });

  it("refuses a subresource whose name resolves to an internal address", async () => {
    const result = await visitStartPage(site("/subresource-internal"), {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true });
    expect(fx.countA("/pixel-internal")).toBe(0);
    expect(logText()).toContain("Refused connection to internal.test");
  });

  it("DNS rebinding: a name that is public for the page and internal for a later request is refused the later time", async () => {
    const result = await visitStartPage(`http://rebind.test:${fx.portA}/rebind`, {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true });
    expect(fx.countA("/rebind")).toBeGreaterThanOrEqual(1);
    expect(fx.countA("/pixel")).toBe(0); // the lookup for the subresource gave 10.0.0.5, so the guard refused
    expect(lookupCounts.get("rebind.test")).toBeGreaterThanOrEqual(2);
  });

  it("reports unresolvable hosts as a load failure, not a crash", async () => {
    const result = await visitStartPage(`http://nosuch.test:${fx.portA}/`, {
      policy: testPolicy(),
      log,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: false, code: "load_failed" });
    expect(lookupCounts.get("nosuch.test")).toBeGreaterThanOrEqual(1);
  });

  it("a WebSocket to loopback does not skip the guard", async () => {
    const sockets: net.Socket[] = [];
    // A raw listener on a fresh port: if the browser reaches it directly, it will see a connection.
    const trap = net.createServer((s) => sockets.push(s)).listen(0, "127.0.0.1");
    await new Promise((r) => trap.once("listening", r));
    const trapPort = (trap.address() as net.AddressInfo).port;
    const policy: AddressPolicy = {
      ...productionPolicyOnFixturePorts(),
      allowedPorts: [fx.portA, trapPort],
    };
    const proxy = await startEgressProxy({ policy });
    const contained = await launchContained({
      proxyUrl: proxy.url,
      startUrl: new URL(`http://127.0.0.1:${fx.portA}/`),
      maxPages: 1,
      log,
    });
    try {
      await contained.withPage(async (page) => {
        await page.setContent("<p>x</p>");
        await page
          .evaluate((p: number) => {
            try {
              new WebSocket(`ws://127.0.0.1:${p}/s`);
            } catch {
              /* ignored */
            }
          }, trapPort)
          .catch(() => undefined);
        await new Promise((r) => setTimeout(r, 800));
      });
      expect(sockets.length).toBe(0);
    } finally {
      sockets.forEach((s) => s.destroy());
      trap.close();
      await contained.close();
      await proxy.close();
    }
  });

  it("cleans up after failures, so the next visit still works", async () => {
    const policy = testPolicy();
    await visitStartPage(site("/redirect-other-site"), { policy, log, maxPages: 2 });
    await visitStartPage(`http://nosuch.test:${fx.portA}/`, { policy, log, maxPages: 2 });
    const ok = await visitStartPage(site("/about"), { policy, log, maxPages: 2 });
    expect(ok).toMatchObject({ ok: true, status: 200 });
  });
});
