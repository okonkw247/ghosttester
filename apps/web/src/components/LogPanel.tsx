"use client";

import { useEffect, useRef } from "react";
import { formatClock, LOG_LEVEL_WORD } from "../lib/format";
import type { LogLine } from "../lib/types";

const NEAR_BOTTOM_PX = 24;

/** The log as received. Lines are plain text. Sticks to the bottom unless the reader scrolled up. */
export function LogPanel({ lines }: { lines: LogLine[] }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div
      ref={box}
      role="log"
      aria-live="polite"
      aria-label="What the ghost is doing"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
      }}
      className="h-52 w-full overflow-y-auto rounded-2xl border border-border bg-surface p-4 font-mono text-[13px] leading-6"
    >
      {lines.map((line) => {
        const word = LOG_LEVEL_WORD[line.level];
        return (
          <p key={line.seq} className="wrap-anywhere">
            <span className="text-muted">[{formatClock(line.ts)}] </span>
            {word ? (
              <span className={line.level === "block" ? "text-sev-critical" : "text-sev-medium"}>
                {word}:{" "}
              </span>
            ) : null}
            <span>{line.message}</span>
          </p>
        );
      })}
      <span
        aria-hidden="true"
        className="inline-block h-4 w-2 translate-y-0.5 animate-pulse-soft bg-ghost"
      />
    </div>
  );
}
