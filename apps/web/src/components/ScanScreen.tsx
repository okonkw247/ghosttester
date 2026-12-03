"use client";

import Link from "next/link";
import { usePollScan } from "../lib/usePollScan";
import { ErrorPanel, primaryButton, secondaryButton } from "./ErrorPanel";
import { ReportView } from "./ReportView";
import { ScanningView } from "./ScanningView";
import { Shell } from "./Shell";
import { Skeleton } from "./Skeleton";

export function ScanScreen({ id }: { id: string }) {
  const { state, retry } = usePollScan(id);
  const wide = state.status === "done";

  return (
    <Shell wide={wide}>
      {state.status === "loading" ? <Skeleton /> : null}

      {state.status === "scanning" ? <ScanningView snapshot={state.snapshot} /> : null}

      {state.status === "done" ? (
        state.snapshot.report ? (
          <ReportView report={state.snapshot.report} pagesMax={state.snapshot.progress.pagesMax} />
        ) : (
          <ErrorPanel
            title="The report is missing"
            message="The scanner finished but sent no report. Run the scan again."
          >
            <Link href="/" className={primaryButton}>
              Scan again
            </Link>
          </ErrorPanel>
        )
      ) : null}

      {state.status === "failed" ? (
        <ErrorPanel
          title="The scan failed"
          message={
            state.snapshot.error?.message || "The ghost could not finish this scan. Try again."
          }
        >
          <Link href="/" className={primaryButton}>
            Try another site
          </Link>
        </ErrorPanel>
      ) : null}

      {state.status === "expired" ? (
        <ErrorPanel
          title="This report is gone"
          message="Reports are kept for 30 minutes and are lost when the scanner restarts. Run the scan again to get a fresh one."
        >
          <Link href="/" className={primaryButton}>
            Scan again
          </Link>
        </ErrorPanel>
      ) : null}

      {state.status === "unreachable" ? (
        <ErrorPanel
          title="Lost contact with the ghost"
          message="The scanner did not answer three times in a row. It may be waking up or your connection dropped. The scan may still be running."
        >
          <button type="button" onClick={retry} className={primaryButton}>
            Try again
          </button>
          <Link href="/" className={secondaryButton}>
            Back to the start
          </Link>
        </ErrorPanel>
      ) : null}
    </Shell>
  );
}
