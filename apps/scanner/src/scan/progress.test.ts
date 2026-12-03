import { describe, expect, it } from "vitest";
import { computePercent, START_PERCENT } from "./progress.js";
import { ScanStore } from "../store/scan-store.js";

const p = (pagesDone: number, pagesPlanned: number, linksDone = 0, linksPlanned?: number) =>
  computePercent({ pagesDone, pagesPlanned, linksDone, linksPlanned });

describe("computePercent", () => {
  it("starts at 10 percent before any page is done", () => {
    expect(p(0, 2)).toBe(START_PERCENT);
    expect(p(0, 0)).toBe(START_PERCENT);
  });

  it("gives pages 60 percent of the remaining 90 and the link check 40", () => {
    expect(p(2, 2)).toBe(64); // 10 + 90 x 0.6
    expect(p(1, 2)).toBe(37); // 10 + 90 x 0.3
    expect(p(2, 2, 0, 10)).toBe(64);
    expect(p(2, 2, 5, 10)).toBe(82); // 10 + 90 x (0.6 + 0.2)
  });

  it("is 99 when everything is done, never 100", () => {
    expect(p(2, 2, 10, 10)).toBe(99);
    expect(p(5, 5, 100, 100)).toBe(99);
  });

  it("treats an empty link list as a finished link check", () => {
    expect(p(1, 1, 0, 0)).toBe(99);
    expect(p(2, 2, 0, 0)).toBe(99);
  });

  it("does not count the link check until the list is known", () => {
    expect(p(1, 1, 0, undefined)).toBe(64);
  });

  it("never goes below 10 or above 99, whatever it is given", () => {
    for (const [d, n, ld, lp] of [
      [-5, 2, -1, 4],
      [99, 2, 999, 4],
      [3, 0, 0, 0],
      [0, 0, 5, 0],
      [1, 1, 1, 1],
    ] as const) {
      const value = p(d, n, ld, lp);
      expect(value).toBeGreaterThanOrEqual(10);
      expect(value).toBeLessThanOrEqual(99);
    }
  });

  it("never decreases as work gets done, and moves forward overall", () => {
    const steps = [
      p(0, 4),
      p(1, 4),
      p(2, 4),
      p(3, 4),
      p(4, 4),
      p(4, 4, 0, 40),
      p(4, 4, 10, 40),
      p(4, 4, 20, 40),
      p(4, 4, 40, 40),
    ];
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(steps.at(-1)).toBeGreaterThan(steps[0]!);
    expect(new Set(steps).size).toBeGreaterThan(5);
  });

  it("an estimate that shrinks part way (a page is skipped) can lower the raw value, but the store keeps it from going down", () => {
    const raw = [p(1, 5), p(1, 2)]; // pagesPlanned fell from 5 to 2, so the raw fraction rose, not fell
    expect(raw[1]!).toBeGreaterThanOrEqual(raw[0]!);
    const fall = [p(2, 2), p(2, 5)]; // planned grew: the raw value falls
    expect(fall[1]!).toBeLessThan(fall[0]!);
    const store = new ScanStore({ ttlMs: 60_000 });
    const id = store.create();
    for (const percent of fall) store.setProgress(id, { percent });
    expect(store.snapshot(id)!.progress.percent).toBe(fall[0]);
  });
});
