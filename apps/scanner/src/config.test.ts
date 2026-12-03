import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig defaults", () => {
  it("uses the documented defaults", () => {
    expect(loadConfig({})).toEqual({
      port: 8080,
      allowedOrigins: [],
      trustProxyHops: 1,
      scanRateLimitPerHour: 6,
      readRateLimitPerMinute: 240,
      scanTimeoutMs: 90_000,
      resultTtlMs: 1_800_000,
    });
  });

  it("allows no browser origin by default (fail closed)", () => {
    expect(loadConfig({}).allowedOrigins).toEqual([]);
  });
});

describe("loadConfig values", () => {
  it("reads every setting from the environment", () => {
    expect(
      loadConfig({
        PORT: "10000",
        ALLOWED_ORIGINS: "https://app.example.com",
        TRUST_PROXY_HOPS: "2",
        SCAN_RATE_LIMIT_PER_HOUR: "3",
        READ_RATE_LIMIT_PER_MINUTE: "100",
        SCAN_TIMEOUT_MS: "60000",
        RESULT_TTL_MS: "120000",
        RENDER_GIT_COMMIT: "5fff9530abcdef",
      }),
    ).toEqual({
      port: 10000,
      allowedOrigins: ["https://app.example.com"],
      trustProxyHops: 2,
      scanRateLimitPerHour: 3,
      readRateLimitPerMinute: 100,
      scanTimeoutMs: 60_000,
      resultTtlMs: 120_000,
      commit: "5fff953",
    });
  });

  it("accepts TRUST_PROXY_HOPS=0", () => {
    expect(loadConfig({ TRUST_PROXY_HOPS: "0" }).trustProxyHops).toBe(0);
  });
});

describe("loadConfig ALLOWED_ORIGINS", () => {
  it("parses a comma-separated list, trims, drops empties and duplicates", () => {
    expect(
      loadConfig({
        ALLOWED_ORIGINS: " https://a.example.com , http://localhost:3000,,https://a.example.com ",
      }).allowedOrigins,
    ).toEqual(["https://a.example.com", "http://localhost:3000"]);
  });

  it.each([
    "*",
    "https://*.example.com",
    "example.com",
    "https://example.com/",
    "https://example.com/path",
    "https://example.com?x=1",
    "ftp://example.com",
    "null",
    "https://",
    "https://user@example.com",
    "https://a.example.com, *",
  ])("rejects %j", (value) => {
    expect(() => loadConfig({ ALLOWED_ORIGINS: value })).toThrow(
      /Invalid configuration: ALLOWED_ORIGINS/,
    );
  });

  it("does not echo the rejected value", () => {
    expect(() => loadConfig({ ALLOWED_ORIGINS: "https://s3cr3t.example.com/x" })).toThrow(
      /^(?!.*s3cr3t)/s,
    );
  });
});

describe("loadConfig rejects bad numbers", () => {
  it.each([
    ["PORT", "abc"],
    ["PORT", "0"],
    ["PORT", "70000"],
    ["PORT", "80.5"],
    ["PORT", ""],
    ["TRUST_PROXY_HOPS", "-1"],
    ["TRUST_PROXY_HOPS", "6"],
    ["TRUST_PROXY_HOPS", "x"],
    ["SCAN_RATE_LIMIT_PER_HOUR", "0"],
    ["SCAN_RATE_LIMIT_PER_HOUR", "100000"],
    ["READ_RATE_LIMIT_PER_MINUTE", "1"],
    ["SCAN_TIMEOUT_MS", "100"],
    ["SCAN_TIMEOUT_MS", "9999999"],
    ["RESULT_TTL_MS", "5"],
  ])("rejects %s=%j", (name, value) => {
    expect(() => loadConfig({ [name]: value })).toThrow(
      new RegExp(`Invalid configuration: ${name}`),
    );
  });

  it("does not echo the rejected value", () => {
    expect(() => loadConfig({ PORT: "super-secret-value" })).toThrow(/^(?!.*super-secret-value)/s);
  });
});
