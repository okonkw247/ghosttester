"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getScan, type GetScanResult } from "./api";
import type { ScanSnapshot } from "./types";

export const POLL_INTERVAL_MS = 2000;
export const MAX_CONSECUTIVE_FAILURES = 3;

export type PollState =
  | { status: "loading" }
  | { status: "scanning"; snapshot: ScanSnapshot }
  | { status: "done"; snapshot: ScanSnapshot }
  | { status: "failed"; snapshot: ScanSnapshot }
  | { status: "expired" }
  | { status: "unreachable" };

type Fetcher = (id: string, signal: AbortSignal) => Promise<GetScanResult>;

/**
 * Polls `GET /api/scans/{id}`. Every response is a full snapshot and replaces the state.
 * One request at a time, next poll 2 s after the previous answer. Stops on done, failed,
 * 404, unmount, or 3 failures in a row.
 */
export function usePollScan(id: string, fetcher: Fetcher = getScan) {
  const [state, setState] = useState<PollState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const lastSnapshot = useRef<ScanSnapshot | undefined>(undefined);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const controller = new AbortController();

    const poll = async (): Promise<void> => {
      try {
        const result = await fetcherRef.current(id, controller.signal);
        if (stopped) return;
        failures = 0;
        if (result.kind === "not_found") {
          setState({ status: "expired" });
          return;
        }
        const snapshot = result.snapshot;
        lastSnapshot.current = snapshot;
        if (snapshot.status === "done") {
          setState({ status: "done", snapshot });
        } else if (snapshot.status === "failed") {
          setState({ status: "failed", snapshot });
        } else {
          setState({ status: "scanning", snapshot });
          timer = setTimeout(poll, POLL_INTERVAL_MS);
        }
      } catch {
        if (stopped) return;
        failures += 1;
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          setState({ status: "unreachable" });
          return;
        }
        timer = setTimeout(poll, POLL_INTERVAL_MS);
      }
    };

    void poll();

    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    };
  }, [id, attempt]);

  /** Resets the failure counter and polls once straight away. */
  const retry = useCallback(() => {
    const last = lastSnapshot.current;
    setState(last ? { status: "scanning", snapshot: last } : { status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  return { state, retry };
}
