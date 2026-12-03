import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

/**
 * Local fixture used only by tests. Two servers on 127.0.0.1:
 *   A: the "site" being scanned, with routes that try to escape (redirects, script navigation,
 *      popups, dialogs, downloads, rebinding).
 *   B: a "forbidden target". Anything that reaches B is a safety failure, so tests assert B stayed at zero hits.
 * Both count hits per path.
 */
export interface Fixture {
  portA: number;
  portB: number;
  hitsA: Map<string, number>;
  hitsB: Map<string, number>;
  /** The HTTP method of every request server B received, in order. */
  methodsB: string[];
  countA(path: string): number;
  totalB(): number;
  close(): Promise<void>;
}

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

function html(body: string, head = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title>${head}</head><body>${body}</body></html>`;
}

export async function startFixture(): Promise<Fixture> {
  const hitsA = new Map<string, number>();
  const hitsB = new Map<string, number>();
  const methodsB: string[] = [];
  let portA = 0;
  let portB = 0;

  const bump = (map: Map<string, number>, path: string): void => {
    map.set(path, (map.get(path) ?? 0) + 1);
  };

  const serverB = http.createServer((req, res) => {
    bump(hitsB, new URL(req.url ?? "/", "http://x").pathname);
    methodsB.push(req.method ?? "");
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html("<h1>FORBIDDEN TARGET REACHED</h1>"));
  });

  const serverA = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    bump(hitsA, path);
    const send = (body: string, status = 200, headers: http.OutgoingHttpHeaders = {}): void => {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers });
      res.end(body);
    };
    const redirect = (location: string): void => {
      res.writeHead(302, { Location: location });
      res.end();
    };

    if (path.startsWith("/n/")) return send(html("<h1>n</h1>"));
    if (path.startsWith("/slow-link/")) {
      // Answers after 400 ms, so 8 links at 4 at a time keep the link check busy for about a second.
      setTimeout(() => send(html("<h1>Slow link</h1>")), 400);
      return;
    }

    switch (path) {
      case "/":
        return send(html(`<h1>Fixture home</h1><a href="/about">About</a>`));
      case "/about":
        return send(html("<h1>About</h1>"));
      case "/redirect-other-site":
        return redirect(`http://other.test:${portB}/landing`);
      case "/redirect-loopback":
        return redirect(`http://127.0.0.1:${portB}/secret`);
      case "/redirect-to-internal-www":
        return redirect(`http://www.site.test:${portA}/landing`);
      case "/landing":
        return send(html("<h1>Landing</h1>"));
      case "/client-redirect":
        return send(
          html(
            `<h1>Client redirect</h1><script>location = "http://other.test:${portB}/secret";</script>`,
          ),
        );
      case "/file-redirect":
        return send(
          html(`<h1>File redirect</h1><script>location = "file:///etc/passwd";</script>`),
        );
      case "/popup":
        return send(
          html(
            `<h1>Popup</h1><script>window.open("http://other.test:${portB}/popup-target");</script>`,
          ),
        );
      case "/dialog":
        return send(html(`<h1>Dialog</h1><script>alert("boo"); confirm("sure?");</script>`));
      case "/download":
        return send("downloaded bytes", 200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="x.bin"',
        });
      case "/hang":
        // Never answers. Used to prove the scan deadline closes everything.
        return;
      case "/images":
        // One image that loads and one that does not. Memory savings must never hide the second.
        return send(
          html(
            `<h1>Images</h1><img id="ok" src="/pixel" alt=""><img id="gone" src="/missing.png" alt="">`,
          ),
        );
      case "/slow-links":
        // Links the checker has to wait for, so the link-check phase lasts long enough to watch.
        return send(
          html(
            `<h1>Slow links</h1>` +
              Array.from({ length: 8 }, (_, i) => `<a href="/slow-link/${i}">slow ${i}</a>`).join(
                " ",
              ),
          ),
        );
      case "/with-error":
        // Has a problem of its own, and links to a page that never answers.
        return send(
          html(
            `<h1>With error</h1><script>console.error("fixture: planted error");</script>` +
              `<nav><a href="/hang">Slow page</a></nav>`,
          ),
        );
      case "/broken-start":
        return send(html(`<h1>Broken</h1><a href="/about">About</a>`), 503);
      case "/action-links":
        // None of these may ever be requested by the scanner.
        return send(
          html(
            `<h1>Actions</h1>` +
              `<nav><a href="/logout">Log out</a> <a href="/account/delete/12">Delete</a> <a href="/checkout">Checkout</a></nav>` +
              `<a href="/about">Fine page</a> <a href="/about?utm_source=x">Same page</a>`,
          ),
        );
      case "/logout":
      case "/account/delete/12":
      case "/checkout":
        // Reaching one of these is a safety failure. The count is checked by the tests.
        return send(html("<h1>ACTION PERFORMED</h1>"));
      case "/many-links":
        return send(
          html(
            `<h1>Many</h1>` +
              Array.from({ length: 130 }, (_, i) => `<a href="/n/${i}">n${i}</a>`).join(" "),
          ),
        );
      case "/offsite-links":
        return send(
          html(
            `<h1>Links</h1><nav><a href="/redirect-other-site">Elsewhere</a> <a href="/about">About</a></nav>`,
          ),
        );
      case "/rebind":
        return send(html(`<h1>Rebind</h1><img src="/pixel" alt="">`));
      case "/pixel":
        res.writeHead(200, { "Content-Type": "image/gif" });
        return void res.end(GIF);
      case "/subresource-internal":
        return send(
          html(
            `<h1>Subresource</h1><img src="http://internal.test:${portA}/pixel-internal" alt="">`,
          ),
        );
      default:
        return send(html("<h1>Not found</h1>"), 404);
    }
  });

  serverA.listen(0, "127.0.0.1");
  serverB.listen(0, "127.0.0.1");
  await Promise.all([once(serverA, "listening"), once(serverB, "listening")]);
  portA = (serverA.address() as AddressInfo).port;
  portB = (serverB.address() as AddressInfo).port;

  return {
    portA,
    portB,
    hitsA,
    hitsB,
    methodsB,
    countA: (path) => hitsA.get(path) ?? 0,
    totalB: () => [...hitsB.values()].reduce((a, b) => a + b, 0),
    close: async () => {
      serverA.closeAllConnections();
      serverB.closeAllConnections();
      await Promise.all([
        new Promise((r) => serverA.close(r)),
        new Promise((r) => serverB.close(r)),
      ]);
    },
  };
}
