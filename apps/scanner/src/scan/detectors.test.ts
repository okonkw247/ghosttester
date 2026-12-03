import { describe, expect, it } from "vitest";
import {
  EXTERNAL_IGNORED_STATUSES,
  fromBadResponse,
  fromConsole,
  fromFailedRequest,
  fromLinkResult,
  fromPageError,
  fromStartPageStatus,
  requestSeverity,
  type DetectContext,
} from "./detectors.js";
import type { LinkResult } from "./link-checker.js";
import type { LinkTarget } from "./urls.js";

const ctx: DetectContext = {
  pageUrl: "https://example.com/",
  screenshotId: "shot00000aa",
  startHost: "example.com",
  wasGuardBlocked: () => false,
};

describe("fromConsole (requirement 6)", () => {
  it("turns a console error into a medium console_error", () => {
    const c = fromConsole({ text: "Demo: newsletter widget failed to load" }, ctx)!;
    expect(c).toMatchObject({
      kind: "console_error",
      severity: "medium",
      pageUrl: "https://example.com/",
      screenshotId: "shot00000aa",
      message: "Demo: newsletter widget failed to load",
    });
  });

  it.each([
    "Failed to load resource: the server responded with a status of 404 (Not Found)",
    "Failed to load resource: net::ERR_CONNECTION_REFUSED",
    "  Failed to load resource: net::ERR_BLOCKED_BY_CLIENT",
    "FAILED TO LOAD RESOURCE: x",
  ])(
    "drops the browser's own failed-load note %j, because the request detectors report it",
    (text) => {
      expect(fromConsole({ text }, ctx)).toBeUndefined();
    },
  );

  it("keeps a message that merely mentions a failed resource", () => {
    expect(
      fromConsole({ text: "App: Failed to load resource list from cache" }, ctx),
    ).toBeDefined();
  });

  it("drops empty messages", () => {
    expect(fromConsole({ text: "   \n " }, ctx)).toBeUndefined();
  });

  it("gives the same key to the same message at the same place, even on different pages", () => {
    const loc = { url: "https://example.com/js/home.js?v=1", line: 6, column: 9 };
    const a = fromConsole({ text: "boom", location: loc }, ctx)!;
    const b = fromConsole(
      { text: "boom", location: { ...loc, url: "https://example.com/js/home.js?v=2" } },
      { ...ctx, pageUrl: "https://example.com/other" },
    )!;
    expect(a.key).toBe(b.key);
  });

  it("gives different keys for the same text at different places, or different text at the same place", () => {
    const at = (line: number) => ({ url: "https://example.com/a.js", line, column: 1 });
    expect(fromConsole({ text: "boom", location: at(1) }, ctx)!.key).not.toBe(
      fromConsole({ text: "boom", location: at(2) }, ctx)!.key,
    );
    expect(fromConsole({ text: "one", location: at(1) }, ctx)!.key).not.toBe(
      fromConsole({ text: "two", location: at(1) }, ctx)!.key,
    );
  });

  it("collapses whitespace so a message with different spacing is the same message", () => {
    expect(fromConsole({ text: "a  b\n c" }, ctx)!.key).toBe(
      fromConsole({ text: "a b c" }, ctx)!.key,
    );
  });
});

describe("fromPageError (requirement 6.2)", () => {
  it("is a high page_error with the message and the first stack frames", () => {
    const stack = [
      "TypeError: x is undefined",
      ...Array.from({ length: 9 }, (_, i) => `    at f${i} (https://example.com/a.js:${i}:1)`),
    ].join("\n");
    const c = fromPageError({ message: "x is undefined", stack }, ctx);
    expect(c).toMatchObject({ kind: "page_error", severity: "high", message: "x is undefined" });
    expect(c.stack?.split("\n")).toHaveLength(6); // the header line and five frames
    expect(c.stack).toContain("at f4");
    expect(c.stack).not.toContain("at f5");
  });

  it("works without a stack", () => {
    const c = fromPageError({ message: "plain" }, ctx);
    expect(c.stack).toBeUndefined();
    expect(c.kind).toBe("page_error");
  });

  it("tells two errors with the same text apart by where they were thrown", () => {
    const at = (file: string) => `Error: x\n    at fn (https://example.com/${file}:1:1)`;
    expect(fromPageError({ message: "x", stack: at("a.js") }, ctx).key).not.toBe(
      fromPageError({ message: "x", stack: at("b.js") }, ctx).key,
    );
    expect(fromPageError({ message: "x", stack: at("a.js") }, ctx).key).toBe(
      fromPageError(
        { message: "x", stack: at("a.js") },
        { ...ctx, pageUrl: "https://example.com/other" },
      ).key,
    );
  });
});

describe("requestSeverity (requirement 7.2)", () => {
  it.each([
    ["script", true, "high"],
    ["stylesheet", true, "high"],
    ["fetch", true, "high"],
    ["xhr", true, "high"],
    ["image", true, "medium"],
    ["font", true, "medium"],
    ["media", true, "medium"],
    ["document", true, "medium"], // an iframe
    ["other", true, "medium"],
    ["manifest", true, "medium"],
    ["script", false, "low"],
    ["stylesheet", false, "low"],
    ["fetch", false, "low"],
    ["image", false, "low"],
    ["font", false, "low"],
  ] as const)("%s, same site %s gives %s", (type, sameSite, expected) => {
    expect(requestSeverity(type, sameSite)).toBe(expected);
  });
});

describe("fromBadResponse (requirement 7.1)", () => {
  const response = (over: Partial<Parameters<typeof fromBadResponse>[0]> = {}) => ({
    url: "https://example.com/api/featured",
    status: 404,
    method: "get",
    resourceType: "fetch",
    guardRefused: false,
    ...over,
  });

  it("flags a same-site fetch that answers 404 as a high failed_request", () => {
    expect(fromBadResponse(response(), ctx)).toMatchObject({
      kind: "failed_request",
      severity: "high",
      status: 404,
      method: "GET",
      url: "https://example.com/api/featured",
    });
  });

  it("flags a same-site missing image as medium", () => {
    expect(
      fromBadResponse(
        response({ url: "https://example.com/img/x.png", resourceType: "image" }),
        ctx,
      )?.severity,
    ).toBe("medium");
  });

  it("treats www and the bare domain as the same site", () => {
    expect(
      fromBadResponse(
        response({ url: "https://www.example.com/app.js", resourceType: "script" }),
        ctx,
      )?.severity,
    ).toBe("high");
  });

  it("flags a third-party failure as low, and does not mistake a look-alike host for the site", () => {
    expect(
      fromBadResponse(response({ url: "https://cdn.other.com/x.js", resourceType: "script" }), ctx)
        ?.severity,
    ).toBe("low");
    expect(
      fromBadResponse(
        response({ url: "https://example.com.evil.com/x.js", resourceType: "script" }),
        ctx,
      )?.severity,
    ).toBe("low");
    expect(
      fromBadResponse(
        response({ url: "https://sub.example.com/x.js", resourceType: "script" }),
        ctx,
      )?.severity,
    ).toBe("low");
  });

  it("ignores an answer the scanner's own egress guard produced", () => {
    expect(fromBadResponse(response({ guardRefused: true }), ctx)).toBeUndefined();
  });

  it("merges the same failure with a different query string, and separates different statuses and methods", () => {
    const a = fromBadResponse(response({ url: "https://example.com/api/x?a=1" }), ctx)!;
    const b = fromBadResponse(response({ url: "https://example.com/api/x?b=2" }), ctx)!;
    expect(a.key).toBe(b.key);
    expect(fromBadResponse(response({ status: 500 }), ctx)!.key).not.toBe(
      fromBadResponse(response({ status: 404 }), ctx)!.key,
    );
    expect(fromBadResponse(response({ method: "post" }), ctx)!.key).not.toBe(
      fromBadResponse(response({ method: "get" }), ctx)!.key,
    );
  });

  it("never keeps a query string in the message or url, because it may hold a token", () => {
    const c = fromBadResponse(response({ url: "https://example.com/api/x?token=hunter2" }), ctx)!;
    expect(JSON.stringify(c)).not.toContain("hunter2");
  });
});

describe("fromFailedRequest (requirement 7.1 and 7.3)", () => {
  const failed = (over: Partial<Parameters<typeof fromFailedRequest>[0]> = {}) => ({
    url: "https://example.com/app.js",
    method: "GET",
    resourceType: "script",
    error: "net::ERR_CONNECTION_REFUSED",
    ...over,
  });

  it("flags a connection failure of a same-site script as high", () => {
    expect(fromFailedRequest(failed(), ctx)).toMatchObject({
      kind: "failed_request",
      severity: "high",
      failure: "ERR_CONNECTION_REFUSED",
    });
  });

  it.each(["net::ERR_ABORTED", "net::ERR_BLOCKED_BY_CLIENT", "blockedbyclient"])(
    "ignores %s, which is a cancelled load or the scanner's own abort",
    (error) => {
      expect(fromFailedRequest(failed({ error }), ctx)).toBeUndefined();
    },
  );

  it("ignores a connection the scanner's egress guard refused", () => {
    expect(
      fromFailedRequest(failed({ url: "https://internal.example.net/x.js" }), {
        ...ctx,
        wasGuardBlocked: (h) => h === "internal.example.net",
      }),
    ).toBeUndefined();
  });

  it("flags a third-party failure as low", () => {
    expect(fromFailedRequest(failed({ url: "https://cdn.other.com/x.js" }), ctx)?.severity).toBe(
      "low",
    );
  });

  it("ignores a request with an unparseable URL", () => {
    expect(fromFailedRequest(failed({ url: "not a url" }), ctx)).toBeUndefined();
  });
});

describe("fromLinkResult (requirement 5)", () => {
  const target = (
    url: string,
    internal: boolean,
    pages = ["https://example.com/"],
  ): LinkTarget => ({
    url: new URL(url),
    text: "A link",
    foundOn: pages[0]!,
    pages,
    internal,
  });
  const shot = (page: string) => (page === "https://example.com/" ? "shot00000aa" : undefined);

  it.each([400, 401, 403, 404, 410, 429, 451, 500, 503])(
    "a same-site link answering %d is a high broken_link",
    (status) => {
      const r: LinkResult = {
        target: target("https://example.com/x", true),
        outcome: "status",
        status,
      };
      expect(fromLinkResult(r, shot)).toMatchObject({
        kind: "broken_link",
        severity: "high",
        status,
        pageUrl: "https://example.com/",
        screenshotId: "shot00000aa",
      });
    },
  );

  it.each([404, 410, 500, 502, 503])(
    "an external link answering %d is a medium broken_link",
    (status) => {
      const r: LinkResult = {
        target: target("https://other.org/x", false),
        outcome: "status",
        status,
      };
      expect(fromLinkResult(r, shot)).toMatchObject({ severity: "medium", status });
    },
  );

  it.each([...EXTERNAL_IGNORED_STATUSES, 400, 405, 408, 418, 451])(
    "an external link answering %d is NOT reported",
    (status) => {
      const r: LinkResult = {
        target: target("https://other.org/x", false),
        outcome: "status",
        status,
      };
      expect(fromLinkResult(r, shot)).toBeUndefined();
    },
  );

  it("a link that cannot be reached is broken: high when same-site, medium when external", () => {
    const failed = (internal: boolean): LinkResult => ({
      target: target(internal ? "https://example.com/x" : "https://gone.invalid/", internal),
      outcome: "failed",
      reason: "the host name could not be found",
    });
    expect(fromLinkResult(failed(true), shot)).toMatchObject({
      severity: "high",
      failure: "the host name could not be found",
    });
    expect(fromLinkResult(failed(false), shot)).toMatchObject({
      severity: "medium",
      failure: "the host name could not be found",
    });
    expect(fromLinkResult(failed(false), shot)?.status).toBeUndefined();
  });

  it.each(["ok", "blocked", "unverified"] as const)(
    "a link that is %s is never reported",
    (outcome) => {
      const t = target("https://example.com/x", true);
      const r: LinkResult =
        outcome === "ok"
          ? { target: t, outcome, status: 200 }
          : outcome === "blocked"
            ? { target: t, outcome }
            : { target: t, outcome, reason: "timed out" };
      expect(fromLinkResult(r, shot)).toBeUndefined();
    },
  );

  it("counts the pages that have the link as its occurrences", () => {
    const t = target("https://example.com/x", true, [
      "https://example.com/",
      "https://example.com/b",
      "https://example.com/c",
    ]);
    expect(fromLinkResult({ target: t, outcome: "status", status: 404 }, shot)?.occurrences).toBe(
      3,
    );
  });

  it("names the page where the link was found, and uses that page's screenshot", () => {
    const t = target("https://example.com/x", true, ["https://example.com/features.html"]);
    const c = fromLinkResult({ target: t, outcome: "status", status: 404 }, (p) =>
      p === "https://example.com/features.html" ? "featshot000" : undefined,
    )!;
    expect(c).toMatchObject({
      pageUrl: "https://example.com/features.html",
      screenshotId: "featshot000",
      linkText: "A link",
    });
  });

  it("merges the same broken target found by different checks, but separates different statuses", () => {
    const a = fromLinkResult(
      { target: target("https://example.com/x?a=1", true), outcome: "status", status: 404 },
      shot,
    )!;
    const b = fromLinkResult(
      { target: target("https://example.com/x?b=2", true), outcome: "status", status: 404 },
      shot,
    )!;
    expect(a.key).toBe(b.key);
    expect(
      fromLinkResult(
        { target: target("https://example.com/x", true), outcome: "status", status: 500 },
        shot,
      )!.key,
    ).not.toBe(a.key);
  });
});

describe("fromStartPageStatus (requirement 7.5)", () => {
  it.each([400, 401, 403, 404, 410, 500, 502, 503])(
    "a start page answering %d is a critical page_load_failed",
    (status) => {
      expect(fromStartPageStatus(status, "https://example.com/", "shot00000aa")).toMatchObject({
        kind: "page_load_failed",
        severity: "critical",
        status,
      });
    },
  );

  it.each([200, 204, 301, 304, 399])("a start page answering %d is fine", (status) => {
    expect(fromStartPageStatus(status, "https://example.com/", "shot00000aa")).toBeUndefined();
  });
});
