import { plural } from "../lib/format";
import type { ScanSnapshot } from "../lib/types";
import { GhostSvg } from "./GhostSvg";
import { LatestShot } from "./LatestShot";
import { LogPanel } from "./LogPanel";
import { ProgressBar } from "./ProgressBar";

export function ScanningView({ snapshot }: { snapshot: ScanSnapshot }) {
  const { progress } = snapshot;
  const parts = [`${progress.pagesDone} of ${progress.pagesMax} pages`];
  if (progress.findings > 0) parts.push(plural(progress.findings, "finding"));
  return (
    <section aria-labelledby="scanning-title" className="flex flex-col items-center gap-6 pt-6">
      <div className="animate-float">
        <GhostSvg className="h-16 w-14" />
      </div>
      <h1 id="scanning-title" className="text-2xl font-bold tracking-tight">
        Haunting your site…
      </h1>
      <ProgressBar percent={progress.percent} caption={parts.join(" · ")} />
      <LatestShot scanId={snapshot.id} shotId={snapshot.latestScreenshotId} />
      <LogPanel lines={snapshot.log} />
    </section>
  );
}
