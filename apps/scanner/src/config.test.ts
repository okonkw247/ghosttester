import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("defaults PORT to 8080", () => {
    expect(loadConfig({})).toEqual({ port: 8080 });
  });

  it("reads PORT from the environment", () => {
    expect(loadConfig({ PORT: "10000" })).toEqual({ port: 10000 });
  });

  it.each(["abc", "0", "-1", "70000", "80.5", ""])("rejects PORT=%j", (value) => {
    expect(() => loadConfig({ PORT: value })).toThrow(/Invalid configuration: PORT/);
  });

  it("does not echo the rejected value", () => {
    expect(() => loadConfig({ PORT: "super-secret-value" })).toThrow(/^(?!.*super-secret-value)/s);
  });
});
