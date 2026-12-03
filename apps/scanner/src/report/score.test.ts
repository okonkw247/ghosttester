import { describe, expect, it } from "vitest";
import { computeScore, SCORE_FORMULA, scoreLabel } from "./score.js";

const counts = (critical = 0, high = 0, medium = 0, low = 0) => ({ critical, high, medium, low });

describe("computeScore", () => {
  it("gives 100 and Spotless for no findings", () => {
    expect(computeScore(counts())).toEqual({
      value: 100,
      label: "Spotless",
      formula: SCORE_FORMULA,
      counts: counts(),
    });
  });

  it("weighs critical 20, high 10, medium 4, low 1", () => {
    expect(computeScore(counts(1)).value).toBe(80);
    expect(computeScore(counts(0, 1)).value).toBe(90);
    expect(computeScore(counts(0, 0, 1)).value).toBe(96);
    expect(computeScore(counts(0, 0, 0, 1)).value).toBe(99);
    expect(computeScore(counts(1, 2, 3, 4)).value).toBe(100 - (20 + 20 + 12 + 4));
  });

  it("scores the demo site's three high and three medium findings as 58 Haunted", () => {
    expect(computeScore(counts(0, 3, 3))).toMatchObject({ value: 58, label: "Haunted" });
  });

  it("never goes below 0", () => {
    expect(computeScore(counts(10, 10, 10, 10)).value).toBe(0);
    expect(computeScore(counts(0, 0, 0, 101)).value).toBe(0);
  });

  it("keeps its own copy of the counts", () => {
    const input = counts(0, 1);
    const score = computeScore(input);
    input.high = 99;
    expect(score.counts.high).toBe(1);
  });

  it("states the formula as text", () => {
    expect(SCORE_FORMULA).toBe(
      "100 - (20 x critical + 10 x high + 4 x medium + 1 x low), minimum 0",
    );
  });
});

describe("scoreLabel", () => {
  it.each([
    [100, "Spotless"],
    [90, "Spotless"],
    [89, "A few spooks"],
    [70, "A few spooks"],
    [69, "Haunted"],
    [40, "Haunted"],
    [39, "Cursed"],
    [0, "Cursed"],
  ])("%i is %s", (value, label) => {
    expect(scoreLabel(value)).toBe(label);
  });
});
