"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, createScan, wakeScanner } from "../lib/api";
import { normalizeUrl } from "../lib/normalize-url";
import { GhostSvg } from "./GhostSvg";
import { Shell } from "./Shell";

/** After this long without an answer the host is probably asleep. Render Free takes about 33 s. */
export const WAKING_AFTER_MS = 3000;

type Phase = "idle" | "sending" | "waking";

export function HomeScreen({ initialUrl = "" }: { initialUrl?: string }) {
  const router = useRouter();
  const [url, setUrl] = useState(initialUrl);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const wakingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    wakeScanner();
    return () => {
      controller.current?.abort();
      clearTimeout(wakingTimer.current);
    };
  }, []);

  const target = normalizeUrl(url);
  const busy = phase !== "idle";
  const canSubmit = target !== "" && consent && !busy;
  const hint = busy
    ? null
    : target === ""
      ? "Paste a website address to begin."
      : !consent
        ? "Tick the box to confirm you may test this site."
        : null;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setPhase("sending");
    const abort = new AbortController();
    controller.current = abort;
    wakingTimer.current = setTimeout(() => setPhase("waking"), WAKING_AFTER_MS);
    try {
      const { scanId } = await createScan(target, { signal: abort.signal });
      router.push(`/scan/${encodeURIComponent(scanId)}`);
      // Stay in the sending state until the route changes, so a double click cannot start a second scan.
    } catch (err) {
      if (abort.signal.aborted) return;
      clearTimeout(wakingTimer.current);
      setPhase("idle");
      setError(
        err instanceof ApiError ? err.message : "Something went wrong. Try again in a moment.",
      );
    }
  }

  return (
    <Shell>
      <div className="flex flex-col items-center pt-6 text-center">
        <div className={phase === "waking" ? "animate-pulse-soft" : "animate-float"}>
          <GhostSvg sleepy={phase === "waking"} />
        </div>
        <h1 className="mt-8 text-4xl leading-tight font-bold tracking-tight text-balance sm:text-5xl">
          Let the ghost find your bugs
        </h1>
        <p className="mt-4 text-muted">Paste a link. Get proof and a fix prompt.</p>

        <form onSubmit={onSubmit} className="mt-8 flex w-full flex-col gap-4 text-left" noValidate>
          <label htmlFor="site-url" className="sr-only">
            Website address
          </label>
          <input
            id="site-url"
            name="url"
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={2048}
            placeholder="https://your-site.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy}
            aria-describedby={error ? "form-error" : undefined}
            aria-invalid={error ? true : undefined}
            className="min-h-12 w-full rounded-xl border border-spirit bg-surface-2 px-4 font-mono text-base text-text placeholder:text-muted disabled:opacity-60"
          />

          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-muted">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              disabled={busy}
              className="size-5 shrink-0 accent-ghost"
            />
            <span>I own this site or have permission to test it</span>
          </label>

          <button
            type="submit"
            disabled={!canSubmit}
            aria-describedby={hint ? "submit-hint" : undefined}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-ghost px-5 text-base font-semibold text-bg shadow-glow transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
          >
            {phase === "waking"
              ? "Waking the ghost…"
              : phase === "sending"
                ? "Releasing…"
                : "Release the ghost"}
          </button>

          {hint ? (
            <p id="submit-hint" className="text-center text-sm text-muted">
              {hint}
            </p>
          ) : null}
        </form>

        {phase === "waking" ? (
          <div
            role="status"
            className="mt-6 w-full rounded-2xl border border-border bg-surface p-4 text-left shadow-glow-soft"
          >
            <p className="font-semibold text-ghost">Waking the ghost…</p>
            <p className="mt-1 text-sm text-muted">
              The scanner sleeps when nobody is using it. Waking up can take up to a minute. Keep
              this page open.
            </p>
          </div>
        ) : null}

        {error ? (
          <p
            id="form-error"
            role="alert"
            className="mt-6 w-full rounded-2xl border border-sev-critical bg-surface p-4 text-left text-sm wrap-anywhere"
          >
            {error}
          </p>
        ) : null}
      </div>
    </Shell>
  );
}
