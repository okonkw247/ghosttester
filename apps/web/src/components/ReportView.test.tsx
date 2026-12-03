import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeFinding, makeReport } from "../lib/fixtures";
import { ReportView } from "./ReportView";

describe("ReportView", () => {
  it("shows the score, label, formula, counts, pages and duration from the report", () => {
    render(
      <ReportView
        report={makeReport({
          durationMs: 1700,
          pagesVisited: ["https://site.test/", "https://site.test/features.html"],
          score: {
            value: 77,
            label: "Spooky",
            formula: "100 - (10 x 2) - (4 x 1)",
            counts: { critical: 0, high: 2, medium: 1, low: 0 },
          },
        })}
      />,
    );
    expect(screen.getByRole("img", { name: /77 out of 100, Spooky/ })).toBeInTheDocument();
    expect(screen.getByText("100 - (10 x 2) - (4 x 1)")).toBeInTheDocument();
    expect(screen.getByText("0 critical · 2 high · 1 medium · 0 low")).toBeInTheDocument();
    expect(screen.getByText(/2 pages visited · 1\.7 s/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Scan again" })).toHaveAttribute(
      "href",
      "/?url=https%3A%2F%2Fsite.test%2F",
    );
  });

  it("does not invent a score while the scanner reports it as pending", () => {
    render(
      <ReportView
        report={makeReport({
          score: {
            value: 0,
            label: "pending",
            formula: "",
            counts: { critical: 0, high: 1, medium: 0, low: 0 },
          },
        })}
      />,
    );
    expect(screen.getByRole("img", { name: /not available yet/ })).toBeInTheDocument();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("shows the empty state for a finished scan with no findings", () => {
    render(
      <ReportView
        report={makeReport({
          findings: [],
          score: {
            value: 100,
            label: "Clean",
            formula: "100",
            counts: { critical: 0, high: 0, medium: 0, low: 0 },
          },
        })}
      />,
    );
    expect(screen.getByText("The ghost found nothing to haunt")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /100 out of 100/ })).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("explains a partial scan after a timeout", () => {
    render(<ReportView report={makeReport({ completed: false, stopReason: "timeout" })} />);
    expect(screen.getByRole("note")).toHaveTextContent(/time limit/);
  });

  it("explains a start page failure", () => {
    render(
      <ReportView report={makeReport({ completed: false, stopReason: "start_page_failed" })} />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(/first page/);
  });

  it("does not claim an empty partial scan is clean", () => {
    render(
      <ReportView report={makeReport({ completed: false, stopReason: "timeout", findings: [] })} />,
    );
    expect(screen.getByText(/did not finish/)).toBeInTheDocument();
  });

  it("lists findings in the order the scanner sent", () => {
    render(
      <ReportView
        report={makeReport({
          findings: [
            makeFinding({ id: "a", title: "First", severity: "high" }),
            makeFinding({ id: "b", title: "Second", severity: "medium" }),
          ],
        })}
      />,
    );
    const findings = screen.getByRole("region", { name: "Findings" });
    const titles = within(findings)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(titles).toEqual(["First", "Second"]);
  });
});
