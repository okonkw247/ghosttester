import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { resolvePublic, type AddressPolicy, type ResolvedAddress } from "./resolve.js";

/**
 * Egress guard: a forward proxy on 127.0.0.1 that every scan connection must pass through.
 *
 * For each CONNECT or plain-HTTP request it
 *   1. checks the destination port,
 *   2. resolves the host ONCE and requires every returned address to be public,
 *   3. connects to one of those exact IPs (the name is never resolved again),
 *   4. re-checks the connected peer address,
 *   5. enforces idle, connect and byte limits.
 *
 * Because the browser and the link checker only ever reach the network through this proxy, redirects,
 * subresources, WebSockets and DNS-rebinding tricks all hit the same check at connect time.
 * Events carry host names only, never paths, queries or headers.
 */

export type GuardEvent =
  | { type: "blocked"; host: string; reason: "address" | "port" | "scheme" | "malformed" | "busy" }
  | { type: "unresolvable"; host: string }
  | { type: "upstream_error"; host: string }
  | { type: "byte_cap"; host: string }
  | { type: "idle_timeout"; host: string };

export interface EgressProxyOptions {
  policy: AddressPolicy;
  onEvent?: (event: GuardEvent) => void;
  /** Close a connection with no traffic for this long. Default 15 s. */
  idleTimeoutMs?: number;
  /** Give up connecting to one address after this long. Default 5 s. */
  connectTimeoutMs?: number;
  /** DNS resolution limit. Default 5 s. */
  resolveTimeoutMs?: number;
  /** Per-connection transfer cap, both directions. Default 50 MB. */
  maxBytesPerConnection?: number;
  /** Total transfer cap for this proxy (one scan). Default 300 MB. */
  maxBytesTotal?: number;
  /** Concurrent connection cap. Default 128. */
  maxConnections?: number;
}

export interface EgressProxy {
  readonly port: number;
  /** Value for the browser's proxy server setting, for example http://127.0.0.1:41234 */
  readonly url: string;
  stats(): { connections: number; bytes: number; blocked: number };
  close(): Promise<void>;
}

/** Set on every refusal the guard writes to a plain-HTTP client. */
export const GUARD_HEADER = "x-ghosttester-guard";

const DEFAULT_PORTS: readonly number[] = [80, 443];
const MAX_ADDRESSES_TRIED = 4;

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "upgrade",
]);

type OpenResult =
  | { ok: true; socket: net.Socket }
  | { ok: false; kind: "blocked_address" | "blocked_port" | "unresolvable" | "upstream" };

export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const { policy } = options;
  const idleMs = options.idleTimeoutMs ?? 15_000;
  const connectMs = options.connectTimeoutMs ?? 5_000;
  const resolveMs = options.resolveTimeoutMs ?? 5_000;
  const maxPerConn = options.maxBytesPerConnection ?? 50 * 1024 * 1024;
  const maxTotal = options.maxBytesTotal ?? 300 * 1024 * 1024;
  const maxConnections = options.maxConnections ?? 128;
  const allowedPorts = policy.allowedPorts ?? DEFAULT_PORTS;

  const emit = (event: GuardEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // A broken listener must never break the guard.
    }
  };

  const sockets = new Set<net.Socket | Duplex>();
  /** Browser-side sockets only. The connection cap counts these, not the upstream halves. */
  const clients = new Set<net.Socket | Duplex>();
  let totalBytes = 0;
  let connectionCount = 0;
  let blockedCount = 0;
  let closed = false;

  const track = (socket: net.Socket | Duplex, isClient = false): void => {
    if (sockets.has(socket)) return;
    sockets.add(socket);
    if (isClient) clients.add(socket);
    socket.on("error", () => undefined);
    socket.once("close", () => {
      sockets.delete(socket);
      clients.delete(socket);
    });
  };

  /** Resolve once, validate, connect to the validated IP, then re-validate the peer. */
  async function openUpstream(host: string, port: number): Promise<OpenResult> {
    if (!allowedPorts.includes(port)) return { ok: false, kind: "blocked_port" };

    const resolved = await resolvePublic(host, policy, resolveMs);
    if (!resolved.ok) {
      return {
        ok: false,
        kind: resolved.reason === "unresolvable" ? "unresolvable" : "blocked_address",
      };
    }

    for (const entry of resolved.addresses.slice(0, MAX_ADDRESSES_TRIED)) {
      const socket = await connectTo(entry, port, connectMs);
      if (!socket) continue;
      const peer = socket.remoteAddress;
      if (!peer || !policy.isPublicAddress(peer)) {
        socket.destroy();
        return { ok: false, kind: "blocked_address" };
      }
      return { ok: true, socket };
    }
    return { ok: false, kind: "upstream" };
  }

  /** Connect to a literal IP. The system resolver is never involved. */
  function connectTo(
    entry: ResolvedAddress,
    port: number,
    timeoutMs: number,
  ): Promise<net.Socket | undefined> {
    return new Promise((resolve) => {
      const socket = net.connect({ host: entry.address, port, family: entry.family });
      let settled = false;
      const finish = (result: net.Socket | undefined): void => {
        if (settled) return;
        settled = true;
        socket.removeListener("connect", onConnect);
        socket.removeListener("error", onFail);
        socket.removeListener("timeout", onFail);
        if (!result) socket.destroy();
        resolve(result);
      };
      const onConnect = (): void => finish(socket);
      const onFail = (): void => finish(undefined);
      socket.setTimeout(timeoutMs);
      socket.once("connect", onConnect);
      socket.once("error", onFail);
      socket.once("timeout", onFail);
    });
  }

  /** Apply idle and byte limits to a pair of sockets that carry one logical connection. */
  function guardConnection(host: string, a: net.Socket | Duplex, b: net.Socket | Duplex) {
    let bytes = 0;
    let done = false;
    const kill = (event: GuardEvent): void => {
      if (done) return;
      done = true;
      emit(event);
      a.destroy();
      b.destroy();
    };
    const charge = (n: number): void => {
      bytes += n;
      totalBytes += n;
      if (bytes > maxPerConn || totalBytes > maxTotal) kill({ type: "byte_cap", host });
    };
    const onTimeout = (): void => kill({ type: "idle_timeout", host });
    const watched: net.Socket[] = [];
    for (const s of [a, b]) {
      if (s instanceof net.Socket) {
        s.setTimeout(idleMs);
        s.on("timeout", onTimeout);
        watched.push(s);
      }
    }
    /** Remove the listeners again. Needed for keep-alive client sockets that outlive one request. */
    const dispose = (): void => {
      for (const s of watched) s.off("timeout", onTimeout);
    };
    return { charge, dispose };
  }

  const server = http.createServer();
  server.requestTimeout = 0;
  server.headersTimeout = 10_000;

  // ---- HTTPS, WebSocket and anything else through CONNECT ----
  server.on("connect", (req, clientSocket: Duplex, head: Buffer) => {
    track(clientSocket, true);
    void (async () => {
      const refuse = (status: string): void => {
        clientSocket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      };
      if (closed || clients.size > maxConnections) {
        emit({ type: "blocked", host: "(proxy)", reason: "busy" });
        refuse("503 Service Unavailable");
        return;
      }
      const target = parseConnectTarget(req.url ?? "");
      if (!target) {
        blockedCount++;
        emit({ type: "blocked", host: "(malformed)", reason: "malformed" });
        refuse("400 Bad Request");
        return;
      }

      const opened = await openUpstream(target.host, target.port);
      if (!opened.ok) {
        reportFailure(target.host, opened.kind);
        refuse(
          opened.kind === "blocked_address" || opened.kind === "blocked_port"
            ? "403 Forbidden"
            : "502 Bad Gateway",
        );
        return;
      }

      const upstream = opened.socket;
      track(upstream);
      connectionCount++;
      if (clientSocket.destroyed) {
        upstream.destroy();
        return;
      }
      const limits = guardConnection(target.host, clientSocket, upstream);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) {
        limits.charge(head.length);
        upstream.write(head);
      }
      clientSocket.on("data", (chunk: Buffer) => limits.charge(chunk.length));
      upstream.on("data", (chunk: Buffer) => limits.charge(chunk.length));
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
      clientSocket.once("close", () => upstream.destroy());
      upstream.once("close", () => clientSocket.destroy());
    })();
  });

  // ---- plain http:// requests in absolute form ----
  server.on("request", (req, res) => {
    track(req.socket, true);
    void (async () => {
      const fail = (status: number): void => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        // The marker lets callers tell a guard refusal from the site's own 403 or 502.
        res.writeHead(status, {
          "Content-Length": "0",
          Connection: "close",
          [GUARD_HEADER]: "refused",
        });
        res.end();
      };
      if (closed || clients.size > maxConnections) {
        emit({ type: "blocked", host: "(proxy)", reason: "busy" });
        fail(503);
        return;
      }
      if (typeof req.headers["upgrade"] === "string") {
        blockedCount++;
        emit({ type: "blocked", host: "(upgrade)", reason: "scheme" });
        fail(501);
        return;
      }

      let target: URL;
      try {
        target = new URL(req.url ?? "");
      } catch {
        blockedCount++;
        emit({ type: "blocked", host: "(malformed)", reason: "malformed" });
        fail(400);
        return;
      }
      if (target.protocol !== "http:") {
        blockedCount++;
        emit({ type: "blocked", host: target.hostname, reason: "scheme" });
        fail(403);
        return;
      }

      const port = target.port === "" ? 80 : Number(target.port);
      const host = target.hostname.startsWith("[") ? target.hostname.slice(1, -1) : target.hostname;
      const opened = await openUpstream(host, port);
      if (!opened.ok) {
        reportFailure(host, opened.kind);
        fail(opened.kind === "blocked_address" || opened.kind === "blocked_port" ? 403 : 502);
        return;
      }

      const upstreamSocket = opened.socket;
      track(upstreamSocket);
      connectionCount++;

      const headers: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (!HOP_BY_HOP.has(name) && value !== undefined) headers[name] = value;
      }
      headers["host"] = target.host;

      const limits = guardConnection(host, req.socket, upstreamSocket);
      const outgoing = http.request({
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
        setHost: false,
        // Do NOT pass `agent`. With `agent: false` Node ignores createConnection and dials the
        // host itself, which would bypass the address check above.
        createConnection: () => upstreamSocket,
      });

      outgoing.on("response", (upstreamRes) => {
        const responseHeaders: http.OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          if (!HOP_BY_HOP.has(name) && value !== undefined) responseHeaders[name] = value;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
        upstreamRes.on("data", (chunk: Buffer) => limits.charge(chunk.length));
        upstreamRes.pipe(res);
      });
      outgoing.on("error", () => {
        emit({ type: "upstream_error", host });
        fail(502);
      });
      req.on("data", (chunk: Buffer) => limits.charge(chunk.length));
      res.once("close", () => {
        limits.dispose();
        outgoing.destroy();
      });
      req.pipe(outgoing);
    })();
  });

  server.on("upgrade", (_req, socket: Duplex) => {
    track(socket);
    blockedCount++;
    emit({ type: "blocked", host: "(upgrade)", reason: "scheme" });
    socket.end("HTTP/1.1 501 Not Implemented\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });

  const reportedMalformed = new WeakSet<Duplex>();
  server.on("clientError", (err: NodeJS.ErrnoException, socket) => {
    // A reset or a connection dropped mid-request is a client giving up. Chromium opens speculative
    // sockets to the proxy and abandons them all the time. Only real HTTP parse errors are reported,
    // and once per connection (Node raises the event again for the bytes that follow a bad header).
    if (isMalformedRequestError(err)) {
      if (!reportedMalformed.has(socket)) {
        reportedMalformed.add(socket);
        blockedCount++;
        emit({ type: "blocked", host: "(malformed)", reason: "malformed" });
      }
      if (socket.writable) {
        socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
      }
    }
    socket.destroy();
  });

  function reportFailure(host: string, kind: Exclude<OpenResult, { ok: true }>["kind"]): void {
    if (kind === "blocked_address") {
      blockedCount++;
      emit({ type: "blocked", host, reason: "address" });
    } else if (kind === "blocked_port") {
      blockedCount++;
      emit({ type: "blocked", host, reason: "port" });
    } else if (kind === "unresolvable") {
      emit({ type: "unresolvable", host });
    } else {
      emit({ type: "upstream_error", host });
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("egress proxy failed to bind");
  }

  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    stats: () => ({ connections: connectionCount, bytes: totalBytes, blocked: blockedCount }),
    close: () =>
      new Promise<void>((resolve) => {
        closed = true;
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
        server.closeAllConnections();
      }),
  };
}

/**
 * True when Node's HTTP parser rejected the bytes a client sent (bad method, bad header, header too large).
 * False for a reset or a connection closed part way through a request, which are not malformed requests.
 */
export function isMalformedRequestError(err: NodeJS.ErrnoException): boolean {
  const code = err.code ?? "";
  return code.startsWith("HPE_") && code !== "HPE_INVALID_EOF_STATE";
}

/** Parse "host:port" or "[v6]:port" from a CONNECT request line. Strict on purpose. */
export function parseConnectTarget(value: string): { host: string; port: number } | undefined {
  const match = /^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9._-]+)):(\d{1,5})$/.exec(value);
  if (!match) return undefined;
  const host = (match[1] ?? match[2])!.toLowerCase();
  const port = Number(match[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host, port };
}
