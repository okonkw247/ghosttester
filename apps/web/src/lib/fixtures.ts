import type { Finding, Report, ScanSnapshot } from "./types";

/** Test data builders. Nothing here is shown in the app. */
export function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f1",
    kind: "broken_link",
    severity: "high",
    confidence: "confirmed",
    title: "Broken link (404)",
    pageUrl: "https://site.test/",
    steps: ["Open https://site.test/", "Find the link to /gone"],
    error: { message: "Not found", status: 404, url: "https://site.test/gone" },
    expected: "The link opens a real page.",
    screenshotId: "shot1",
    occurrences: 1,
    fixPrompt: "",
    ...overrides,
  };
}

export function makeReport(overrides: Partial<Report> = {}): Report {
  return {
    scanId: "scan-id-0001",
    targetUrl: "https://site.test/",
    startedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 4200,
    completed: true,
    stopReason: "finished",
    pagesVisited: ["https://site.test/"],
    stats: { pages: 1, clicks: 0, linksChecked: 3 },
    score: {
      value: 90,
      label: "Fine",
      formula: "100 - (10 x high)",
      counts: { critical: 0, high: 1, medium: 0, low: 0 },
    },
    findings: [makeFinding()],
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<ScanSnapshot> = {}): ScanSnapshot {
  return {
    id: "scan-id-0001",
    status: "running",
    progress: { percent: 30, phase: "visiting", pagesDone: 1, pagesMax: 2, findings: 0 },
    log: [],
    ...overrides,
  };
}
