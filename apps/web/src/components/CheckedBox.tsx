import { formatDuration, pagePath, plural } from "../lib/format";
import type { FindingKind, Report } from "../lib/types";

/** The scanner checks at most this many links per scan (`MAX_LINKS` in the scanner). */
export const LINK_LIMIT = 100;

const CHECKS: { kind: FindingKind; label: string }[] = [
  { kind: "broken_link", label: "Broken links" },
  { kind: "console_error", label: "Console errors" },
  { kind: "page_error", label: "Uncaught page errors" },
  { kind: "failed_request", label: "Failed requests (images, scripts, data)" },
];

function found(count: number): string {
  return count === 0 ? "none found" : `${plural(count, "problem")} found`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="font-semibold">{label}</h3>
      <div className="mt-1 text-muted">{children}</div>
    </div>
  );
}

/**
 * What this scan did and did not look at. Every number comes from the report. The only fixed text is the list of
 * things the ghost never does (click, submit forms, log in), which is a rule of the scanner, not a measurement.
 */
export function CheckedBox({ report, pagesMax }: { report: Report; pagesMax?: number }) {
  const { stats } = report;
  const count = (kind: FindingKind) => report.findings.filter((f) => f.kind === kind).length;
  const startFailed = report.stopReason === "start_page_failed";
  const notChecked = stats.linksNotChecked;

  const ended = report.completed
    ? `Finished in ${formatDuration(report.durationMs)}.`
    : report.stopReason === "timeout"
      ? `Stopped early after ${formatDuration(report.durationMs)} because the scan ran out of time.`
      : "Stopped early because the first page did not load.";

  return (
    <section
      aria-labelledby="checked-title"
      className="rounded-2xl border border-border bg-surface p-4 text-sm"
    >
      <h2 id="checked-title" className="text-base font-semibold">
        What the ghost checked
      </h2>
      <p className="mt-1 text-muted">{ended}</p>

      <div className="mt-3 flex flex-col gap-3">
        <Row label={`Pages visited: ${report.pagesVisited.length}`}>
          {report.pagesVisited.length > 0 ? (
            <ul className="font-mono text-[13px] wrap-anywhere">
              {report.pagesVisited.map((p) => (
                <li key={p}>{pagePath(p)}</li>
              ))}
            </ul>
          ) : (
            <p>None.</p>
          )}
        </Row>

        <Row label={`Links checked: ${stats.linksChecked}`}>
          {notChecked !== undefined && notChecked > 0 ? (
            <p>
              {plural(notChecked, "link")} got no answer: more than {LINK_LIMIT} on the pages, or
              the check timed out.
            </p>
          ) : (
            <p>
              {stats.linksChecked === 0
                ? "No links were checked."
                : "Every link the ghost found on the visited pages."}
            </p>
          )}
        </Row>

        <Row label="Checks run">
          {startFailed ? (
            <p>The first page did not load, so the other checks did not run.</p>
          ) : (
            <ul className="list-disc pl-5">
              {CHECKS.map((c) => (
                <li key={c.kind}>
                  {c.label}: {found(count(c.kind))}
                </li>
              ))}
              {count("page_load_failed") > 0 ? (
                <li>Pages that failed to load: {count("page_load_failed")}</li>
              ) : null}
            </ul>
          )}
          {!report.completed && !startFailed ? (
            <p className="mt-1">These checks may be incomplete because the scan stopped early.</p>
          ) : null}
        </Row>

        <Row label="Not checked">
          <ul className="list-disc pl-5">
            <li>
              {stats.clicks === 0
                ? "Buttons: no clicks. The ghost only looks at pages."
                : `Buttons: ${plural(stats.clicks, "click")} only.`}
            </li>
            <li>
              Forms and logins: never submitted or used, so pages behind a login are not seen.
            </li>
            <li>
              {pagesMax !== undefined
                ? `Pages: at most ${pagesMax} per scan, so other pages were not visited.`
                : "Pages: a scan visits a limited number of pages, so other pages were not visited."}
            </li>
          </ul>
        </Row>
      </div>
    </section>
  );
}
