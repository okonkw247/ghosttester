/**
 * Real Chromium, real network. Opt-in because it needs a browser and internet access:
 *   RUN_BROWSER_TESTS=1 npm test -w apps/scanner
 */
import { describe, expect, it } from "vitest";
import { captureProof } from "../src/proof.js";

describe.skipIf(!process.env["RUN_BROWSER_TESTS"])("captureProof (real browser)", () => {
  it("returns a JPEG of example.com", async () => {
    const image = await captureProof();
    expect([...image.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(image.length).toBeGreaterThan(5_000);
  }, 60_000);
});
