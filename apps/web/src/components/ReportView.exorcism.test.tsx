import { render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { StoredScan } from "../lib/exorcism";
import { makeFinding, makeReport } from "../lib/fixtures";
import { loadScans, STORAGE_KEY } from "../lib/history";
import { ReportView } from "./ReportView";

const stored = (over: Partial<StoredScan> = {}): StoredScan => ({
  scanId: "old-scan-0001",
  targetUrl: "https://site.test/",
  startedAt: "2025-12-31T10:00:00.000Z",
  completed: true,
  pagesVisited: ["https://site.test/"],
  linksChecked: 3,
  linksNotChecked: 0,
  findings: [],
  ...over,
});
const sf = (id: string, title: string, pageUrl = "https://site.test/") => ({
  id,
  kind: "console_error" as const,
  severity: "medium" as const,
  title,
  pageUrl,
});
const seed = (...scans: StoredScan[]) =>
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, scans }));

const current = (over = {}, ...ids: string[]) =>
  makeReport({
    stats: { pages: 1, clicks: 0, linksChecked: 3, linksNotChecked: 0 },
    findings: ids.map((id) => makeFinding({ id, kind: "console_error", title: `Title ${id}` })),
    ...over,
  });

beforeEach(() => localStorage.clear());

describe("ReportView exorcism mode", () => {
  it("shows no comparison on the first scan, and saves the report for next time", () => {
    render(<ReportView report={current({}, "a")} />);
    expect(screen.queryByText("Exorcism report")).toBeNull();
    expect(loadScans().map((s) => s.scanId)).toEqual(["scan-id-0001"]);
  });

  it("shows banished, still haunting and new, with words and counts", () => {
    seed(stored({ findings: [sf("stay", "Stays"), sf("gone", "Goes away")] }));
    render(<ReportView report={current({}, "stay", "fresh")} />);

    const panel = screen.getByRole("region", { name: "Exorcism report" });
    expect(within(panel).getByText("1 banished")).toBeInTheDocument();
    expect(within(panel).getByText("1 still haunting")).toBeInTheDocument();
    expect(within(panel).getByText("1 new")).toBeInTheDocument();
    expect(within(panel).queryByText(/not rechecked/)).toBeNull();

    const banished = document.querySelector('[data-exorcism="banished"]');
    expect(banished).toHaveTextContent("Banished");
    expect(banished).toHaveTextContent("Goes away");

    const cards = screen.getAllByRole("heading", { level: 3 }).map((h) => h.closest("li"));
    const stay = cards.find((c) => c?.textContent?.includes("Title stay"));
    const fresh = cards.find((c) => c?.textContent?.includes("Title fresh"));
    expect(stay).toHaveTextContent("Still haunting");
    expect(fresh).toHaveTextContent("New");
  });

  it("calls nothing banished when this scan is partial, and says so", () => {
    seed(stored({ findings: [sf("gone", "Goes away")] }));
    render(<ReportView report={current({ completed: false, stopReason: "timeout" })} />);
    const panel = screen.getByRole("region", { name: "Exorcism report" });
    expect(within(panel).getByText("0 banished")).toBeInTheDocument();
    expect(within(panel).getByText("1 not rechecked")).toBeInTheDocument();
    expect(
      within(panel).getByText(/did not finish, so nothing can be called banished/),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-exorcism="banished"]')).toBeNull();
    expect(document.querySelector('[data-exorcism="not-rechecked"]')).toHaveTextContent(
      "Goes away",
    );
  });

  it("does not save a partial scan, so it cannot become the next baseline", () => {
    seed(stored({ findings: [sf("gone", "Goes away")] }));
    render(<ReportView report={current({ completed: false, stopReason: "timeout" })} />);
    expect(loadScans().map((s) => s.scanId)).toEqual(["old-scan-0001"]);
  });

  it("does not banish a finding on a page this scan did not visit", () => {
    seed(stored({ findings: [sf("gone", "On another page", "https://site.test/features.html")] }));
    render(<ReportView report={current()} />);
    expect(document.querySelector('[data-exorcism="banished"]')).toBeNull();
    expect(document.querySelector('[data-exorcism="not-rechecked"]')).toHaveTextContent(
      "On another page",
    );
  });

  it("gives the same answer when the report is opened again", () => {
    seed(stored({ findings: [sf("gone", "Goes away")] }));
    const report = current();
    const first = render(<ReportView report={report} />);
    expect(screen.getByText("1 banished")).toBeInTheDocument();
    first.unmount();
    render(<ReportView report={report} />);
    expect(screen.getByText("1 banished")).toBeInTheDocument();
    expect(loadScans().filter((s) => s.scanId === report.scanId)).toHaveLength(1);
  });

  it("shows the normal report with no error when storage holds garbage", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    render(<ReportView report={current({}, "a")} />);
    expect(screen.queryByText("Exorcism report")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Title a")).toBeInTheDocument();
  });

  it("renders stored text as plain text", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    seed(stored({ findings: [sf("gone", hostile)] }));
    const { container } = render(<ReportView report={current()} />);
    expect(screen.getByText(hostile)).toBeInTheDocument();
    expect(container.querySelector('img[src="x"]')).toBeNull();
  });
});

describe("exorcism animation styles", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  it("turns every animation off for people who prefer reduced motion", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toMatch(/animation:\s*none\s*!important/);
  });

  it("keeps the final state in the element's own style, so no motion still shows the result", () => {
    // Ghost icon is hidden by default (final state) and only visible while the animation runs.
    const panel = readFileSync(join(process.cwd(), "src/components/ExorcismPanel.tsx"), "utf8");
    expect(panel).toMatch(/animate-banish-ghost[^"]*opacity-0/);
    expect(panel).toMatch(/animate-banish-check/);
    expect(css).toMatch(/--animate-banish-check:[^;]*backwards/);
  });
});
