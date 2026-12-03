import { describe, expect, it } from "vitest";
import { normalizeUrl } from "./normalize-url";

describe("normalizeUrl", () => {
  it("returns an empty string for blank input", () => {
    expect(normalizeUrl("")).toBe("");
    expect(normalizeUrl("   \n ")).toBe("");
  });

  it("adds https when the scheme is missing", () => {
    expect(normalizeUrl("example.com")).toBe("https://example.com");
    expect(normalizeUrl("www.example.com/a?b=1")).toBe("https://www.example.com/a?b=1");
    expect(normalizeUrl("localhost:3000")).toBe("https://localhost:3000");
  });

  it("trims whitespace", () => {
    expect(normalizeUrl("  https://example.com/  ")).toBe("https://example.com/");
  });

  it("keeps an existing scheme, even one the scanner will refuse", () => {
    expect(normalizeUrl("http://example.com")).toBe("http://example.com");
    expect(normalizeUrl("HTTPS://Example.com")).toBe("HTTPS://Example.com");
    expect(normalizeUrl("ftp://example.com")).toBe("ftp://example.com");
  });

  it("completes a protocol-relative address", () => {
    expect(normalizeUrl("//example.com")).toBe("https://example.com");
  });
});
