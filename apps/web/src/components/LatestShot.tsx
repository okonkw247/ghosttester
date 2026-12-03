"use client";

import { useState } from "react";
import { screenshotUrl } from "../lib/api";

export function LatestShot({ scanId, shotId }: { scanId: string; shotId?: string }) {
  const [failedId, setFailedId] = useState<string | undefined>(undefined);
  const showImage = shotId !== undefined && failedId !== shotId;
  return (
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl border border-border bg-surface">
      {showImage ? (
        <img
          key={shotId}
          src={screenshotUrl(scanId, shotId)}
          alt="Latest screenshot of the page the ghost is looking at"
          className="h-full w-full object-cover object-top"
          onError={() => setFailedId(shotId)}
        />
      ) : (
        <div className="flex h-full items-center justify-center font-mono text-sm text-muted">
          latest screenshot
        </div>
      )}
    </div>
  );
}
