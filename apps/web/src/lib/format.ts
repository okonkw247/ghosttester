import type { LogLine, Severity } from "./types";

/** Path and query of a page address, or the raw text when it is not a valid URL. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || "/";
  } catch {
    return url;
  }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 1000)} s`;
}

export function formatClock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Static class names so Tailwind can see them. The word is always shown, never colour alone. */
export const SEVERITY: Record<Severity, { word: string; text: string; border: string }> = {
  critical: { word: "Critical", text: "text-sev-critical", border: "border-l-sev-critical" },
  high: { word: "High", text: "text-sev-high", border: "border-l-sev-high" },
  medium: { word: "Medium", text: "text-sev-medium", border: "border-l-sev-medium" },
  low: { word: "Low", text: "text-sev-low", border: "border-l-sev-low" },
};

export const LOG_LEVEL_WORD: Record<LogLine["level"], string> = {
  info: "",
  warn: "warn",
  block: "blocked",
};
