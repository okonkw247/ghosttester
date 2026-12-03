import type { Report, Severity } from "../types.js";

export const SCORE_FORMULA = "100 - (20 x critical + 10 x high + 4 x medium + 1 x low), minimum 0";

const WEIGHT: Record<Severity, number> = { critical: 20, high: 10, medium: 4, low: 1 };

/** 90-100 Spotless, 70-89 A few spooks, 40-69 Haunted, 0-39 Cursed. */
export function scoreLabel(value: number): string {
  if (value >= 90) return "Spotless";
  if (value >= 70) return "A few spooks";
  if (value >= 40) return "Haunted";
  return "Cursed";
}

/** Counts are of findings after duplicates are merged. */
export function computeScore(counts: Record<Severity, number>): Report["score"] {
  const penalty =
    WEIGHT.critical * counts.critical +
    WEIGHT.high * counts.high +
    WEIGHT.medium * counts.medium +
    WEIGHT.low * counts.low;
  const value = Math.max(0, 100 - penalty);
  return { value, label: scoreLabel(value), formula: SCORE_FORMULA, counts: { ...counts } };
}
