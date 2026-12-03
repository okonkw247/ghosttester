import type { ReactNode } from "react";
import type { Comparison, StoredFinding } from "../lib/exorcism";
import { pagePath, SEVERITY } from "../lib/format";
import { GhostSvg } from "./GhostSvg";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "earlier" : d.toLocaleString();
}

function Row({
  finding,
  tag,
  children,
}: {
  finding: StoredFinding;
  tag: string;
  children: ReactNode;
}) {
  const sev = SEVERITY[finding.severity];
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-border bg-surface p-3">
      {children}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 font-mono text-[13px] tracking-wide uppercase">
          <span className="font-semibold text-ghost">{tag}</span>
          <span className={sev.text}>{sev.word}</span>
        </div>
        <p className="mt-1 text-sm font-semibold wrap-anywhere">{finding.title}</p>
        <p className="font-mono text-[13px] break-all text-muted">{pagePath(finding.pageUrl)}</p>
      </div>
    </div>
  );
}

/** Banished findings: a small ghost fades out and a check mark takes its place. */
function BanishedRow({ finding }: { finding: StoredFinding }) {
  return (
    <li className="animate-banish-row opacity-80" data-exorcism="banished">
      <Row finding={finding} tag="Banished">
        <span className="relative mt-0.5 block size-7 shrink-0" aria-hidden="true">
          <span className="absolute inset-0 flex animate-banish-ghost items-center justify-center opacity-0">
            <GhostSvg className="h-6 w-5" />
          </span>
          <svg
            viewBox="0 0 24 24"
            className="absolute inset-0 size-7 animate-banish-check fill-none stroke-ghost"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </span>
      </Row>
    </li>
  );
}

export function ExorcismPanel({ comparison }: { comparison: Comparison }) {
  const { banished, notRechecked, remainingIds, newIds, partial, previous } = comparison;
  return (
    <section aria-labelledby="exorcism-title" className="flex flex-col gap-4">
      <div className="rounded-2xl border border-spirit bg-surface p-4">
        <h2 id="exorcism-title" className="text-lg font-semibold">
          Exorcism report
        </h2>
        <p className="mt-1 text-sm text-muted">
          Compared with your scan from {when(previous.startedAt)}, which found {previous.findings}{" "}
          {previous.findings === 1 ? "problem" : "problems"}.
        </p>
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-sm">
          <li>{banished.length} banished</li>
          <li>{remainingIds.size} still haunting</li>
          <li>{newIds.size} new</li>
          {notRechecked.length > 0 ? <li>{notRechecked.length} not rechecked</li> : null}
        </ul>
        {partial ? (
          <p role="note" className="mt-3 text-sm text-sev-medium">
            This scan did not finish, so nothing can be called banished.
          </p>
        ) : null}
        {notRechecked.length > 0 ? (
          <p className="mt-3 text-sm text-muted">
            Not rechecked means this scan could not tell whether the problem is fixed: it did not
            reach that page, did not finish, or could not check every link.
          </p>
        ) : null}
      </div>

      {banished.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold">Banished</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {banished.map((f) => (
              <BanishedRow key={f.id} finding={f} />
            ))}
          </ul>
        </div>
      ) : null}

      {notRechecked.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold">Not rechecked</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {notRechecked.map((f) => (
              <li key={f.id} data-exorcism="not-rechecked">
                <Row finding={f} tag="Not rechecked">
                  <span className="size-7 shrink-0" aria-hidden="true" />
                </Row>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
