/**
 * API contract between the scanner and the web app.
 * `apps/web/src/lib/types.ts` is a copy. Change both in the same commit.
 */

export type Severity = "critical" | "high" | "medium" | "low";

export type FindingKind =
  | "broken_link"
  | "console_error"
  | "page_error"
  | "failed_request"
  | "page_load_failed"
  | "dead_button"; // optional task 10 only

export interface Finding {
  id: string;
  kind: FindingKind;
  severity: Severity;
  confidence: "confirmed" | "possible";
  title: string;
  pageUrl: string;
  element?: { tag: string; text?: string; selector: string };
  steps: string[];
  error: { message: string; status?: number; url?: string; stack?: string };
  expected: string;
  screenshotId: string;
  occurrences: number;
  fixPrompt: string;
}

export interface Report {
  scanId: string;
  targetUrl: string;
  startedAt: string; // ISO
  durationMs: number;
  completed: boolean;
  stopReason: "finished" | "timeout" | "start_page_failed";
  pagesVisited: string[];
  stats: {
    pages: number;
    clicks: number;
    linksChecked: number;
    /** Links with no answer (over the 100-link cap, or unverified). Missing in reports from older scanners. */
    linksNotChecked?: number;
  };
  score: {
    value: number;
    label: string;
    formula: string;
    counts: Record<Severity, number>;
  };
  findings: Finding[]; // sorted
}

export type ScanStatus = "running" | "done" | "failed";

export type ScanPhase = "starting" | "visiting" | "checking_links" | "clicking" | "finishing";

export interface Progress {
  /** 0 to 100. Never decreases. 100 only when status is "done". */
  percent: number;
  phase: ScanPhase;
  pagesDone: number;
  pagesMax: number;
  /** Findings so far. */
  findings: number;
}

export interface LogLine {
  /** Increasing per scan. */
  seq: number;
  /** ISO timestamp. */
  ts: string;
  level: "info" | "warn" | "block";
  message: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}

/** What `GET /api/scans/{id}` returns. Always a full snapshot. */
export interface ScanSnapshot {
  id: string;
  status: ScanStatus;
  progress: Progress;
  /** Latest 50 lines, oldest first. */
  log: LogLine[];
  latestScreenshotId?: string;
  /** Only when status is "done". */
  report?: Report;
  /** Only when status is "failed". */
  error?: ApiErrorBody;
}
