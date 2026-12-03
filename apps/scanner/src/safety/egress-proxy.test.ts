import http, { type IncomingHttpHeaders } from "node:http";
import net from "node:net";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isMalformedRequestError,
  parseConnectTarget,
  startEgressProxy,
  type EgressProxy,
  type GuardEvent,
} from "./egress-proxy.js";
import { isPublicAddress } from "./ip-policy.js";
import { PRODUCTION_POLICY, type AddressPolicy, type ResolvedAddress } from "./resolve.js";

// ---------- local "internet": an HTTP server and a TCP echo server on 127.0.0.1 ----------

interface Seen {
  method?: string;
  url?: string;
  headers?: IncomingHttpHeaders;
  body: string;
}

let httpServer: http.Server;
let echoServer: net.Server;
let httpPort = 0;
let echoPort = 0;
let hits = 0;
let seen: Seen = { body: "" };
let proxy: EgressProxy | undefined;
let events: GuardEvent[] = [];
const openSockets = new Set<net.Socket>();

async function listen(server: http.Server | net.Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as net.AddressInfo).port;
}

beforeEach(async () => {
  hits = 0;
  seen = { body: "" };
  events = [];
  httpServer = http.createServer((req, res) => {
    hits++;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      res.writeHead(200, { "Content-Type": "text/plain", "X-Target": "yes" });
      res.end("hello from target");
    });
  });
  echoServer = net.createServer((socket) => {
    hits++;
    openSockets.add(socket);
    socket.on("error", () => undefined);
    socket.once("close", () => openSockets.delete(socket));
    socket.pipe(socket);
  });
  httpPort = await listen(httpServer);
  echoPort = await listen(echoServer);
});

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  for (const s of openSockets) s.destroy();
  httpServer.closeAllConnections();
  httpServer.close();
  echoServer.close();
});

// ---------- policies ----------

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

/** Test policy: only 127.0.0.1 counts as "public", so the local servers are reachable. */
function loopbackPolicy(
  answers: Record<string, ResolvedAddress[]>,
  ports: number[],
  calls: string[] = [],
): AddressPolicy {
  return {
    isPublicAddress: (ip) => ip === "127.0.0.1",
    lookup: async (host) => {
      calls.push(host);
      const answer = answers[host];
      if (!answer) throw new Error("ENOTFOUND");
      return answer;
    },
    allowedPorts: ports,
  };
}

async function start(
  policy: AddressPolicy,
  extra: Partial<Parameters<typeof startEgressProxy>[0]> = {},
) {
  proxy = await startEgressProxy({ policy, onEvent: (e) => events.push(e), ...extra });
  return proxy;
}

// ---------- client helpers ----------

async function rawConnect(proxyPort: number, target: string) {
  return new Promise<{ status: string; socket: net.Socket; rest: Buffer }>((resolve, reject) => {
    const socket = net.connect(proxyPort, "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      resolve({
        status: buf.subarray(0, buf.indexOf("\r\n")).toString(),
        socket,
        rest: buf.subarray(end + 4),
      });
    };
    socket.on("data", onData);
    socket.on("error", reject);
    socket.once("close", () => resolve({ status: "closed", socket, rest: Buffer.alloc(0) }));
  });
}

function viaProxy(
  proxyPort: number,
  absoluteUrl: string,
  opts: { method?: string; body?: string; hostHeader?: string } = {},
) {
  return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>(
    (resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: proxyPort,
          method: opts.method ?? "GET",
          path: absoluteUrl,
          headers: {
            host: opts.hostHeader ?? new URL(absoluteUrl).host,
            "proxy-connection": "keep-alive",
          },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString(),
              headers: res.headers,
            }),
          );
        },
      );
      req.on("error", reject);
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    },
  );
}

// ---------- tests ----------

describe("egress proxy: happy paths (test policy permits 127.0.0.1)", () => {
  it("binds to loopback only", async () => {
    const p = await start(loopbackPolicy({}, []));
    expect(p.url).toBe(`http://127.0.0.1:${p.port}`);
  });

  it("tunnels CONNECT traffic both ways", async () => {
    const calls: string[] = [];
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort], calls));
    const { status, socket } = await rawConnect(p.port, `victim.test:${echoPort}`);
    expect(status).toBe("HTTP/1.1 200 Connection Established");
    socket.write("ping");
    const [data] = (await once(socket, "data")) as [Buffer];
    expect(data.toString()).toBe("ping");
    socket.destroy();
    expect(calls).toEqual(["victim.test"]);
  });

  it("forwards a plain HTTP GET with the original Host header and strips hop-by-hop headers", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [httpPort]));
    const res = await viaProxy(p.port, `http://victim.test:${httpPort}/hello?x=1`);
    expect(res.status).toBe(200);
    expect(res.body).toBe("hello from target");
    expect(res.headers["x-target"]).toBe("yes");
    expect(seen.url).toBe("/hello?x=1");
    expect(seen.headers?.["host"]).toBe(`victim.test:${httpPort}`);
    expect(seen.headers?.["proxy-connection"]).toBeUndefined();
  });

  it("forwards request bodies", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [httpPort]));
    const res = await viaProxy(p.port, `http://victim.test:${httpPort}/submit`, {
      method: "POST",
      body: "a=1&b=2",
    });
    expect(res.status).toBe(200);
    expect(seen.method).toBe("POST");
    expect(seen.body).toBe("a=1&b=2");
  });

  it("reports connections and bytes in stats", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [httpPort]));
    await viaProxy(p.port, `http://victim.test:${httpPort}/`);
    const stats = p.stats();
    expect(stats.connections).toBe(1);
    expect(stats.bytes).toBeGreaterThan(0);
    expect(stats.blocked).toBe(0);
  });
});

describe("egress proxy: resolve once, connect to that IP (DNS rebinding)", () => {
  it("resolves exactly once per connection and never re-resolves", async () => {
    const calls: string[] = [];
    // A rebinding resolver: first answer is public, every later answer is internal.
    const policy: AddressPolicy = {
      isPublicAddress: (ip) => ip === "127.0.0.1",
      allowedPorts: [httpPort],
      lookup: async (host) => {
        calls.push(host);
        return calls.length === 1 ? [v4("127.0.0.1")] : [v4("10.0.0.5")];
      },
    };
    const p = await start(policy);
    const first = await viaProxy(p.port, `http://rebind.test:${httpPort}/`);
    expect(first.status).toBe(200);
    expect(calls).toEqual(["rebind.test"]);

    // The next request resolves again, gets the internal answer, and is refused.
    const hitsBefore = hits;
    const second = await viaProxy(p.port, `http://rebind.test:${httpPort}/`);
    expect(second.status).toBe(403);
    expect(hits).toBe(hitsBefore);
  });

  it("refuses when the first answer is internal even if a later answer would be public", async () => {
    let n = 0;
    const policy: AddressPolicy = {
      isPublicAddress: (ip) => ip === "127.0.0.1",
      allowedPorts: [httpPort],
      lookup: async () => (++n === 1 ? [v4("10.0.0.5")] : [v4("127.0.0.1")]),
    };
    const p = await start(policy);
    const res = await viaProxy(p.port, `http://rebind.test:${httpPort}/`);
    expect(res.status).toBe(403);
    expect(hits).toBe(0);
    expect(n).toBe(1);
  });

  it("refuses the whole name when any answer is internal", async () => {
    const p = await start(
      loopbackPolicy({ "mixed.test": [v4("127.0.0.1"), v4("10.0.0.5")] }, [httpPort]),
    );
    const res = await viaProxy(p.port, `http://mixed.test:${httpPort}/`);
    expect(res.status).toBe(403);
    expect(hits).toBe(0);
  });

  it("re-checks the connected peer address and drops the connection if it is not public", async () => {
    let calls = 0;
    // The resolver-side check passes, the peer-side check fails.
    const policy: AddressPolicy = {
      isPublicAddress: () => ++calls === 1,
      lookup: async () => [v4("127.0.0.1")],
      allowedPorts: [httpPort],
    };
    const p = await start(policy);
    const res = await viaProxy(p.port, `http://peer.test:${httpPort}/`);
    expect(res.status).toBe(403);
    expect(hits).toBe(0);
  });
});

describe("egress proxy: ports and malformed requests", () => {
  it("refuses a disallowed port before any DNS lookup", async () => {
    const calls: string[] = [];
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort], calls));
    const { status } = await rawConnect(p.port, "victim.test:22");
    expect(status).toBe("HTTP/1.1 403 Forbidden");
    expect(calls).toEqual([]);
    expect(events).toContainEqual({ type: "blocked", host: "victim.test", reason: "port" });
  });

  it("defaults to ports 80 and 443 only", async () => {
    const p = await start({ isPublicAddress: () => true, lookup: async () => [v4("127.0.0.1")] });
    expect((await rawConnect(p.port, "victim.test:8080")).status).toBe("HTTP/1.1 403 Forbidden");
    expect((await rawConnect(p.port, "victim.test:22")).status).toBe("HTTP/1.1 403 Forbidden");
  });

  it.each([
    "foo",
    "foo:",
    ":80",
    "foo:0",
    "foo:99999",
    "foo:80:80",
    "a b:80",
    "foo:-1",
    "[::1:80",
    "",
  ])("answers 400 to a malformed CONNECT target %j", async (target) => {
    const p = await start(loopbackPolicy({}, []));
    const { status } = await rawConnect(p.port, target || "-");
    expect(status).toBe("HTTP/1.1 400 Bad Request");
  });

  it("parseConnectTarget handles IPv6 and hostnames", () => {
    expect(parseConnectTarget("example.com:443")).toEqual({ host: "example.com", port: 443 });
    expect(parseConnectTarget("EXAMPLE.com:80")).toEqual({ host: "example.com", port: 80 });
    expect(parseConnectTarget("[2001:db8::1]:443")).toEqual({ host: "2001:db8::1", port: 443 });
    expect(parseConnectTarget("example.com")).toBeUndefined();
    expect(parseConnectTarget("example.com:65536")).toBeUndefined();
  });

  it("answers 400 to origin-form requests, 403 to non-http schemes, 501 to upgrades", async () => {
    const p = await start(loopbackPolicy({}, []));
    const originForm = await viaProxy(p.port, "/just/a/path", { hostHeader: "x" });
    expect(originForm.status).toBe(400);
    const https = await viaProxy(p.port, "https://example.com/");
    expect(https.status).toBe(403);
    const ftp = await viaProxy(p.port, "ftp://example.com/");
    expect(ftp.status).toBe(403);

    const upgrade = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: p.port,
        path: "http://example.com/ws",
        headers: { Connection: "Upgrade", Upgrade: "websocket" },
        agent: false,
      });
      req.on("upgrade", () => resolve(101));
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("error", reject);
      req.end();
    });
    expect(upgrade).toBe(501);
  });

  it("answers 502 when the destination refuses the connection", async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const port = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(port));
      });
    });
    const p = await start(loopbackPolicy({ "gone.test": [v4("127.0.0.1")] }, [closed]));
    const { status } = await rawConnect(p.port, `gone.test:${closed}`);
    expect(status).toBe("HTTP/1.1 502 Bad Gateway");
    expect((await viaProxy(p.port, `http://gone.test:${closed}/`)).status).toBe(502);
  });

  it("answers 502 and reports unresolvable names", async () => {
    const p = await start(loopbackPolicy({}, [httpPort]));
    const { status } = await rawConnect(p.port, `nosuch.test:${httpPort}`);
    expect(status).toBe("HTTP/1.1 502 Bad Gateway");
    expect(events).toContainEqual({ type: "unresolvable", host: "nosuch.test" });
  });
});

describe("egress proxy: PRODUCTION policy never reaches internal addresses", () => {
  // Real isPublicAddress and real DNS. Only the allowed port is widened, so the local servers
  // are on a permitted port and the ADDRESS rule is what must stop the request.
  const productionOn = (...ports: number[]): AddressPolicy => ({
    ...PRODUCTION_POLICY,
    allowedPorts: ports,
  });

  it("uses the real address rule", () => {
    expect(PRODUCTION_POLICY.isPublicAddress).toBe(isPublicAddress);
  });

  it.each([
    "127.0.0.1",
    "[::1]",
    "localhost",
    "2130706433", // decimal form: the system resolver treats this as 127.0.0.1
    "0x7f.0.0.1",
    "127.1",
    "[::ffff:127.0.0.1]",
    "169.254.169.254",
    "10.0.0.1",
    "192.168.0.1",
  ])("CONNECT to %s is refused and the local server is never touched", async (host) => {
    const p = await start(productionOn(echoPort, 80, 443));
    const { status } = await rawConnect(p.port, `${host}:${echoPort}`);
    expect([
      "HTTP/1.1 403 Forbidden",
      "HTTP/1.1 400 Bad Request",
      "HTTP/1.1 502 Bad Gateway",
    ]).toContain(status);
    expect(status).not.toBe("HTTP/1.1 200 Connection Established");
    expect(hits).toBe(0);
  });

  it.each(["127.0.0.1", "localhost", "2130706433", "[::1]", "169.254.169.254"])(
    "plain HTTP request to %s is refused and the local server is never touched",
    async (host) => {
      const p = await start(productionOn(httpPort, 80));
      const res = await viaProxy(p.port, `http://${host}:${httpPort}/secret`);
      expect(res.status).not.toBe(200);
      expect(hits).toBe(0);
    },
  );

  it("emits a blocked event for the host without the path or query", async () => {
    const p = await start(productionOn(httpPort));
    await viaProxy(p.port, `http://127.0.0.1:${httpPort}/secret-token-abc?key=hunter2`);
    const serialised = JSON.stringify(events);
    expect(serialised).toContain("127.0.0.1");
    expect(serialised).not.toContain("secret-token-abc");
    expect(serialised).not.toContain("hunter2");
    expect(p.stats().blocked).toBeGreaterThan(0);
  });
});

describe("egress proxy: limits and lifecycle", () => {
  it("closes an idle tunnel", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort]), {
      idleTimeoutMs: 80,
    });
    const { socket } = await rawConnect(p.port, `victim.test:${echoPort}`);
    await once(socket, "close");
    expect(events.some((e) => e.type === "idle_timeout")).toBe(true);
  });

  it("closes a tunnel that moves too many bytes", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort]), {
      maxBytesPerConnection: 1000,
    });
    const { socket } = await rawConnect(p.port, `victim.test:${echoPort}`);
    socket.on("error", () => undefined);
    socket.write(Buffer.alloc(600, 1));
    socket.write(Buffer.alloc(600, 1));
    await once(socket, "close");
    expect(events.some((e) => e.type === "byte_cap")).toBe(true);
  });

  it("enforces the total byte cap across connections", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort]), {
      maxBytesTotal: 2500, // connection a moves 1600 bytes (800 out, 800 echoed); b would reach 3200
      maxBytesPerConnection: 10_000,
    });
    const a = await rawConnect(p.port, `victim.test:${echoPort}`);
    a.socket.on("error", () => undefined);
    a.socket.write(Buffer.alloc(800, 1));
    await once(a.socket, "data");
    const b = await rawConnect(p.port, `victim.test:${echoPort}`);
    b.socket.on("error", () => undefined);
    b.socket.write(Buffer.alloc(800, 1));
    await once(b.socket, "close");
    expect(events.some((e) => e.type === "byte_cap")).toBe(true);
  });

  it("refuses new connections above the connection cap", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort]), {
      maxConnections: 2,
    });
    const held: net.Socket[] = [];
    for (let i = 0; i < 2; i++) {
      const c = await rawConnect(p.port, `victim.test:${echoPort}`);
      expect(c.status).toBe("HTTP/1.1 200 Connection Established");
      held.push(c.socket);
    }
    const third = await rawConnect(p.port, `victim.test:${echoPort}`);
    expect(third.status).toBe("HTTP/1.1 503 Service Unavailable");
    held.forEach((s) => s.destroy());
  });

  it("close() drops open tunnels and stops accepting connections", async () => {
    const p = await start(loopbackPolicy({ "victim.test": [v4("127.0.0.1")] }, [echoPort]));
    const { socket } = await rawConnect(p.port, `victim.test:${echoPort}`);
    socket.on("error", () => undefined);
    const closed = once(socket, "close");
    await p.close();
    await closed;
    await expect(rawConnect(p.port, `victim.test:${echoPort}`)).rejects.toThrow();
  });

  it("keeps working when the event listener throws", async () => {
    proxy = await startEgressProxy({
      policy: loopbackPolicy({}, [httpPort]),
      onEvent: () => {
        throw new Error("listener bug");
      },
    });
    // Allowed request: the proxy still serves it.
    const ok = await viaProxy(proxy.port, `http://127.0.0.1:${httpPort}/`);
    expect(ok.status).toBe(200);
    // Refused request: the proxy still answers cleanly while the listener throws on the event.
    const refused = await viaProxy(proxy.port, `http://127.0.0.1:1/`);
    expect(refused.status).toBe(403);
  });
});

describe("egress proxy: malformed requests versus dropped connections", () => {
  const eventsAfter = async (act: (s: net.Socket) => void): Promise<GuardEvent[]> => {
    const p = await start(loopbackPolicy({}, []));
    const s = net.connect(p.port, "127.0.0.1");
    s.on("error", () => undefined);
    await once(s, "connect");
    act(s);
    await new Promise((r) => setTimeout(r, 200));
    s.destroy();
    return [...events];
  };

  it("does not report a connection that is opened and closed without a request", async () => {
    expect(await eventsAfter((s) => s.end())).toEqual([]);
  });

  it("does not report a connection that is reset without a request (Chromium's speculative sockets)", async () => {
    expect(await eventsAfter((s) => s.resetAndDestroy())).toEqual([]);
  });

  it.each([
    ["half a request line then close", (s: net.Socket) => (s.write("CONNECT exam"), s.end())],
    [
      "half a request line then reset",
      (s: net.Socket) => (s.write("CONNECT exam"), s.resetAndDestroy()),
    ],
    [
      "headers cut off then close",
      (s: net.Socket) => (s.write("GET / HTTP/1.1\r\nHost: x\r\nX-A: b"), s.end()),
    ],
  ])("does not report %s", async (_label, act) => {
    expect(await eventsAfter(act)).toEqual([]);
  });

  it.each([
    ["garbage bytes", (s: net.Socket) => s.write("\x00\x01\x02 not http\r\n\r\n")],
    ["an unknown method", (s: net.Socket) => s.write("BREW /pot HTTP/1.1\r\n\r\n")],
    [
      "an invalid header name",
      (s: net.Socket) => s.write("GET / HTTP/1.1\r\nBad Header: x\r\n\r\n"),
    ],
    [
      "an 80 KB header",
      (s: net.Socket) => s.write("GET / HTTP/1.1\r\nX-Big: " + "a".repeat(80_000) + "\r\n\r\n"),
    ],
  ])("still reports %s as malformed", async (_label, act) => {
    const seen = await eventsAfter(act);
    expect(seen).toEqual([{ type: "blocked", host: "(malformed)", reason: "malformed" }]);
  });

  it("counts only real malformed requests in stats", async () => {
    const p = await start(loopbackPolicy({}, []));
    for (const act of [
      (s: net.Socket) => s.resetAndDestroy(),
      (s: net.Socket) => s.end(),
      (s: net.Socket) => s.write("BREW /pot HTTP/1.1\r\n\r\n"),
    ]) {
      const s = net.connect(p.port, "127.0.0.1");
      s.on("error", () => undefined);
      await once(s, "connect");
      act(s);
      await new Promise((r) => setTimeout(r, 100));
      s.destroy();
    }
    expect(p.stats().blocked).toBe(1);
  });

  it("answers a real parse error with 400 before closing", async () => {
    const p = await start(loopbackPolicy({}, []));
    const s = net.connect(p.port, "127.0.0.1");
    s.on("error", () => undefined);
    await once(s, "connect");
    s.write("BREW /pot HTTP/1.1\r\n\r\n");
    const [data] = (await once(s, "data")) as [Buffer];
    expect(data.toString()).toMatch(/^HTTP\/1\.1 400 Bad Request/);
    s.destroy();
  });

  it.each([
    ["ECONNRESET", false],
    ["EPIPE", false],
    ["ETIMEDOUT", false],
    ["HPE_INVALID_EOF_STATE", false],
    ["HPE_INVALID_METHOD", true],
    ["HPE_HEADER_OVERFLOW", true],
    ["HPE_INVALID_HEADER_TOKEN", true],
    ["HPE_INVALID_CONSTANT", true],
  ])("isMalformedRequestError(%s) is %s", (code, expected) => {
    expect(isMalformedRequestError(Object.assign(new Error("x"), { code }))).toBe(expected);
  });

  it("isMalformedRequestError is false when there is no code", () => {
    expect(isMalformedRequestError(new Error("no code"))).toBe(false);
  });
});
