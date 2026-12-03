export interface ProgressInputs {
  /** Pages finished, including the start page. */
  pagesDone: number;
  /** Pages the scan expects to visit in total. Starts at the page limit and shrinks to the real plan. */
  pagesPlanned: number;
  /** Links checked so far. */
  linksDone: number;
  /** Links to check. `undefined` until the pages are done and the list is known. */
  linksPlanned: number | undefined;
}

/** The scan is always at least this far along once it is running. */
export const START_PERCENT = 10;

const PAGES_WEIGHT = 0.6;
const LINKS_WEIGHT = 0.4;

function fraction(done: number, planned: number): number {
  if (planned <= 0) return 0;
  return Math.max(0, Math.min(1, done / planned));
}

/**
 * How far along a scan is, 10 to 99. (100 is only ever set by the store when the scan is done.)
 * Pages count for 60 percent and the link check for 40, on top of a 10 percent start. Because the number of
 * pages and links is only known part way through, the caller passes the best estimate so far, and the store
 * never lets the percentage go down.
 */
export function computePercent(input: ProgressInputs): number {
  const pages = fraction(input.pagesDone, input.pagesPlanned);
  // Until the list of links is known the link check has not started. With nothing to check it is already done.
  const links =
    input.linksPlanned === undefined
      ? 0
      : input.linksPlanned === 0
        ? 1
        : fraction(input.linksDone, input.linksPlanned);
  const percent = Math.round(
    START_PERCENT + (100 - START_PERCENT) * (PAGES_WEIGHT * pages + LINKS_WEIGHT * links),
  );
  return Math.max(START_PERCENT, Math.min(99, percent));
}
