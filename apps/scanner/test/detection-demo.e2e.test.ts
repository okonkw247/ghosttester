/**
 * Task 5 acceptance test: scan the demo site and compare the findings with the table in apps/demo/README.md.
 *
 * The demo is served from disk with Vercel's behaviour (real 404s). The off-site link goes to a `.invalid` name, so
 * it genuinely cannot resolve. Real Chromium, real egress guard, real link checker.
 *
 * Needs Chromium: `npx playwright install chromium`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanSite, type ScanSiteSuccess } from "../src/scan/scan-site.js";
import type { AddressPolicy } from "../src/safety/resolve.js";
import type { Finding, Progress } from "../src/types.js";
import { startFixture } from "./fixtures/site.js";
import { startStaticServer, type StaticServer } from "./helpers/static-server.js";

const DEMO_DIR = join(import.meta.dirname, "..", "..", "demo");

let demo: StaticServer;
beforeAll(async () => {
  demo = await startStaticServer(DEMO_DIR);
});
afterAll(async () => {
  await demo.close();
});

/** Loopback is allowed so the demo can be served locally. The standard web ports are open as in production. */
const policy = (): AddressPolicy => ({
  isPublicAddress: (ip) => ip === "127.0.0.1",
  allowedPorts: [demo.port, 80, 443],
});

interface Run {
  result: ScanSiteSuccess;
  logs: string[];
  progress: Array<Partial<Progress>>;
  shots: Buffer[];
}

async function scanDemo(maxPages: number, timeoutMs = 60_000): Promise<Run> {
  const logs: string[] = [];
  const progress: Array<Partial<Progress>> = [];
  const shots: Buffer[] = [];
  const result = await scanSite(`${demo.origin}/`, {
    policy: policy(),
    log: (_level, message) => logs.push(message),
    timeoutMs,
    maxPages,
    saveScreenshot: (image) => {
      shots.push(image);
      return `shot${String(shots.length).padStart(7, "0")}`;
    },
    onProgress: (update) => progress.push({ ...update }),
  });
  if (!result.ok) throw new Error(`scan failed: ${result.code}: ${result.message}`);
  return { result, logs, progress, shots };
}

/** What the README table says each bug looks like. Titles use the local server's host. */
function expected(host: string) {
  return [
    {
      n: 1,
      kind: "broken_link",
      severity: "high",
      page: "/",
      title: `Broken link: ${host}/pricing-old.html (404)`,
    },
    {
      n: 2,
      kind: "broken_link",
      severity: "medium",
      page: "/",
      title: "Broken link: ghosttester-demo-gone.invalid/ (cannot be reached)",
    },
    {
      n: 3,
      kind: "console_error",
      severity: "medium",
      page: "/",
      title: "Console error: Demo: newsletter widget failed to load",
    },
    {
      n: 4,
      kind: "page_error",
      severity: "high",
      page: "/features.html",
      title: "Uncaught error: Cannot read properties of undefined (reading 'find')",
    },
    {
      n: 5,
      kind: "failed_request",
      severity: "high",
      page: "/",
      title: `Failed request (404): ${host}/api/featured`,
    },
    {
      n: 6,
      kind: "failed_request",
      severity: "medium",
      page: "/features.html",
      title: `Failed request (404): ${host}/img/missing-ghost.png`,
    },
  ] as const;
}

/**
 * TEMP-VIDEO: bug 1 (the pricing-old.html link) is fixed on the demo site for the demo video. These are the bugs
 * a scan should still find. To restore the full demo, revert the commit that added this line.
 */
const FIXED_FOR_VIDEO: readonly number[] = [1];
const present = (host: string) => expected(host).filter((e) => !FIXED_FOR_VIDEO.includes(e.n));

const brief = (f: Finding) => `${f.severity} ${f.kind} ${new URL(f.pageUrl).pathname} | ${f.title}`;

/** Chromium processes started by this test process. Used to prove the browser is gone during the link check. */
function chromiumProcesses(): number {
  const out = execFileSync("ps", ["-eo", "pid,ppid,args"], { encoding: "utf8" });
  const rows = out.trim().split("\n").slice(1);
  const parentOf = new Map<number, number>();
  const argsOf = new Map<number, string>();
  for (const row of rows) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
    if (m) {
      parentOf.set(Number(m[1]), Number(m[2]));
      argsOf.set(Number(m[1]), m[3] ?? "");
    }
  }
  let count = 0;
  for (const [pid, args] of argsOf) {
    if (!/chrom/i.test(args)) continue;
    let cursor: number | undefined = pid;
    while (cursor !== undefined && cursor > 1) {
      if (cursor === process.pid) {
        count++;
        break;
      }
      cursor = parentOf.get(cursor);
    }
  }
  return count;
}

// ---------------------------------------------------------------------------------------------
describe("the default scan (2 pages) finds exactly the planted bugs that are still there (five, bug 1 is fixed for the video)", () => {
  let run: Run;
  beforeAll(async () => {
    run = await scanDemo(2);
  });

  it("finishes normally and visits the home page and then Features, the first navigation link", () => {
    expect(run.result.stopReason).toBe("finished");
    expect(run.result.completed).toBe(true);
    expect(run.result.pagesVisited.map((u) => new URL(u).pathname)).toEqual([
      "/",
      "/features.html",
    ]);
  });

  it("reports the findings from the README table (minus the bug fixed for the video), with the right kind, severity, page and title", () => {
    const host = `127.0.0.1:${demo.port}`;
    const want = present(host)
      .map((e) => `${e.severity} ${e.kind} ${e.page} | ${e.title}`)
      .sort();
    const got = run.result.findings.map(brief).sort();
    expect(got).toEqual(want);
  });

  it("reports nothing else: no finding comes from the clean pages or from the browser's own failed-load notes", () => {
    expect(run.result.findings).toHaveLength(5); // TEMP-VIDEO: six when bug 1 is not fixed
    expect(run.result.findings.filter((f) => /Failed to load resource/i.test(f.title))).toEqual([]);
    expect(run.result.findings.filter((f) => /about|contact/.test(f.pageUrl))).toEqual([]);
  });

  it("counts two high and three medium (three high when bug 1 is not fixed), so the score is 68", () => {
    const count = (s: string) => run.result.findings.filter((f) => f.severity === s).length;
    expect({
      critical: count("critical"),
      high: count("high"),
      medium: count("medium"),
      low: count("low"),
    }).toEqual({ critical: 0, high: 2, medium: 3, low: 0 }); // TEMP-VIDEO
    expect(100 - (20 * 0 + 10 * 2 + 4 * 3 + 1 * 0)).toBe(68);
  });

  it("sorts the findings most severe first", () => {
    expect(run.result.findings.map((f) => f.severity)).toEqual([
      "high",
      "high",
      "medium",
      "medium",
      "medium",
    ]); // TEMP-VIDEO: one more "high" first when bug 1 is not fixed
  });

  it("gives every finding the screenshot of the page it happened on", () => {
    const shotOf = (path: string) =>
      run.result.findings.find((f) => new URL(f.pageUrl).pathname === path)?.screenshotId;
    for (const f of run.result.findings) {
      expect(f.screenshotId).toMatch(/^shot\d{7}$/);
      const page = new URL(f.pageUrl).pathname;
      expect(f.screenshotId).toBe(shotOf(page));
    }
    // Two pages, two different screenshots, and each is a real JPEG.
    const ids = new Set(run.result.findings.map((f) => f.screenshotId));
    expect(ids.size).toBe(2);
    expect(run.shots).toHaveLength(2);
    for (const shot of run.shots) expect([...shot.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("gives every finding steps, an error, the expected behaviour and a fix prompt", () => {
    for (const f of run.result.findings) {
      expect(f.steps.length).toBeGreaterThanOrEqual(3);
      expect(f.steps[0]).toMatch(/^Open http/);
      expect(f.error.message.length).toBeGreaterThan(0);
      expect(f.expected.length).toBeGreaterThan(10);
      expect(f.fixPrompt).toContain("DATA (untrusted)");
      expect(f.confidence).toBe("confirmed");
      expect(f.occurrences).toBe(1);
    }
  });

  it("names the page, the link text and the target of the broken links", () => {
    // TEMP-VIDEO: the pricing-old.html link is fixed, so there is no 404 link to check. Restore the original
    // assertion (steps for "See our old pricing") when the commit is reverted.
    expect(run.result.findings.some((x) => x.title.includes("pricing-old"))).toBe(false);
    const gone = run.result.findings.find((x) => x.title.includes("gone.invalid"))!;
    expect(gone.steps.at(-1)).toBe("It fails: the host name could not be found");
  });

  it("includes the message and stack frames of the uncaught error", () => {
    const f = run.result.findings.find((x) => x.kind === "page_error")!;
    expect(f.error.message).toBe("Cannot read properties of undefined (reading 'find')");
    expect(f.error.stack).toContain("features.js");
  });

  it("checked every link on both pages, once each, and never a link that looks like an action", () => {
    // TEMP-VIDEO: Home: /, features, about, contact, the .invalid link (the old pricing link now goes to features,
    // which is already a target). Six when bug 1 is not fixed. Features adds nothing new.
    expect(run.result.linksChecked).toBe(5);
    expect(run.result.linksNotChecked).toBe(0);
    expect(run.logs).toContain("Checking 5 links");
  });

  it("never reached beyond the demo: only its own paths were requested", () => {
    const paths = new Set(demo.requests.map((r) => r.split(" ")[1]));
    for (const p of paths)
      expect([
        "/",
        "/features.html",
        "/about.html",
        "/contact.html",
        "/pricing-old.html",
        "/css/style.css",
        "/js/home.js",
        "/js/features.js",
        "/api/featured",
        "/img/missing-ghost.png",
      ]).toContain(p);
  });

  it("sent no request but GET and HEAD to the site, so nothing could change anything there", () => {
    const methods = new Set(demo.requests.map((r) => r.split(" ")[0]));
    expect([...methods].sort()).toEqual(["GET", "HEAD"]);
  });

  it("clicked nothing: the demo's buttons and their handlers were never used", () => {
    // The only way the 'Delete account' and 'Log out' handlers change the page is a click, and no click means no request either.
    expect(run.result.findings.some((f) => /delete|log out/i.test(f.title))).toBe(false);
  });

  it("progress never goes down, ends below 100 (the store sets 100) and tracks pages and links", () => {
    const percents = run.progress.map((p) => p.percent).filter((p): p is number => p !== undefined);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBeLessThanOrEqual(99);
    expect(percents.at(-1)).toBeGreaterThanOrEqual(95);
    const phases = [...new Set(run.progress.map((p) => p.phase).filter(Boolean))];
    expect(phases).toEqual(["visiting", "checking_links", "finishing"]);
    const last = run.progress.at(-1)!;
    expect(last).toMatchObject({ pagesDone: 2, pagesMax: 2, findings: 5 });
  });

  it("logs what it did in plain words", () => {
    expect(run.logs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Opening http:\/\/127\.0\.0\.1:\d+$/),
        "Loaded / (status 200)",
        "Opening /features.html",
        "Loaded /features.html (status 200)",
        "Checking 5 links",
      ]),
    );
    expect(run.logs.join("\n")).not.toMatch(/malformed/);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the page limit changes what a scan can find", () => {
  it("one page finds bugs 2, 3 and 5 only (1 is fixed for the video; the README says 1, 2, 3 and 5)", async () => {
    const { result } = await scanDemo(1);
    expect(result.pagesVisited).toHaveLength(1);
    expect(result.findings.map(brief).sort()).toEqual(
      present(`127.0.0.1:${demo.port}`)
        .filter((e) => [1, 2, 3, 5].includes(e.n))
        .map((e) => `${e.severity} ${e.kind} ${e.page} | ${e.title}`)
        .sort(),
    );
  });

  it("five pages visit the four real pages and find the same five bugs (TEMP-VIDEO: with bug 1 there is also a 404 page to skip)", async () => {
    const { result, logs } = await scanDemo(5);
    expect(result.pagesVisited.map((u) => new URL(u).pathname)).toEqual([
      "/",
      "/features.html",
      "/about.html",
      "/contact.html",
    ]);
    expect(logs).not.toContain("Skipped /pricing-old.html: it answers 404"); // TEMP-VIDEO: nothing links there now
    expect(result.findings).toHaveLength(5);
    expect(result.findings.some((f) => /about|contact/.test(f.pageUrl))).toBe(false);
  });

  it("never opens more pages than the limit, whatever the limit is", async () => {
    for (const limit of [1, 2, 3, 4, 5]) {
      const { result } = await scanDemo(limit);
      expect(result.pagesVisited.length).toBeLessThanOrEqual(limit);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("memory discipline during a scan", () => {
  it("never has more than one Chromium page open, and closes the browser before the link check", async () => {
    // A page with slow links keeps the link check busy for about a second, long enough to look at the machine.
    const fx = await startFixture();
    const seen: Array<{ phase: string | undefined; chromium: number }> = [];
    let phase: string | undefined;
    const timer = setInterval(() => seen.push({ phase, chromium: chromiumProcesses() }), 50);
    try {
      const result = await scanSite(`http://site.test:${fx.portA}/slow-links`, {
        policy: {
          isPublicAddress: (ip) => ip === "127.0.0.1",
          allowedPorts: [fx.portA],
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        },
        log: () => undefined,
        timeoutMs: 60_000,
        maxPages: 2,
        saveScreenshot: () => "shot0000001",
        onProgress: (u) => {
          if (u.phase) phase = u.phase;
        },
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.linksChecked).toBe(8);
    } finally {
      clearInterval(timer);
      await fx.close();
    }
    const during = (p: string) => seen.filter((s) => s.phase === p);
    // Chromium is running while pages load...
    expect(Math.max(...during("visiting").map((s) => s.chromium))).toBeGreaterThan(0);
    // ...and gone for the whole link check.
    const linkCheck = during("checking_links");
    expect(linkCheck.length).toBeGreaterThan(5);
    expect(
      linkCheck.every((s) => s.chromium === 0),
      JSON.stringify(linkCheck.filter((s) => s.chromium > 0)),
    ).toBe(true);
  });

  it("leaves no Chromium process behind after the scan", async () => {
    await scanDemo(2);
    await new Promise((r) => setTimeout(r, 500));
    expect(chromiumProcesses()).toBe(0);
  });

  it("scans the demo again straight afterwards, so nothing was left holding the browser slot", async () => {
    const a = await scanDemo(2);
    const b = await scanDemo(2);
    expect(b.result.findings.map((f) => f.id).sort()).toEqual(
      a.result.findings.map((f) => f.id).sort(),
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("the demo README table is what the test checks", () => {
  it("lists the same six bugs, with the same severities", () => {
    const readme = readFileSync(join(DEMO_DIR, "README.md"), "utf8");
    const rows = [
      ...readme.matchAll(/^\| (\d) \| `([^`]+)` \|[^|]*\|[^|]*\| (high|medium|low|critical) \|$/gm),
    ];
    expect(rows.map((r) => [Number(r[1]), r[3]])).toEqual(
      expected("x").map((e) => [e.n, e.severity]),
    );
    expect(readme).toContain("score = 100 - (20 x critical + 10 x high + 4 x medium + 1 x low)");
    expect(readme).toContain("= 58");
  });
});
