import type { FindingKind, Report, Severity } from "./types";

/** What is kept of one finding between scans. No screenshots, steps, error text or prompts. */
export interface StoredFinding {
  id: string;
  kind: FindingKind;
  severity: Severity;
  title: string;
  pageUrl: string;
}

/** What is kept of one scan. */
export interface StoredScan {
  scanId: string;
  targetUrl: string;
  /** ISO time the scan started. */
  startedAt: string;
  completed: boolean;
  pagesVisited: string[];
  linksChecked: number;
  /** Links with no answer. `null` when the scanner did not say (older reports). */
  linksNotChecked: number | null;
  findings: StoredFinding[];
}

/**
 * A key that is the same for addresses that are the same page or site: no scheme, no fragment, no `www.`,
 * no trailing slash, lower-case host, sorted query. Only used to compare, never to request anything.
 */
export function addressKey(input: string): string {
  try {
    const url = new URL(input);
    const host = url.host.toLowerCase().replace(/^www\./, "");
    let path = url.pathname;
    if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
    url.searchParams.sort();
    const search = url.searchParams.toString();
    return `${host}${path}${search ? `?${search}` : ""}`;
  } catch {
    return input.trim().toLowerCase();
  }
}

export function toStoredScan(report: Report): StoredScan {
  return {
    scanId: report.scanId,
    targetUrl: report.targetUrl,
    startedAt: report.startedAt,
    completed: report.completed,
    pagesVisited: report.pagesVisited,
    linksChecked: report.stats.linksChecked,
    linksNotChecked: report.stats.linksNotChecked ?? null,
    findings: report.findings.map((f) => ({
      id: f.id,
      kind: f.kind,
      severity: f.severity,
      title: f.title,
      pageUrl: f.pageUrl,
    })),
  };
}

export interface Comparison {
  /** The earlier scan that was compared. */
  previous: { scanId: string; startedAt: string; findings: number };
  /** Gone, and the scan checked properly. */
  banished: StoredFinding[];
  /** Gone from the report, but the scan cannot say it is fixed. */
  notRechecked: StoredFinding[];
  /** Ids of findings in the current report that were also in the earlier one. */
  remainingIds: ReadonlySet<string>;
  /** Ids of findings in the current report that were not in the earlier one. */
  newIds: ReadonlySet<string>;
  /** True when the current scan did not finish, so nothing could be called banished. */
  partial: boolean;
}

/**
 * Banished only when ALL hold: the scan finished, it visited the finding's page, and (for a broken link) every link
 * got an answer. Anything else that went missing is "not rechecked": absence of evidence is not a fix.
 */
function canBanish(finding: StoredFinding, current: StoredScan): boolean {
  if (!current.completed) return false;
  const page = addressKey(finding.pageUrl);
  if (!current.pagesVisited.some((p) => addressKey(p) === page)) return false;
  if (finding.kind === "broken_link" && current.linksNotChecked !== 0) return false;
  return true;
}

export function compareScans(previous: StoredScan, current: StoredScan): Comparison {
  const currentIds = new Set(current.findings.map((f) => f.id));
  const previousIds = new Set(previous.findings.map((f) => f.id));
  const banished: StoredFinding[] = [];
  const notRechecked: StoredFinding[] = [];
  for (const finding of previous.findings) {
    if (currentIds.has(finding.id)) continue;
    (canBanish(finding, current) ? banished : notRechecked).push(finding);
  }
  return {
    previous: {
      scanId: previous.scanId,
      startedAt: previous.startedAt,
      findings: previous.findings.length,
    },
    banished,
    notRechecked,
    remainingIds: new Set(current.findings.filter((f) => previousIds.has(f.id)).map((f) => f.id)),
    newIds: new Set(current.findings.filter((f) => !previousIds.has(f.id)).map((f) => f.id)),
    partial: !current.completed,
  };
}
