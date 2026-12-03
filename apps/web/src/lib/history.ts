import { addressKey, type StoredFinding, type StoredScan } from "./exorcism";
import type { FindingKind, Severity } from "./types";

export const STORAGE_KEY = "ghosttester.history.v1";
export const MAX_PER_ADDRESS = 3;
export const MAX_TOTAL = 30;

const MAX_TEXT = 300;
/** The scanner accepts addresses up to 2048 characters, and a cut-off address would never match the live report. */
const MAX_URL = 2200;
const MAX_FINDINGS = 200;
const MAX_PAGES = 20;

const KINDS: readonly string[] = [
  "broken_link",
  "console_error",
  "page_error",
  "failed_request",
  "page_load_failed",
  "dead_button",
];
const SEVERITIES: readonly string[] = ["critical", "high", "medium", "low"];

function getStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined; // blocked by the browser
  }
}

const text = (v: unknown, max = MAX_TEXT): string | undefined =>
  typeof v === "string" ? v.slice(0, max) : undefined;

function readFinding(v: unknown): StoredFinding | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const id = text(o.id);
  const title = text(o.title);
  const pageUrl = text(o.pageUrl, MAX_URL);
  if (!id || title === undefined || pageUrl === undefined) return undefined;
  if (typeof o.kind !== "string" || !KINDS.includes(o.kind)) return undefined;
  if (typeof o.severity !== "string" || !SEVERITIES.includes(o.severity)) return undefined;
  return { id, kind: o.kind as FindingKind, severity: o.severity as Severity, title, pageUrl };
}

/** Anything from storage is untrusted. A malformed scan is dropped, never repaired. */
function readScan(v: unknown): StoredScan | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const scanId = text(o.scanId);
  const targetUrl = text(o.targetUrl, MAX_URL);
  const startedAt = text(o.startedAt);
  if (!scanId || !targetUrl || !startedAt || Number.isNaN(Date.parse(startedAt))) return undefined;
  if (typeof o.completed !== "boolean") return undefined;
  if (!Array.isArray(o.pagesVisited) || o.pagesVisited.length > MAX_PAGES) return undefined;
  if (!Array.isArray(o.findings) || o.findings.length > MAX_FINDINGS) return undefined;
  if (typeof o.linksChecked !== "number" || !Number.isFinite(o.linksChecked)) return undefined;
  const notChecked = o.linksNotChecked;
  if (notChecked !== null && !(typeof notChecked === "number" && Number.isFinite(notChecked))) {
    return undefined;
  }
  const pagesVisited: string[] = [];
  for (const p of o.pagesVisited) {
    const page = text(p, MAX_URL);
    if (page === undefined) return undefined;
    pagesVisited.push(page);
  }
  const findings: StoredFinding[] = [];
  for (const f of o.findings) {
    const finding = readFinding(f);
    if (!finding) return undefined;
    findings.push(finding);
  }
  return {
    scanId,
    targetUrl,
    startedAt,
    completed: o.completed,
    pagesVisited,
    linksChecked: o.linksChecked,
    linksNotChecked: notChecked,
    findings,
  };
}

/** Every saved scan that passes validation. Empty when storage is missing, blocked or damaged. */
export function loadScans(storage: Storage | undefined = getStorage()): StoredScan[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return [];
    const scans = (parsed as { scans?: unknown }).scans;
    if (!Array.isArray(scans)) return [];
    return scans.map(readScan).filter((s): s is StoredScan => s !== undefined);
  } catch {
    return [];
  }
}

const time = (s: StoredScan) => Date.parse(s.startedAt);

/** The newest finished scan of the same address that started before `current`. */
export function findPrevious(
  current: StoredScan,
  scans: readonly StoredScan[],
): StoredScan | undefined {
  const key = addressKey(current.targetUrl);
  return scans
    .filter(
      (s) =>
        s.scanId !== current.scanId &&
        s.completed &&
        addressKey(s.targetUrl) === key &&
        time(s) < time(current),
    )
    .sort((a, b) => time(b) - time(a))[0];
}

/**
 * Saves a finished scan. A partial scan is never saved, so it can never become the baseline.
 * Saving the same scan again replaces it. Returns false when nothing was saved.
 */
export function saveScan(scan: StoredScan, storage: Storage | undefined = getStorage()): boolean {
  if (!storage || !scan.completed) return false;
  try {
    const all = loadScans(storage).filter((s) => s.scanId !== scan.scanId);
    all.push(scan);
    all.sort((a, b) => time(b) - time(a));
    const perAddress = new Map<string, number>();
    const kept = all.filter((s) => {
      const key = addressKey(s.targetUrl);
      const n = (perAddress.get(key) ?? 0) + 1;
      perAddress.set(key, n);
      return n <= MAX_PER_ADDRESS;
    });
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, scans: kept.slice(0, MAX_TOTAL) }));
    return true;
  } catch {
    return false; // storage full or blocked: no history, no error
  }
}
