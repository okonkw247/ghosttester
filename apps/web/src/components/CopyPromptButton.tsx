"use client";

import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { secondaryButton } from "./ErrorPanel";

export const COPIED_FOR_MS = 2000;

type Mode = "idle" | "copied" | "manual";

/** Copies the fix prompt. If the browser refuses, shows the text selected so the user can copy it by hand. */
export function CopyPromptButton({ prompt }: { prompt: string }) {
  const [mode, setMode] = useState<Mode>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (mode === "manual") {
      area.current?.focus();
      area.current?.select();
    }
  }, [mode]);

  async function onClick() {
    clearTimeout(timer.current);
    const result = await copyText(prompt);
    if (result === "copied") {
      setMode("copied");
      timer.current = setTimeout(() => setMode("idle"), COPIED_FOR_MS);
    } else {
      setMode("manual");
      area.current?.select();
    }
  }

  const disabled = prompt === "";
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        title={disabled ? "No fix prompt for this finding" : undefined}
        className={`${secondaryButton} w-full`}
      >
        {mode === "copied" ? "Copied" : "Copy fix prompt"}
      </button>
      <span role="status" className="sr-only">
        {mode === "copied" ? "Fix prompt copied to the clipboard" : ""}
      </span>
      {mode === "manual" ? (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-sm text-sev-medium">
            Copying did not work in this browser. The prompt is selected below. Copy it by hand
            (Ctrl+C, or Cmd+C on a Mac).
          </p>
          <textarea
            ref={area}
            readOnly
            value={prompt}
            rows={10}
            aria-label="Fix prompt"
            onFocus={(e) => e.currentTarget.select()}
            className="min-h-40 w-full rounded-lg border border-border bg-bg p-3 font-mono text-[13px] text-text"
          />
        </div>
      ) : null}
    </div>
  );
}
