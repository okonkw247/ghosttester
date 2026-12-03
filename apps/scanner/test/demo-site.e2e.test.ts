/**
 * The demo site in apps/demo (task 4). It must contain exactly the planted bugs listed in its README, and nothing else:
 * a scan that reports an unlisted problem, or misses a listed one, means the demo and its expected report disagree.
 *
 * The folder is served by a tiny static server with Vercel's behaviour for this site: a real 404 for any file
 * that does not exist, no clean-URL rewrites, no directory listings.
 *
 * Needs Chromium: `npx playwright install chromium`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import http from "node:http";
import { lookup } from "node:dns/promises";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, relative, sep } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { visitStartPage } from "./helpers/visit.js";
import type { AddressPolicy } from "../src/safety/resolve.js";

const DEMO_DIR = join(import.meta.dirname, "..", "..", "demo");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".json": "application/json",
};

function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}

let server: http.Server;
let port = 0;
let origin = "";
const requestLog: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    requestLog.push(`${req.method} ${path}`);
    const wanted = path === "/" ? "index.html" : path.slice(1);
    const file = normalize(join(DEMO_DIR, wanted));
    const inside = file.startsWith(DEMO_DIR + sep) && !wanted.includes("..");
    const isFile = (() => {
      if (!inside || file.endsWith("README.md")) return false;
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    })();
    if (!isFile) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>404: This page could not be found</h1>");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

// ---------------------------------------------------------------------------------------------
describe("demo site: files and rules", () => {
  const pages = ["index.html", "features.html", "about.html", "contact.html"];

  it("contains the pages, styles and scripts the README describes", () => {
    const files = allFiles(DEMO_DIR)
      .map((f) => relative(DEMO_DIR, f).replaceAll("\\", "/"))
      .sort();
    expect(files).toEqual(
      [
        "README.md",
        "about.html",
        "contact.html",
        "css/style.css",
        "features.html",
        "index.html",
        "js/features.js",
        "js/home.js",
        "vercel.json",
      ].sort(),
    );
  });

  it.each(pages)("%s is marked noindex and says the bugs are deliberate", (page) => {
    const html = readFileSync(join(DEMO_DIR, page), "utf8");
    expect(html).toMatch(/<meta name="robots" content="noindex"/);
    expect(html).toMatch(/Deliberately broken/);
  });

  it.each(pages)("%s has no form, no off-site resource and no inline script", (page) => {
    const html = readFileSync(join(DEMO_DIR, page), "utf8");
    expect(html, "has a <form>").not.toMatch(/<form[\s>]/i);
    expect(html, "has an <input>").not.toMatch(/<input[\s>]/i);
    expect(html, "has an inline script").not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    const resourceUrls = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    for (const url of resourceUrls) {
      // Links may point off-site (that is bug 2). Resources a page LOADS never may.
      const loadedTag = new RegExp(
        `<(?:script|img|link|iframe|source|video|audio)[^>]*"${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`,
      );
      if (loadedTag.test(html)) {
        expect(url.startsWith("/") || url.startsWith("data:"), `${page} loads ${url}`).toBe(true);
      }
    }
  });

  it("scripts contain no network call other than the one planted fetch", () => {
    const home = readFileSync(join(DEMO_DIR, "js/home.js"), "utf8");
    const features = readFileSync(join(DEMO_DIR, "js/features.js"), "utf8");
    expect([...home.matchAll(/\bfetch\(/g)]).toHaveLength(1);
    expect(home).toMatch(/fetch\("\/api\/featured"\)/);
    for (const script of [home, features]) {
      expect(script).not.toMatch(
        /XMLHttpRequest|sendBeacon|WebSocket|EventSource|method:\s*["']POST/i,
      );
    }
    expect(features).not.toMatch(/\bfetch\(/);
  });

  it("vercel.json keeps missing files as real 404s and adds noindex", () => {
    const config = JSON.parse(readFileSync(join(DEMO_DIR, "vercel.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config["cleanUrls"]).toBe(false);
    expect(config["trailingSlash"]).toBe(false);
    expect(config["rewrites"]).toBeUndefined();
    expect(config["redirects"]).toBeUndefined();
    expect(JSON.stringify(config["headers"])).toContain("X-Robots-Tag");
  });

  it("the home page lists the Features page first in the navigation, so a 2-page scan reaches it", () => {
    const html = readFileSync(join(DEMO_DIR, "index.html"), "utf8");
    const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>"));
    const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/features.html", "/about.html", "/contact.html"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("demo site: what a browser sees, page by page", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  interface Seen {
    consoleErrors: string[];
    pageErrors: string[];
    badResponses: string[];
    failedRequests: string[];
    hosts: string[];
  }

  async function open(path: string, act?: (page: Page) => Promise<void>): Promise<Seen> {
    const page = await browser.newPage();
    const seen: Seen = {
      consoleErrors: [],
      pageErrors: [],
      badResponses: [],
      failedRequests: [],
      hosts: [],
    };
    const hosts = new Set<string>();
    page.on("console", (m) => m.type() === "error" && seen.consoleErrors.push(m.text()));
    page.on("pageerror", (e) => seen.pageErrors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400) seen.badResponses.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    page.on("requestfailed", (r) =>
      seen.failedRequests.push(`${r.failure()?.errorText} ${r.url()}`),
    );
    page.on("request", (r) => {
      try {
        hosts.add(new URL(r.url()).host);
      } catch {
        /* data: URLs and the like */
      }
    });
    await page.goto(`${origin}${path}`, { waitUntil: "load" });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    if (act) await act(page);
    seen.hosts = [...hosts].sort();
    await page.close();
    return seen;
  }

  const RESOURCE_404 =
    "Failed to load resource: the server responded with a status of 404 (Not Found)";

  it("home page: bug 3 (console error) and bug 5 (failed fetch), and nothing else", async () => {
    const seen = await open("/");
    expect(seen.consoleErrors).toContain("Demo: newsletter widget failed to load");
    expect(seen.consoleErrors).toContain(RESOURCE_404); // the browser's own note about bug 5
    expect(seen.consoleErrors).toHaveLength(2);
    expect(seen.pageErrors).toEqual([]);
    expect(seen.badResponses).toEqual(["404 /api/featured"]);
    expect(seen.failedRequests).toEqual([]);
    expect(seen.hosts).toEqual([`127.0.0.1:${port}`]); // no third party, no favicon request
  });

  it("features page: bug 4 (uncaught exception) and bug 6 (missing image), and nothing else", async () => {
    const seen = await open("/features.html");
    expect(seen.pageErrors).toHaveLength(1);
    expect(seen.pageErrors[0]).toMatch(/Cannot read properties of undefined \(reading 'find'\)/);
    expect(seen.badResponses).toEqual(["404 /img/missing-ghost.png"]);
    expect(seen.consoleErrors).toEqual([RESOURCE_404]); // the browser's own note about bug 6
    expect(seen.failedRequests).toEqual([]);
    expect(seen.hosts).toEqual([`127.0.0.1:${port}`]);
  });

  it.each(["/about.html", "/contact.html"])("%s is clean", async (path) => {
    const seen = await open(path);
    expect(seen).toEqual({
      consoleErrors: [],
      pageErrors: [],
      badResponses: [],
      failedRequests: [],
      hosts: [`127.0.0.1:${port}`],
    });
  });

  it("bug 1: /pricing-old.html is a real 404", async () => {
    const res = await fetch(`${origin}/pricing-old.html`);
    expect(res.status).toBe(404);
  });

  it("bug 2: the partner bakery host can never resolve", async () => {
    const html = readFileSync(join(DEMO_DIR, "index.html"), "utf8");
    expect(html).toContain('href="https://ghosttester-demo-gone.invalid/"');
    await expect(lookup("ghosttester-demo-gone.invalid")).rejects.toThrow();
  });

  it("every other link on the site works", async () => {
    const found = new Map<string, number>();
    for (const page of ["/", "/features.html", "/about.html", "/contact.html"]) {
      const html = readFileSync(
        join(DEMO_DIR, page === "/" ? "index.html" : page.slice(1)),
        "utf8",
      );
      for (const m of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
        const href = m[1]!;
        if (href.startsWith("https://")) continue; // off-site, covered by bug 2
        found.set(href, (await fetch(`${origin}${href}`)).status);
      }
    }
    const broken = [...found].filter(([, status]) => status !== 200).map(([href]) => href);
    expect(broken).toEqual([]); // TEMP-VIDEO: ["/pricing-old.html"] when bug 1 is not fixed
  });

  it("the buttons are harmless: no request, no navigation, only text on the page", async () => {
    const before = requestLog.length;
    const result = await open("/", async (page) => {
      const afterLoad = requestLog.length;
      await page.click("#save-draft");
      await page.click("#toggle-menu");
      await page.click("#delete-account");
      await page.click("#log-out");
      expect(requestLog.length).toBe(afterLoad); // no request at all from any click
      expect(page.url()).toBe(`${origin}/`);
      expect(await page.textContent("#status")).toContain("Nothing really happened");
      expect(await page.getAttribute("#toggle-menu", "aria-expanded")).toBe("true");
    });
    expect(result.pageErrors).toEqual([]);
    expect(requestLog.length).toBeGreaterThan(before);
  });

  it('"Save draft" really does nothing, and "Show menu" really does something', async () => {
    await open("/", async (page) => {
      const snapshot = () => page.evaluate("document.body.innerHTML") as Promise<string>;
      const start = await snapshot();
      await page.click("#save-draft");
      expect(await snapshot()).toBe(start); // dead
      await page.click("#toggle-menu");
      expect(await snapshot()).not.toBe(start); // alive
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe("demo site: the scanner can open it", () => {
  const policy = (): AddressPolicy => ({
    isPublicAddress: (ip) => ip === "127.0.0.1",
    // Like production, the standard web ports are allowed too, so the demo's off-site link is looked up, not refused.
    allowedPorts: [port, 80, 443],
  });

  it("loads the home page through the guard and returns a screenshot", async () => {
    const logs: string[] = [];
    const result = await visitStartPage(`${origin}/`, {
      policy: policy(),
      log: (_level, message) => logs.push(message),
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true, status: 200 });
    if (result.ok) {
      expect(result.title).toContain("Ghost Pantry");
      expect([...result.screenshot.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    }
    expect(logs.join("\n")).not.toMatch(/malformed|Refused|Blocked/);
  });

  it("opens the features page and reports its status", async () => {
    const result = await visitStartPage(`${origin}/features.html`, {
      policy: policy(),
      log: () => undefined,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true, status: 200 });
  });

  it("reports the broken link target as a 404 page", async () => {
    const result = await visitStartPage(`${origin}/pricing-old.html`, {
      policy: policy(),
      log: () => undefined,
      maxPages: 2,
    });
    expect(result).toMatchObject({ ok: true, status: 404 });
  });
});
