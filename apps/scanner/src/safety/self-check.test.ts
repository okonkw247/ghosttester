import { describe, expect, it } from "vitest";
import { runSafetySelfCheck } from "./self-check.js";

describe("runSafetySelfCheck", () => {
  it("passes with the real address rule", () => {
    expect(() => runSafetySelfCheck()).not.toThrow();
  });

  it("fails when the rule allows everything, and names what it wrongly allowed", () => {
    expect(() => runSafetySelfCheck(() => true)).toThrow(/Allowed but must block: \[127\.0\.0\.1/);
  });

  it("fails when the rule blocks everything, and names what it wrongly blocked", () => {
    expect(() => runSafetySelfCheck(() => false)).toThrow(/Blocked but must allow: \[8\.8\.8\.8/);
  });

  it("fails when a single dangerous address slips through", () => {
    const leaky = (ip: string) =>
      ip === "169.254.169.254" ||
      ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"].includes(
        ip,
      );
    expect(() => runSafetySelfCheck(leaky)).toThrow(/169\.254\.169\.254/);
  });
});
