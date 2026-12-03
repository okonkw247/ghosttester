/**
 * Public-surface gate (requirement 2.9, safety rule 0). Replaces the task 1 "no route reads input" test.
 *
 * The deployed server now accepts a user URL, so the question changes from "can input reach a browser?"
 * to "can input reach a browser ONLY through the checks?". This test scans the source and fails the
 * build if anything changes that:
 *   - the set of routes,
 *   - where request data is read,
 *   - which modules may open a browser or a network connection,
 *   - the order of checks in POST /api/scans.
 * It is a tripwire, not a proof. The behavioural tests (api.test.ts, safety.e2e.test.ts) prove behaviour.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

const sources = files(SRC).map((path) => ({
  name: relative(SRC, path).replaceAll("\\", "/"),
  text: readFileSync(path, "utf8"),
}));

/** Names of source files whose text matches the pattern. */
function filesMatching(pattern: RegExp): string[] {
  return sources
    .filter((f) => pattern.test(f.text))
    .map((f) => f.name)
    .sort();
}

const file = (name: string) => {
  const found = sources.find((f) => f.name === name);
  if (!found) throw new Error(`missing source file ${name}`);
  return found;
};

describe("public routes", () => {
  it("finds the source files", () => {
    const names = sources.map((f) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(["server.ts", "main.ts", "http/scans.ts", "scan/runner.ts"]),
    );
  });

  it("declares exactly the expected routes", () => {
    const routes: string[] = [];
    for (const f of sources) {
      for (const m of f.text.matchAll(
        /\b(app|router)\.(get|post|put|patch|delete|all|options|head)\(\s*"([^"]*)"/g,
      )) {
        routes.push(`${f.name}: ${m[1]}.${m[2]!.toUpperCase()} ${m[3]}`);
      }
    }
    expect(routes.sort()).toEqual(
      [
        "http/scans.ts: router.GET /:id",
        "http/scans.ts: router.GET /:id/screenshots/:file",
        "http/scans.ts: router.POST /",
        "server.ts: app.GET /healthz",
      ].sort(),
    );
  });

  it("mounts only /api (origin guard) and /api/scans", () => {
    const mounts = [...file("server.ts").text.matchAll(/app\.use\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(mounts.sort()).toEqual(["/api", "/api/scans"]);
  });

  it("no longer has the proof endpoint", () => {
    expect(sources.some((f) => /proof/i.test(f.name))).toBe(false);
    for (const f of sources) {
      expect(f.text, `${f.name} mentions the proof endpoint`).not.toMatch(/proof\.jpg|PROOF_URL/);
    }
  });
});

describe("where request data is read", () => {
  it("req.body is read only in the scan route", () => {
    expect(filesMatching(/\breq\.body\b/)).toEqual(["http/scans.ts"]);
  });

  it("no query string is ever read", () => {
    expect(filesMatching(/\b(req|request)\.query\b/)).toEqual([]);
  });

  it("route params are read only in the scan route, and only as ids to look up", () => {
    expect(filesMatching(/\breq\.params\b/)).toEqual(["http/scans.ts"]);
  });

  it("the environment is read only in config.ts", () => {
    expect(filesMatching(/\bprocess\.env\b/)).toEqual(["config.ts"]);
  });

  it("only one place parses a body, and it is capped", () => {
    expect(filesMatching(/express\.(json|urlencoded|text|raw)\(|body-parser/)).toEqual([
      "http/scans.ts",
    ]);
    expect(file("http/scans.ts").text).toMatch(/express\.json\(\{\s*limit:\s*"\d+kb"/);
  });
});

describe("what can open a browser or a connection", () => {
  it("only scan/browser.ts imports the browser at runtime (other files may import its types)", () => {
    const runtimeImport = /^import\s+(?!type\b)[^;]*from\s+"playwright"/m;
    expect(filesMatching(runtimeImport)).toEqual(["scan/browser.ts"]);
    // A type-only import cannot start a browser, so it is allowed, and it must say so with the `type` keyword.
    for (const f of sources.filter((x) => x.name !== "scan/browser.ts")) {
      for (const m of f.text.matchAll(/^import\s+([^;]*)from\s+"playwright"/gm)) {
        expect(m[1], `${f.name} imports playwright at runtime`).toMatch(/^type\b/);
      }
    }
  });

  it("the browser module never hands out a raw browser, context or page", () => {
    const text = file("scan/browser.ts").text;
    const iface = text.slice(
      text.indexOf("export interface ContainedBrowser"),
      text.indexOf("export interface LaunchContainedOptions"),
    );
    expect(iface).toContain("withPage");
    expect(iface).not.toMatch(/^\s*(browser|context|page)\s*:/m);
    expect(text).toMatch(/if \(browserRunning\) throw new BrowserBusyError\(\)/);
    expect(text).toMatch(/if \(busy\) throw new PageBusyError\(\)/);
    expect(text).toMatch(/if \(opened >= maxPages\) throw new PageLimitError\(maxPages\)/);
    expect(text).toMatch(/await page\.close\(\)/);
  });

  it("only the session launches the contained browser", () => {
    expect(filesMatching(/\blaunchContained\(/).filter((n) => n !== "scan/browser.ts")).toEqual([
      "scan/session.ts",
    ]);
  });

  it("only scanSite opens a session, and only the runner calls scanSite", () => {
    expect(filesMatching(/\bopenSession\(/).filter((n) => n !== "scan/session.ts")).toEqual([
      "scan/scan-site.ts",
    ]);
    expect(filesMatching(/\bscanSite\b/).filter((n) => n !== "scan/scan-site.ts")).toEqual([
      "scan/runner.ts",
    ]);
  });

  it("pages are opened only through withPage, and only the page loader asks for one", () => {
    expect(filesMatching(/\.withPage\(/).filter((n) => n !== "scan/browser.ts")).toEqual([
      "scan/page-load.ts",
    ]);
    expect(filesMatching(/\.newPage\(/)).toEqual(["scan/browser.ts"]);
    expect(filesMatching(/\.newContext\(/)).toEqual(["scan/browser.ts"]);
  });

  it("only the scan route starts a scan", () => {
    expect(filesMatching(/\brunner\.start\(/)).toEqual(["http/scans.ts"]);
  });

  it("raw sockets, HTTP clients and DNS are used only inside the guard and its helpers", () => {
    const allowed = new Set([
      "safety/egress-proxy.ts", // the guard itself
      "safety/resolve.ts", // DNS for the guard and for the pre-flight check
      "scan/redirect-chain.ts", // undici through the guard
      "scan/link-checker.ts", // undici through the guard
    ]);
    const networkApis =
      /\bnet\.connect\b|\bnet\.createConnection\b|\bhttps?\.request\b|\bhttps?\.get\b|\bfetch\(|from\s+"undici"|from\s+"node:dns|from\s+"node:tls"|from\s+"node:dgram"|\bchild_process\b/;
    const offenders = filesMatching(networkApis).filter((n) => !allowed.has(n));
    expect(offenders).toEqual([]);
  });

  it("the redirect preflight and the link checker always go through a proxy dispatcher", () => {
    for (const name of ["scan/redirect-chain.ts", "scan/link-checker.ts"]) {
      expect(file(name).text, name).toMatch(/new ProxyAgent\(/);
      expect(file(name).text, name).toMatch(/dispatcher/);
      // The proxy address always comes from the session's own guard, never from outside.
      expect(file(name).text, name).not.toMatch(
        /\bfetch\(|new Agent\(|http\.request|https\.request/,
      );
    }
  });

  it("the link checker sends only HEAD and GET, never a body", () => {
    const text = file("scan/link-checker.ts").text;
    const methods = [...text.matchAll(/method\s*[:=]\s*"([A-Z]+)"/g)].map((m) => m[1]);
    expect(new Set(methods)).toEqual(new Set(["HEAD", "GET"]));
    expect(text).not.toMatch(/\bbody\s*:/);
  });

  it("the crawl and link check never visit a URL without the action filter", () => {
    expect(file("scan/urls.ts").text).toMatch(/isActionUrl\(url\)/); // planPages
    expect(file("scan/urls.ts").text).toMatch(/!isActionUrl\(t\.url\)/); // LinkCollector.select
    expect(file("scan/scan-site.ts").text).toMatch(/planPages\(/);
    expect(file("scan/scan-site.ts").text).toMatch(/\.select\(MAX_LINKS\)/);
  });

  it("nothing clicks, types or submits yet (that is the optional dead-button task)", () => {
    // Playwright interaction methods. `dialog.type()` and `request.type` are reads, not interactions.
    const interaction =
      /\.(click|dblclick|tap|fill|pressSequentially|press|check|uncheck|selectOption|setInputFiles|dragTo|dispatchEvent|requestSubmit|submit)\(|\blocator\([^)]*\)\.type\(|\bkeyboard\.|\bmouse\./;
    expect(filesMatching(interaction)).toEqual([]);
  });
});

describe("POST /api/scans runs its checks in order", () => {
  const text = file("http/scans.ts").text;
  const at = (needle: string): number => {
    const i = text.indexOf(needle);
    expect(i, `${needle} is missing from http/scans.ts`).toBeGreaterThan(-1);
    return i;
  };

  it("consent, then URL rules, then DNS, then the lock, then the runner", () => {
    const order = [
      at("bodySchema.safeParse"),
      at("consent_required"),
      at("parseTarget("),
      at("resolvePublic("),
      at("deps.lock.tryAcquire("),
      at("deps.runner.start("),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("applies the rate limits and the JSON content-type check before the body is parsed", () => {
    const route = text.slice(text.indexOf("router.post("));
    const sequence = [
      route.indexOf("deps.limiters.postBurst"),
      route.indexOf("deps.limiters.scanHourly"),
      route.indexOf("requireJson"),
      route.indexOf("express.json("),
    ];
    expect(sequence.every((i) => i > -1)).toBe(true);
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  });

  it("releases the lock if starting the scan throws", () => {
    expect(text).toMatch(/catch \(err\) \{\s*release\(\);/);
  });

  it("the runner always releases the lock, whatever the outcome", () => {
    expect(file("scan/runner.ts").text).toMatch(/\.finally\(release\)/);
  });

  it("main.ts runs the safety self-check before it listens", () => {
    const main = file("main.ts").text;
    expect(main.indexOf("runSafetySelfCheck()")).toBeGreaterThan(-1);
    expect(main.indexOf("runSafetySelfCheck()")).toBeLessThan(main.indexOf(".listen("));
  });

  it("main.ts always uses the production policy", () => {
    const main = file("main.ts").text;
    expect(main).toMatch(/const policy = PRODUCTION_POLICY;/);
    expect(main).not.toMatch(/isPublicAddress\s*:/);
  });
});
