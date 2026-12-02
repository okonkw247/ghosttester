import { describe, expect, it } from "vitest";
import { decideRequest, isSameSite, siteKey } from "./request-policy.js";

describe("siteKey / isSameSite", () => {
  it("folds case, trailing dots and a leading www", () => {
    expect(siteKey("WWW.Example.COM.")).toBe("example.com");
    expect(isSameSite("www.example.com", "example.com")).toBe(true);
    expect(isSameSite("example.com", "WWW.EXAMPLE.COM")).toBe(true);
  });

  it.each([
    ["example.com", "evil.com"],
    ["example.com", "example.com.evil.com"],
    ["example.com", "sub.example.com"],
    ["example.com", "notexample.com"],
    ["example.com", "wwwexample.com"],
    ["www.example.com", "www2.example.com"],
  ])("%s and %s are different sites", (a, b) => {
    expect(isSameSite(a, b)).toBe(false);
  });
});

describe("decideRequest", () => {
  const startHost = "example.com";
  const nav = (url: string) => decideRequest({ url, isMainFrameNavigation: true, startHost });
  const sub = (url: string) => decideRequest({ url, isMainFrameNavigation: false, startHost });

  it("allows same-site navigation, including www", () => {
    expect(nav("https://example.com/a")).toEqual({ action: "allow" });
    expect(nav("https://www.example.com/a")).toEqual({ action: "allow" });
    expect(nav("http://example.com/a")).toEqual({ action: "allow" });
  });

  it("blocks off-site top-level navigation and names the host", () => {
    expect(nav("https://evil.com/")).toEqual({
      action: "block",
      reason: "offsite_navigation",
      host: "evil.com",
    });
    expect(nav("https://example.com.evil.com/")).toMatchObject({ reason: "offsite_navigation" });
    expect(nav("http://127.0.0.1:8080/")).toMatchObject({
      reason: "offsite_navigation",
      host: "127.0.0.1:8080",
    });
  });

  it("allows third-party subresources and iframes", () => {
    expect(sub("https://cdn.other.com/app.js")).toEqual({ action: "allow" });
    expect(sub("https://www.youtube.com/embed/x")).toEqual({ action: "allow" });
  });

  it.each([
    "file:///etc/passwd",
    "ftp://example.com/x",
    "chrome://version",
    "chrome-extension://abc/x",
    "view-source:https://example.com",
    "javascript:alert(1)",
    "gopher://example.com/",
    "ws://example.com/",
    "not a url",
    "",
  ])("blocks %j for subresources by scheme", (url) => {
    expect(sub(url)).toMatchObject({ action: "block", reason: "scheme" });
  });

  it.each(["data:text/html,hi", "blob:https://example.com/uuid", "about:blank"])(
    "allows %s as a subresource (no network involved) but never as a top-level navigation",
    (url) => {
      expect(sub(url)).toEqual({ action: "allow" });
      expect(nav(url)).toMatchObject({ action: "block", reason: "scheme" });
    },
  );

  it("blocks file: even as top-level navigation", () => {
    expect(nav("file:///etc/passwd")).toMatchObject({ action: "block", reason: "scheme" });
  });
});
