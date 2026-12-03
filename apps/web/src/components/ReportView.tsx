"use client";

import Link from "next/link";
import { formatDuration, pagePath, plural } from "../lib/format";
import type { Report, Severity } from "../lib/types";
import { primaryButton } from "./ErrorPanel";
import { usePreviousScan } from "../lib/usePreviousScan";
import { ExorcismPanel } from "./ExorcismPanel";
import { FindingCard } from "./FindingCard";
import { GhostSvg } from "./GhostSvg";
import { ScoreRing } from "./ScoreRing";

const ORDER: Severity[] = ["critical", "high", "medium", "low"];

function partialNote(report: Report): string | null {
  if (report.completed) return null;
  if (report.stopReason === "timeout") {
    return "The scan hit its time limit, so this report may be missing problems.";
  }
  if (report.stopReason === "start_page_failed") {
    return "The ghost could not open the first page, so nothing else was checked.";
  }
  return "The scan stopped early, so this report may be missing problems.";
}

export function ReportView({ report }: { report: Report }) {
  const { score } = report;
  const pending = score.label === "pending";
  const note = partialNote(report);
  const comparison = usePreviousScan(report);
  const again = `/?url=${encodeURIComponent(report.targetUrl)}`;

  return (
    <article aria-labelledby="report-title" className="flex flex-col gap-6 pt-4">
      <h1 id="report-title" className="sr-only">
        Report for {report.targetUrl}
      </h1>

      <section className="flex flex-col items-center gap-4 text-center">
        <ScoreRing value={score.value} label={score.label} pending={pending} />
        <p className="font-mono text-sm text-muted">
          {ORDER.map((s) => `${score.counts[s]} ${s}`).join(" · ")}
        </p>
        {!pending && score.formula ? (
          <p className="font-mono text-xs break-words text-muted">{score.formula}</p>
        ) : null}
        <p className="text-sm text-muted">
          <span className="break-all">{report.targetUrl}</span>
          <br />
          {plural(report.pagesVisited.length, "page")} visited · {formatDuration(report.durationMs)}{" "}
          · {plural(report.stats.linksChecked, "link")} checked
        </p>
      </section>

      {note ? (
        <p role="note" className="rounded-2xl border border-sev-medium bg-surface p-4 text-sm">
          <span className="font-semibold text-sev-medium">Partial scan. </span>
          {note}
        </p>
      ) : null}

      {comparison ? <ExorcismPanel comparison={comparison} /> : null}

      {report.findings.length === 0 ? (
        <section className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface p-6 text-center">
          <GhostSvg className="h-14 w-12" />
          <h2 className="text-xl font-semibold">The ghost found nothing to haunt</h2>
          <p className="text-muted">
            {report.completed
              ? "No broken links, console errors or failed requests turned up on the pages it visited."
              : "Nothing turned up before the scan stopped, but it did not finish."}
          </p>
        </section>
      ) : (
        <section aria-labelledby="findings-title">
          <h2 id="findings-title" className="sr-only">
            Findings
          </h2>
          <ul className="flex flex-col gap-3">
            {report.findings.map((finding) => (
              <FindingCard
                key={finding.id}
                finding={finding}
                scanId={report.scanId}
                status={
                  comparison?.newIds.has(finding.id)
                    ? "new"
                    : comparison?.remainingIds.has(finding.id)
                      ? "remaining"
                      : undefined
                }
              />
            ))}
          </ul>
        </section>
      )}

      {report.pagesVisited.length > 0 ? (
        <section aria-labelledby="pages-title">
          <h2 id="pages-title" className="text-sm font-semibold">
            Pages visited
          </h2>
          <ul className="mt-1 space-y-1 font-mono text-xs break-all text-muted">
            {report.pagesVisited.map((p) => (
              <li key={p}>{pagePath(p)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <Link href={again} className={`${primaryButton} w-full`}>
        Scan again
      </Link>
    </article>
  );
}
