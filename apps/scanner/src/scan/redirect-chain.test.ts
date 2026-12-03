import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEgressProxy, type EgressProxy, type GuardEvent } from "../safety/egress-proxy.js";
import { PRODUCTION_POLICY, type AddressPolicy, type ResolvedAddress } from "../safety/resolve.js";
import { followRedirects } from "./redirect-chain.js";

let server: http.Server;
let port = 0;
let proxy: EgressProxy;
let events: GuardEvent[] = [];
let hits: string[] = [];

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

const policy = (): AddressPolicy => ({
  isPublicAddress: (ip) => ip === "127.0.0.1",
  allowedPorts: [port],
  lookup: async (host) => {
    if (["site.test", "www.site.test", "other.test"].includes(host)) return [v4("127.0.0.1")];
    if (host === "internal.test") return [v4("10.0.0.5")];
    throw new Error("ENOTFOUND");
  },
});

beforeEach(async () => {
  events = [];
  hits = [];
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    hits.push(`${req.headers.host} ${path}`);
    const redirect = (to: string, status = 302) => {
      res.writeHead(status, { Location: to });
      res.end();
    };
    if (path === "/ok") return void res.writeHead(200).end("fine");
    if (path === "/missing") return void res.writeHead(404).end();
    if (path === "/boom") return void res.writeHead(500).end();
    if (path === "/same") return redirect("/ok");
    if (path === "/www") return redirect(`http://www.site.test:${port}/ok`);
    if (path === "/other") return redirect(`http://other.test:${port}/ok`);
    if (path === "/internal") return redirect(`http://internal.test:${port}/ok`);
    if (path === "/loop") return redirect("/loop");
    if (path === "/ftp") return redirect("ftp://example.com/");
    if (path === "/bad") return redirect("http://[::bad");
    if (path === "/chain") return redirect("/same", 301);
    res.writeHead(404).end();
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

const follow = (
  path: string,
  extra: Partial<Parameters<typeof followRedirects>[1]> = {},
  host = "site.test",
) =>
  followRedirects(new URL(`http://${host}:${port}${path}`), {
    proxyUrl: proxy.url,
    isGuardBlocked: (h) => events.some((e) => e.type === "blocked" && e.host === h),
    ...extra,
  });

describe("followRedirects", () => {
  it("returns the final status and URL of a page with no redirect", async () => {
    const result = await follow("/ok");
    expect(result).toMatchObject({ ok: true, status: 200, hops: 0 });
    expect(result.ok && result.finalUrl.pathname).toBe("/ok");
  });

  it("follows same-site redirects and counts the hops", async () => {
    const result = await follow("/chain");
    expect(result).toMatchObject({ ok: true, status: 200, hops: 2 });
    expect(result.ok && result.finalUrl.pathname).toBe("/ok");
  });

  it.each([
    ["/missing", 404],
    ["/boom", 500],
  ])("reports the status of an error page, %s, without failing", async (path, status) => {
    expect(await follow(path)).toMatchObject({ ok: true, status });
  });

  it("treats www and the bare domain as the same site", async () => {
    expect(await follow("/www")).toMatchObject({ ok: true, status: 200 });
  });

  it("refuses a redirect to another site, and never contacts it", async () => {
    const result = await follow("/other");
    expect(result).toMatchObject({
      ok: false,
      code: "redirected_off_site",
      host: `other.test:${port}`,
    });
    expect(hits.some((h) => h.startsWith("other.test"))).toBe(false);
  });

  it("judges a redirect against siteHost when it is given, not against the URL it started from", async () => {
    // Started on other.test, but the site being scanned is site.test: a redirect to site.test is allowed.
    const toSite = await follow("/other", { siteHost: "other.test" }, "site.test");
    expect(toSite).toMatchObject({ ok: true });
    // And starting from a page on the scanned site, a redirect away from it is refused even if it came from elsewhere.
    const away = await follow("/ok", { siteHost: "site.test" }, "other.test");
    expect(away).toMatchObject({ ok: true }); // no redirect happened, so nothing to refuse
    const awayRedirect = await follow("/other", { siteHost: "site.test" }, "www.site.test");
    expect(awayRedirect).toMatchObject({ ok: false, code: "redirected_off_site" });
  });

  it("refuses a same-site-looking redirect to an internal address through the guard", async () => {
    const result = await follow("/internal", { siteHost: "internal.test" });
    expect(result).toMatchObject({ ok: false, code: "blocked_target" });
    expect(hits.filter((h) => h.startsWith("internal.test"))).toHaveLength(0);
  });

  it("gives up on a loop after 5 redirects", async () => {
    expect(await follow("/loop")).toMatchObject({
      ok: false,
      code: "load_failed",
      message: "The site redirected more than 5 times.",
    });
    expect(hits).toHaveLength(6);
  });

  it("respects a smaller redirect limit", async () => {
    expect(await follow("/chain", { maxHops: 1 })).toMatchObject({
      ok: false,
      code: "load_failed",
    });
  });

  it("refuses a redirect to something that is not a web address", async () => {
    expect(await follow("/ftp")).toMatchObject({ ok: false, code: "load_failed" });
    expect(await follow("/bad")).toMatchObject({ ok: false, code: "load_failed" });
  });

  it("reports a host that cannot be reached", async () => {
    const result = await follow("/x", {}, "nosuch.test");
    expect(result).toMatchObject({ ok: false, code: "load_failed" });
  });

  it("is blocked, not merely failed, under the PRODUCTION policy for a loopback address", async () => {
    await proxy.close();
    proxy = await startEgressProxy({
      policy: { ...PRODUCTION_POLICY, allowedPorts: [port] },
      onEvent: (e) => events.push(e),
    });
    const result = await followRedirects(new URL(`http://127.0.0.1:${port}/ok`), {
      proxyUrl: proxy.url,
      isGuardBlocked: (h) => events.some((e) => e.type === "blocked" && e.host === h),
    });
    expect(result).toMatchObject({ ok: false, code: "blocked_target" });
    expect(hits).toHaveLength(0);
  });

  it("stops at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await follow("/ok", { signal: controller.signal })).toMatchObject({ ok: false });
    expect(hits).toHaveLength(0);
  });
});
