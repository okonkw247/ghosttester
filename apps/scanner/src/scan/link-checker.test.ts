import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEgressProxy, type EgressProxy, type GuardEvent } from "../safety/egress-proxy.js";
import { PRODUCTION_POLICY, type AddressPolicy, type ResolvedAddress } from "../safety/resolve.js";
import { checkLinks, MAX_LINKS, type LinkResult } from "./link-checker.js";
import type { LinkTarget } from "./urls.js";

// A local "internet": one server whose behaviour is chosen by the path, behind a real egress guard.

interface Seen {
  method: string;
  path: string;
  range: string | undefined;
}

let server: http.Server;
let port = 0;
let seen: Seen[] = [];
let inFlight = 0;
let maxInFlight = 0;
let proxy: EgressProxy;
let events: GuardEvent[] = [];

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

function policy(ports: number[] = [port]): AddressPolicy {
  return {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    allowedPorts: ports,
    lookup: async (host) => {
      if (host === "site.test" || host === "ext.test") return [v4("127.0.0.1")];
      if (host === "internal.test") return [v4("10.0.0.5")];
      throw new Error("ENOTFOUND");
    },
  };
}

beforeEach(async () => {
  seen = [];
  inFlight = 0;
  maxInFlight = 0;
  events = [];
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    seen.push({ method: req.method ?? "", path, range: req.headers.range as string | undefined });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    res.on("close", () => inFlight--);
    const send = (status: number, headers: http.OutgoingHttpHeaders = {}, body = "") => {
      res.writeHead(status, headers);
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const m = /^\/status\/(\d+)$/.exec(path);
    if (m) return send(Number(m[1]));
    if (path === "/ok") return send(200, {}, "fine");
    if (path === "/no-head") return req.method === "HEAD" ? send(405) : send(200, {}, "fine");
    if (path === "/no-head-501") return req.method === "HEAD" ? send(501) : send(200, {}, "fine");
    if (path === "/no-head-then-404") return req.method === "HEAD" ? send(405) : send(404);
    if (path === "/redir1") return send(302, { Location: "/redir2" });
    if (path === "/redir2") return send(301, { Location: "/ok" });
    if (path === "/redir-abs") return send(307, { Location: `http://ext.test:${port}/ok` });
    if (path === "/redir-404") return send(302, { Location: "/status/404" });
    if (path === "/loop") return send(302, { Location: "/loop" });
    if (path === "/redir-ftp") return send(302, { Location: "ftp://example.com/x" });
    if (path === "/redir-nolocation") return send(302);
    if (path === "/slow") return void setTimeout(() => send(200), 2000);
    if (path === "/hang") return;
    if (path === "/reset") return void req.socket.destroy();
    if (path.startsWith("/n/")) return void setTimeout(() => send(200), 60);
    return send(404);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as net.AddressInfo).port;
  proxy = await startEgressProxy({ policy: policy(), onEvent: (e) => events.push(e) });
});

afterEach(async () => {
  await proxy.close();
  server.closeAllConnections();
  server.close();
});

const target = (url: string, internal = true, text = "a link"): LinkTarget => ({
  url: new URL(url),
  text,
  foundOn: "https://site.test/",
  pages: ["https://site.test/"],
  internal,
});

const at = (path: string, host = "site.test") => `http://${host}:${port}${path}`;

function check(targets: LinkTarget[], extra: Partial<Parameters<typeof checkLinks>[1]> = {}) {
  return checkLinks(targets, {
    proxyUrl: proxy.url,
    isGuardBlocked: (h) => events.some((e) => e.type === "blocked" && e.host === h),
    wasUnresolvable: (h) => events.some((e) => e.type === "unresolvable" && e.host === h),
    ...extra,
  });
}

const one = async (
  path: string,
  extra: Partial<Parameters<typeof checkLinks>[1]> = {},
): Promise<LinkResult> => (await check([target(at(path))], extra))[0]!;

// ---------------------------------------------------------------------------------------------
describe("checkLinks: answers", () => {
  it("a 200 is ok", async () => {
    expect(await one("/ok")).toMatchObject({ outcome: "ok", status: 200 });
  });

  it.each([400, 401, 403, 404, 410, 429, 451, 500, 502, 503])(
    "a %d is reported with its status",
    async (status) => {
      expect(await one(`/status/${status}`)).toMatchObject({ outcome: "status", status });
    },
  );

  it.each([200, 204, 206, 301, 304])("a final %d is ok", async (status) => {
    // 301 and 304 with no Location are final answers below 400.
    expect(await one(`/status/${status}`)).toMatchObject({ outcome: "ok", status });
  });

  it("uses HEAD first and never downloads a body", async () => {
    await one("/ok");
    expect(seen).toEqual([{ method: "HEAD", path: "/ok", range: undefined }]);
  });
});

describe("checkLinks: HEAD then GET (requirement 5.2)", () => {
  it.each(["/no-head", "/no-head-501"])(
    "retries %s with GET when HEAD is refused, asking for one byte",
    async (path) => {
      expect(await one(path)).toMatchObject({ outcome: "ok", status: 200 });
      expect(seen.map((s) => s.method)).toEqual(["HEAD", "GET"]);
      expect(seen[1]?.range).toBe("bytes=0-0");
    },
  );

  it("reports the GET's answer, not the refused HEAD's", async () => {
    expect(await one("/no-head-then-404")).toMatchObject({ outcome: "status", status: 404 });
  });

  it("retries once with GET after a connection error on HEAD", async () => {
    const result = await one("/reset");
    expect(seen.map((s) => s.method)).toEqual(["HEAD", "GET"]);
    expect(result).toMatchObject({ outcome: "failed", reason: "the connection failed" });
  });

  it("sends nothing but HEAD and GET, whatever happens", async () => {
    await check(
      ["/ok", "/no-head", "/redir1", "/status/500", "/reset", "/loop"].map((p) => target(at(p))),
    );
    expect(new Set(seen.map((s) => s.method))).toEqual(new Set(["HEAD", "GET"]));
  });
});

describe("checkLinks: redirects", () => {
  it("follows a chain of redirects to the end", async () => {
    expect(await one("/redir1")).toMatchObject({ outcome: "ok", status: 200 });
    expect(seen.map((s) => s.path)).toEqual(["/redir1", "/redir2", "/ok"]);
  });

  it("reports where a redirect chain ends when it ends badly", async () => {
    expect(await one("/redir-404")).toMatchObject({ outcome: "status", status: 404 });
  });

  it("follows a redirect to another host, through the guard", async () => {
    expect(await one("/redir-abs")).toMatchObject({ outcome: "ok" });
  });

  it("gives up on a redirect loop after 5 redirects and calls it failed", async () => {
    const result = await one("/loop");
    expect(result).toMatchObject({ outcome: "failed", reason: "it redirects more than 5 times" });
    expect(seen).toHaveLength(6); // the first request and five redirects
  });

  it("respects a smaller redirect limit", async () => {
    expect(await one("/redir1", { maxRedirects: 1 })).toMatchObject({ outcome: "failed" });
  });

  it("fails a redirect to something that is not a web address", async () => {
    expect(await one("/redir-ftp")).toMatchObject({
      outcome: "failed",
      reason: "it redirects to an address that is not a web page",
    });
  });

  it("treats a 3xx with no Location as a final answer", async () => {
    expect(await one("/redir-nolocation")).toMatchObject({ outcome: "ok", status: 302 });
  });
});

describe("checkLinks: failures and refusals", () => {
  it("a name that does not exist is failed, with the reason", async () => {
    const result = (await check([target(at("/x", "nosuch.test"))]))[0]!;
    expect(result).toMatchObject({ outcome: "failed", reason: "the host name could not be found" });
  });

  it("a connection refused is failed", async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    await proxy.close();
    proxy = await startEgressProxy({
      policy: policy([port, closed]),
      onEvent: (e) => events.push(e),
    });
    const result = (await check([target(`http://site.test:${closed}/x`)]))[0]!;
    expect(result).toMatchObject({ outcome: "failed", reason: "the connection failed" });
  });

  it("an address the guard refuses is blocked, not broken", async () => {
    const result = (await check([target(at("/x", "internal.test"))]))[0]!;
    expect(result.outcome).toBe("blocked");
    expect(seen).toHaveLength(0); // nothing reached the server
  });

  it("a port the guard refuses is blocked, not broken", async () => {
    const result = (await check([target(`http://site.test:${port + 1}/x`)]))[0]!;
    expect(result.outcome).toBe("blocked");
  });

  it("a link to a loopback address is blocked under the PRODUCTION policy and never reaches the server", async () => {
    await proxy.close();
    proxy = await startEgressProxy({
      policy: { ...PRODUCTION_POLICY, allowedPorts: [port] },
      onEvent: (e) => events.push(e),
    });
    for (const host of ["127.0.0.1", "localhost", "[::1]", "169.254.169.254"]) {
      const result = (await check([target(`http://${host}:${port}/ok`, false)]))[0]!;
      expect(result.outcome, host).toBe("blocked");
    }
    expect(seen).toHaveLength(0);
  });
});

describe("checkLinks: time limits", () => {
  it("a request that takes too long is unverified, never broken", async () => {
    const result = await one("/hang", { timeoutMs: 300 });
    expect(result).toMatchObject({ outcome: "unverified", reason: "the request timed out" });
  });

  it("a slow but finishing request within the limit is fine", async () => {
    expect(await one("/slow", { timeoutMs: 4000 })).toMatchObject({ outcome: "ok" });
  });

  it("aborting stops the check: unfinished links are unverified and finished ones keep their result", async () => {
    const controller = new AbortController();
    const targets = [
      target(at("/ok")),
      target(at("/hang")),
      target(at("/hang")),
      target(at("/ok")),
    ];
    const pending = check(targets, {
      signal: controller.signal,
      timeoutMs: 10_000,
      concurrency: 2,
    });
    await new Promise((r) => setTimeout(r, 300));
    controller.abort();
    const results = await pending;
    expect(results).toHaveLength(4);
    expect(results[0]?.outcome).toBe("ok");
    expect(results[1]).toMatchObject({ outcome: "unverified", reason: "the scan ran out of time" });
    expect(results[2]).toMatchObject({ outcome: "unverified" });
    expect(results[3]?.outcome === "ok" || results[3]?.outcome === "unverified").toBe(true);
  });

  it("an already-aborted signal checks nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const results = await check([target(at("/ok")), target(at("/ok"))], {
      signal: controller.signal,
    });
    expect(results.map((r) => r.outcome)).toEqual(["unverified", "unverified"]);
    expect(seen).toHaveLength(0);
  });
});

describe("checkLinks: concurrency and volume", () => {
  it("never has more than 4 requests in flight", async () => {
    const results = await check(Array.from({ length: 24 }, (_, i) => target(at(`/n/${i}`))));
    expect(results.every((r) => r.outcome === "ok")).toBe(true);
    expect(maxInFlight).toBeGreaterThan(1); // it does use the concurrency
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("clamps a larger concurrency to 4", async () => {
    await check(
      Array.from({ length: 24 }, (_, i) => target(at(`/n/${i}`))),
      { concurrency: 50 },
    );
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("returns one result per target, in the same order", async () => {
    const paths = ["/status/404", "/ok", "/status/500", "/no-head", "/redir1"];
    const results = await check(paths.map((p) => target(at(p))));
    expect(results.map((r) => r.target.url.pathname)).toEqual(paths);
    expect(results.map((r) => r.outcome)).toEqual(["status", "ok", "status", "ok", "ok"]);
  });

  it("handles an empty list without starting anything", async () => {
    expect(await check([])).toEqual([]);
  });

  it("reports progress after each link", async () => {
    const progress: Array<[number, number]> = [];
    await check([target(at("/ok")), target(at("/ok")), target(at("/ok"))], {
      onResult: (_r, done, total) => progress.push([done, total]),
    });
    expect(progress.map((p) => p[0]).sort()).toEqual([1, 2, 3]);
    expect(progress.every((p) => p[1] === 3)).toBe(true);
  });

  it("keeps going when the progress listener throws", async () => {
    const results = await check([target(at("/ok")), target(at("/ok"))], {
      onResult: () => {
        throw new Error("listener bug");
      },
    });
    expect(results.map((r) => r.outcome)).toEqual(["ok", "ok"]);
  });

  it("the cap is 100 links (requirement 4.7)", () => {
    expect(MAX_LINKS).toBe(100);
  });
});
