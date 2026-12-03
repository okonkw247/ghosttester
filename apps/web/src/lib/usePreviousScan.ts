"use client";

import { useEffect, useState } from "react";
import { compareScans, toStoredScan, type Comparison } from "./exorcism";
import { findPrevious, loadScans, saveScan } from "./history";
import type { Report } from "./types";

/**
 * Compares a finished report with the newest earlier scan of the same address kept in this browser, then keeps this
 * scan for next time. Returns null when there is nothing to compare or storage is unavailable.
 */
export function usePreviousScan(report: Report): Comparison | null {
  const [comparison, setComparison] = useState<Comparison | null>(null);

  useEffect(() => {
    const current = toStoredScan(report);
    const previous = findPrevious(current, loadScans());
    setComparison(previous ? compareScans(previous, current) : null);
    saveScan(current);
  }, [report]);

  return comparison;
}
