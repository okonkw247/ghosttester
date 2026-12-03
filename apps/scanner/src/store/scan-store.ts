import { randomBytes } from "node:crypto";
import type {
  ApiErrorBody,
  LogLine,
  Progress,
  Report,
  ScanSnapshot,
  ScanStatus,
} from "../types.js";

export const MAX_LOG_LINES = 50;
export const MAX_RECORDS = 20;
export const MAX_SCREENSHOTS = 25;
export const MAX_MESSAGE_LENGTH = 300;

/** 16 random bytes in base64url are 22 characters: 128 bits, unguessable. */
const SCAN_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SHOT_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isScanId(value: string): boolean {
  return SCAN_ID_PATTERN.test(value);
}

export function isShotId(value: string): boolean {
  return SHOT_ID_PATTERN.test(value);
}

interface ScanRecord {
  id: string;
  status: ScanStatus;
  progress: Progress;
  log: LogLine[];
  nextSeq: number;
  latestScreenshotId: string | undefined;
  screenshots: Map<string, Buffer>;
  report: Report | undefined;
  error: ApiErrorBody | undefined;
  createdAt: number;
  finishedAt: number | undefined;
}

export interface ScanStoreOptions {
  /** How long a scan stays available, counted from when it finished. */
  ttlMs: number;
  now?: () => number;
  maxRecords?: number;
}

/** Control characters in a log line are replaced, so scanned text cannot break the UI or the logs. */
function cleanMessage(message: string): string {
  // eslint-disable-next-line no-control-regex
  return message.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * In-memory scan state. No database, nothing persisted.
 * Holds the status snapshot, the report and the screenshots until the TTL passes.
 * There are no subscribers, event IDs or replay: a snapshot is built fresh on every read.
 */
export class ScanStore {
  private readonly records = new Map<string, ScanRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxRecords: number;

  constructor(options: ScanStoreOptions) {
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
    this.maxRecords = options.maxRecords ?? MAX_RECORDS;
  }

  /** Create a new running scan and return its ID. */
  create(): string {
    this.sweep();
    while (this.records.size >= this.maxRecords) {
      if (!this.evictOldestFinished()) break;
    }
    let id = randomBytes(16).toString("base64url");
    while (this.records.has(id)) id = randomBytes(16).toString("base64url");
    this.records.set(id, {
      id,
      status: "running",
      progress: { percent: 0, phase: "starting", pagesDone: 0, pagesMax: 0, findings: 0 },
      log: [],
      nextSeq: 1,
      latestScreenshotId: undefined,
      screenshots: new Map(),
      report: undefined,
      error: undefined,
      createdAt: this.now(),
      finishedAt: undefined,
    });
    return id;
  }

  has(id: string): boolean {
    return this.live(id) !== undefined;
  }

  log(id: string, level: LogLine["level"], message: string): void {
    const rec = this.live(id);
    if (!rec || rec.status !== "running") return;
    rec.log.push({
      seq: rec.nextSeq++,
      ts: new Date(this.now()).toISOString(),
      level,
      message: cleanMessage(message),
    });
    if (rec.log.length > MAX_LOG_LINES) rec.log.splice(0, rec.log.length - MAX_LOG_LINES);
  }

  /** Percent never decreases and stays at 99 or below until the scan is done. */
  setProgress(id: string, patch: Partial<Progress>): void {
    const rec = this.live(id);
    if (!rec || rec.status !== "running") return;
    const { percent, ...rest } = patch;
    Object.assign(rec.progress, rest);
    if (percent !== undefined) {
      const clamped = Math.max(0, Math.min(99, Math.round(percent)));
      rec.progress.percent = Math.max(rec.progress.percent, clamped);
    }
  }

  /** Store a screenshot. Returns its ID, or undefined once the per-scan cap is reached. */
  addScreenshot(id: string, image: Buffer): string | undefined {
    const rec = this.live(id);
    if (!rec || rec.screenshots.size >= MAX_SCREENSHOTS) return undefined;
    let shotId = randomBytes(8).toString("base64url");
    while (rec.screenshots.has(shotId)) shotId = randomBytes(8).toString("base64url");
    rec.screenshots.set(shotId, image);
    rec.latestScreenshotId = shotId;
    return shotId;
  }

  complete(id: string, report: Report): void {
    const rec = this.live(id);
    if (!rec || rec.status !== "running") return;
    rec.status = "done";
    rec.progress.percent = 100;
    rec.report = report;
    rec.finishedAt = this.now();
  }

  fail(id: string, error: ApiErrorBody): void {
    const rec = this.live(id);
    if (!rec || rec.status !== "running") return;
    rec.status = "failed";
    rec.error = { code: error.code, message: cleanMessage(error.message) };
    rec.finishedAt = this.now();
  }

  /** A full snapshot, or undefined when the scan is unknown or expired. */
  snapshot(id: string): ScanSnapshot | undefined {
    const rec = this.live(id);
    if (!rec) return undefined;
    const snapshot: ScanSnapshot = {
      id: rec.id,
      status: rec.status,
      progress: { ...rec.progress },
      log: rec.log.map((line) => ({ ...line })),
    };
    if (rec.latestScreenshotId !== undefined) snapshot.latestScreenshotId = rec.latestScreenshotId;
    if (rec.status === "done" && rec.report) snapshot.report = rec.report;
    if (rec.status === "failed" && rec.error) snapshot.error = { ...rec.error };
    return snapshot;
  }

  screenshot(id: string, shotId: string): Buffer | undefined {
    return this.live(id)?.screenshots.get(shotId);
  }

  /** Remove expired records. Returns how many were removed. */
  sweep(): number {
    let removed = 0;
    for (const [id, rec] of this.records) {
      if (this.expired(rec)) {
        this.records.delete(id);
        removed++;
      }
    }
    return removed;
  }

  /** Run `sweep` on a timer. Returns a function that stops it. The timer never keeps the process alive. */
  startSweeper(intervalMs = 60_000): () => void {
    const timer = setInterval(() => this.sweep(), intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  size(): number {
    return this.records.size;
  }

  private live(id: string): ScanRecord | undefined {
    const rec = this.records.get(id);
    if (!rec) return undefined;
    if (this.expired(rec)) {
      this.records.delete(id);
      return undefined;
    }
    return rec;
  }

  private expired(rec: ScanRecord): boolean {
    return this.now() - (rec.finishedAt ?? rec.createdAt) >= this.ttlMs;
  }

  /** Never evicts a running scan. */
  private evictOldestFinished(): boolean {
    let oldest: ScanRecord | undefined;
    for (const rec of this.records.values()) {
      if (rec.status === "running") continue;
      if (!oldest || rec.createdAt < oldest.createdAt) oldest = rec;
    }
    if (!oldest) return false;
    this.records.delete(oldest.id);
    return true;
  }
}
