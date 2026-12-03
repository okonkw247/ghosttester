/**
 * A tiny static file server for tests, with the behaviour the demo site needs from its host (Vercel): a real 404
 * for any file that does not exist, no clean-URL rewrites, no directory listings, and the README is never served.
 */
import { readFileSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".json": "application/json",
};

export interface StaticServer {
  port: number;
  origin: string;
  /** Every request received, as "METHOD /path". */
  requests: string[];
  close(): Promise<void>;
}

export async function startStaticServer(dir: string): Promise<StaticServer> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    requests.push(`${req.method} ${path}`);
    const wanted = path === "/" ? "index.html" : path.slice(1);
    const file = normalize(join(dir, wanted));
    const isFile = (() => {
      if (!file.startsWith(dir + sep) || wanted.includes("..") || file.endsWith("README.md"))
        return false;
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
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
