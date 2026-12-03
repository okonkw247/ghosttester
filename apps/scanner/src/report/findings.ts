import { createHash } from "node:crypto";
import type { Finding, FindingKind, Severity } from "../types.js";
import { buildFixPrompt } from "./fix-prompt.js";
import { cleanBlock, cleanLine, displayUrl } from "./sanitize.js";

/**
 * A problem the detectors saw, before duplicates are merged and before it has a title and steps.
 * All text is cleaned when the finding is built, so detectors may pass raw strings.
 */
export interface Candidate {
  kind: FindingKind;
  severity: Severity;
  /** Two candidates with the same key are the same problem. */
  key: string;
  /** Page where it happened (for a broken link, the page the link was found on). */
  pageUrl: string;
  screenshotId: string;
  /** The main error text. */
  message: string;
  status?: number;
  /** The URL the problem is about: the link target or the request URL. */
  url?: string;
  stack?: string;
  method?: string;
  /** Text of the link, for broken links. */
  linkText?: string;
  /** Why a request or link failed when there is no status, such as "the host name could not be found". */
  failure?: string;
  /** How many times it happened. Defaults to 1. */
  occurrences?: number;
}

export const SEVERITY_ORDER: readonly Severity[] = ["critical", "high", "medium", "low"];

const RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** What "fixed" looks like, per kind. Shown on the report and reused by the fix prompts in task 7. */
export const EXPECTED: Record<FindingKind, string> = {
  broken_link:
    "The link goes to a working page (status 200-399). Fix the URL, add the missing page, or add a redirect.",
  console_error: "The page loads and runs with no errors in the browser console.",
  page_error: "No uncaught exception occurs on this page.",
  failed_request: "The request succeeds, or the page no longer makes it.",
  page_load_failed: "The page loads with status 200.",
  dead_button:
    "Clicking the button visibly does something: navigates, opens or changes content, or sends a request. If it is meant to be disabled, mark it disabled.",
};

export interface MergedCandidate extends Candidate {
  occurrences: number;
}

/** Merge candidates with the same key into one, adding up their occurrences. The first one's details win. */
export function mergeCandidates(candidates: readonly Candidate[]): MergedCandidate[] {
  const merged = new Map<string, MergedCandidate>();
  for (const candidate of candidates) {
    const count = candidate.occurrences ?? 1;
    const existing = merged.get(candidate.key);
    if (existing) {
      existing.occurrences += count;
    } else {
      merged.set(candidate.key, { ...candidate, occurrences: count });
    }
  }
  return [...merged.values()];
}

/** A short, stable id: the same problem gets the same id on every scan. */
export function findingId(key: string): string {
  return createHash("sha1").update(key).digest("base64url").slice(0, 10);
}

function statusText(c: Candidate): string {
  if (c.status !== undefined) return `status ${c.status}`;
  return cleanLine(c.failure ?? "it could not be reached", 120);
}

/** Title, numbered-step text and error details for one merged candidate. Every site-supplied string is cleaned. */
export function describe(c: MergedCandidate): Pick<Finding, "title" | "steps" | "error"> {
  const page = cleanLine(c.pageUrl, 300);
  const message = cleanLine(c.message, 300);
  const url = c.url !== undefined ? cleanLine(c.url, 300) : undefined;
  const error: Finding["error"] = { message };
  if (c.status !== undefined) error.status = c.status;
  if (url !== undefined) error.url = url;
  if (c.stack) error.stack = cleanBlock(c.stack, 1000);

  switch (c.kind) {
    case "broken_link": {
      const text = cleanLine(c.linkText || url || "", 120);
      return {
        title: `Broken link: ${displayUrl(c.url ?? "", 70)} (${c.status !== undefined ? c.status : "cannot be reached"})`,
        steps: [
          `Open ${page}`,
          text ? `Find the link "${text}"` : "Find the link",
          `Follow it to ${url ?? "its address"}`,
          c.status !== undefined ? `The server answers ${c.status}` : `It fails: ${statusText(c)}`,
        ],
        error,
      };
    }
    case "console_error":
      return {
        title: `Console error: ${cleanLine(c.message, 80)}`,
        steps: [
          `Open ${page}`,
          "Open the browser console",
          `The console shows an error: ${message}`,
        ],
        error,
      };
    case "page_error":
      return {
        title: `Uncaught error: ${cleanLine(c.message, 80)}`,
        steps: [
          `Open ${page}`,
          "Open the browser console",
          `The page throws an uncaught error: ${message}`,
        ],
        error,
      };
    case "failed_request":
      return {
        title: `Failed request (${c.status !== undefined ? c.status : cleanLine(c.failure ?? "no response", 40)}): ${displayUrl(c.url ?? "", 70)}`,
        steps: [
          `Open ${page}`,
          "Watch the network requests",
          `${cleanLine(c.method ?? "GET", 10)} ${url ?? "a request"} ${c.status !== undefined ? `answers ${c.status}` : `fails: ${statusText(c)}`}`,
        ],
        error,
      };
    case "page_load_failed":
      return {
        title: `Page failed to load${c.status !== undefined ? ` (${c.status})` : ""}`,
        steps: [
          `Open ${page}`,
          c.status !== undefined ? `The server answers ${c.status}` : `It fails: ${statusText(c)}`,
        ],
        error,
      };
    case "dead_button":
      return {
        title: `Button does nothing: ${cleanLine(c.linkText ?? c.message, 60)}`,
        steps: [
          `Open ${page}`,
          `Click "${cleanLine(c.linkText ?? "", 60)}"`,
          "Nothing visibly happens",
        ],
        error,
      };
  }
}

/** Findings in report order: most severe first, then the most frequent, then by title so the order is stable. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      b.occurrences - a.occurrences ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * Candidates to findings: merge duplicates, add title, steps, expected text and fix prompt, sort.
 */
export function buildFindings(candidates: readonly Candidate[]): Finding[] {
  const findings = mergeCandidates(candidates).map((c): Finding => {
    const text = describe(c);
    const finding: Omit<Finding, "fixPrompt"> = {
      id: findingId(c.key),
      kind: c.kind,
      severity: c.severity,
      confidence: "confirmed",
      title: text.title,
      pageUrl: cleanLine(c.pageUrl, 300),
      steps: text.steps,
      error: text.error,
      expected: EXPECTED[c.kind],
      screenshotId: c.screenshotId,
      occurrences: c.occurrences,
    };
    return { ...finding, fixPrompt: buildFixPrompt(finding) };
  });
  return sortFindings(findings);
}

export function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity]++;
  return counts;
}
