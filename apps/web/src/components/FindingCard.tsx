"use client";

import { useState } from "react";
import { screenshotUrl } from "../lib/api";
import { pagePath, SEVERITY } from "../lib/format";
import { visitorImpact } from "../lib/impact";
import type { Finding } from "../lib/types";
import { CopyPromptButton } from "./CopyPromptButton";

/** Every string from the scanned site is rendered as React text, never as HTML. */
export type FindingStatus = "remaining" | "new";

export function FindingCard({
  finding,
  scanId,
  status,
}: {
  finding: Finding;
  scanId: string;
  /** Set by exorcism mode when this report was compared with an earlier scan. */
  status?: FindingStatus;
}) {
  const sev = SEVERITY[finding.severity];
  const [shotFailed, setShotFailed] = useState(false);
  const errorLine = [finding.error.status ? `${finding.error.status}` : "", finding.error.message]
    .filter(Boolean)
    .join(" · ");

  return (
    <li
      className={`rounded-2xl border border-l-4 border-border ${sev.border} bg-surface p-4`}
      data-severity={finding.severity}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[13px] tracking-wide uppercase">
        <span className={`${sev.text} font-semibold`}>{sev.word}</span>
        {status ? (
          <span className="rounded border border-ghost px-1.5 py-0.5 text-ghost">
            {status === "new" ? "New" : "Still haunting"}
          </span>
        ) : null}
        {finding.confidence === "possible" ? (
          <span className="rounded border border-spirit px-1.5 py-0.5 text-spirit">Possible</span>
        ) : null}
        {finding.occurrences > 1 ? (
          <span className="text-muted">× {finding.occurrences}</span>
        ) : null}
      </div>
      <h3 className="mt-2 font-semibold wrap-anywhere">{finding.title}</h3>
      <p className="mt-1 font-mono text-sm break-all text-muted">{pagePath(finding.pageUrl)}</p>
      {errorLine ? (
        <p className="mt-2 rounded-lg bg-bg px-3 py-2 font-mono text-[13px] wrap-anywhere text-text">
          {errorLine}
        </p>
      ) : null}

      <div className="mt-3">
        <h4 className="text-sm font-semibold">What this means for visitors</h4>
        <p className="mt-1 text-sm wrap-anywhere text-muted">{visitorImpact(finding)}</p>
      </div>

      <details className="group mt-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm text-spirit">
          Show evidence
        </summary>
        <div className="mt-2 flex flex-col gap-4">
          {!shotFailed ? (
            <img
              src={screenshotUrl(scanId, finding.screenshotId)}
              alt={`Screenshot of ${pagePath(finding.pageUrl)} where this was found`}
              loading="lazy"
              onError={() => setShotFailed(true)}
              className="w-full rounded-lg border border-border object-cover object-top"
            />
          ) : (
            <p className="text-sm text-muted">The screenshot is no longer available.</p>
          )}
          {finding.steps.length > 0 ? (
            <div>
              <h4 className="text-sm font-semibold">Steps to reproduce</h4>
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm wrap-anywhere text-muted">
                {finding.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>
          ) : null}
          {finding.expected ? (
            <div>
              <h4 className="text-sm font-semibold">Expected</h4>
              <p className="mt-1 text-sm wrap-anywhere text-muted">{finding.expected}</p>
            </div>
          ) : null}
        </div>
      </details>

      <div className="mt-3">
        <CopyPromptButton prompt={finding.fixPrompt} />
      </div>
    </li>
  );
}
