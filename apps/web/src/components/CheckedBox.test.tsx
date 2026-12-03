import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeFinding, makeReport } from "../lib/fixtures";
import { CheckedBox } from "./CheckedBox";

const box = () => screen.getByRole("region", { name: "What the ghost checked" });

describe("CheckedBox", () => {
  it("shows the numbers and pages from the report, not fixed ones", () => {
    render(
      <CheckedBox
        pagesMax={4}
        report={makeReport({
          durationMs: 7300,
          pagesVisited: ["https://site.test/", "https://site.test/a", "https://site.test/b/c.html"],
          stats: { pages: 3, clicks: 0, linksChecked: 37, linksNotChecked: 0 },
        })}
      />,
    );
    const b = within(box());
    expect(b.getByText("Pages visited: 3")).toBeInTheDocument();
    expect(b.getByText("/a")).toBeInTheDocument();
    expect(b.getByText("/b/c.html")).toBeInTheDocument();
    expect(b.getByText("Links checked: 37")).toBeInTheDocument();
    expect(b.getByText("Finished in 7.3 s.")).toBeInTheDocument();
    expect(b.getByText(/at most 4 per scan/)).toBeInTheDocument();
  });

  it("counts problems per check from the findings", () => {
    render(
      <CheckedBox
        report={makeReport({
          findings: [
            makeFinding({ id: "1", kind: "broken_link" }),
            makeFinding({ id: "2", kind: "broken_link" }),
            makeFinding({ id: "3", kind: "console_error" }),
            makeFinding({ id: "4", kind: "failed_request" }),
          ],
        })}
      />,
    );
    const b = within(box());
    expect(b.getByText("Broken links: 2 problems found")).toBeInTheDocument();
    expect(b.getByText("Console errors: 1 problem found")).toBeInTheDocument();
    expect(b.getByText("Uncaught page errors: none found")).toBeInTheDocument();
    expect(b.getByText(/Failed requests .*: 1 problem found/)).toBeInTheDocument();
    expect(b.queryByText(/failed to load/)).toBeNull();
  });

  it("says none found for every check on a clean scan", () => {
    render(<CheckedBox report={makeReport({ findings: [] })} />);
    expect(within(box()).getAllByText(/none found/)).toHaveLength(4);
  });

  it("reports links that got no answer, using the scanner's number", () => {
    render(
      <CheckedBox
        report={makeReport({
          stats: { pages: 1, clicks: 0, linksChecked: 97, linksNotChecked: 5 },
        })}
      />,
    );
    expect(within(box()).getByText(/5 links got no answer/)).toBeInTheDocument();
  });

  it("does not claim every link was checked when an older scanner did not say", () => {
    render(<CheckedBox report={makeReport({ stats: { pages: 1, clicks: 0, linksChecked: 9 } })} />);
    expect(within(box()).queryByText(/Every link/)).not.toBeNull();
    expect(within(box()).queryByText(/got no answer/)).toBeNull();
  });

  it("says no links were checked when there were none", () => {
    render(
      <CheckedBox
        report={makeReport({ stats: { pages: 1, clicks: 0, linksChecked: 0, linksNotChecked: 0 } })}
      />,
    );
    expect(within(box()).getByText("No links were checked.")).toBeInTheDocument();
  });

  it("lists what was not checked: no clicks, forms or logins, and the page limit", () => {
    render(<CheckedBox report={makeReport()} pagesMax={2} />);
    const b = within(box());
    expect(b.getByText(/no clicks/i)).toBeInTheDocument();
    expect(b.getByText(/never submitted or used/)).toBeInTheDocument();
    expect(b.getByText(/pages behind a login are not seen/)).toBeInTheDocument();
    expect(b.getByText(/at most 2 per scan/)).toBeInTheDocument();
  });

  it("does not invent a page limit when the scanner did not give one", () => {
    render(<CheckedBox report={makeReport()} />);
    expect(within(box()).queryByText(/at most/)).toBeNull();
    expect(within(box()).getByText(/limited number of pages/)).toBeInTheDocument();
  });

  it("reports the real click count if the ghost ever clicked", () => {
    render(<CheckedBox report={makeReport({ stats: { pages: 1, clicks: 3, linksChecked: 1 } })} />);
    expect(within(box()).getByText("Buttons: 3 clicks only.")).toBeInTheDocument();
    expect(within(box()).queryByText(/no clicks/i)).toBeNull();
  });

  it("marks a timed-out scan as stopped early and the checks as possibly incomplete", () => {
    render(
      <CheckedBox
        report={makeReport({ completed: false, stopReason: "timeout", durationMs: 90000 })}
      />,
    );
    const b = within(box());
    expect(
      b.getByText(/Stopped early after 90 s because the scan ran out of time/),
    ).toBeInTheDocument();
    expect(b.getByText(/may be incomplete/)).toBeInTheDocument();
  });

  it("says the other checks did not run when the first page failed", () => {
    render(
      <CheckedBox
        report={makeReport({
          completed: false,
          stopReason: "start_page_failed",
          pagesVisited: [],
          findings: [makeFinding({ kind: "page_load_failed", severity: "critical" })],
        })}
      />,
    );
    const b = within(box());
    expect(
      b.getByText(/first page did not load, so the other checks did not run/),
    ).toBeInTheDocument();
    expect(b.queryByText(/none found/)).toBeNull();
    expect(b.getByText("Pages visited: 0")).toBeInTheDocument();
    expect(b.getByText("None.")).toBeInTheDocument();
  });

  it("shows page addresses as plain text", () => {
    const hostile = "https://site.test/<img src=x onerror=alert(1)>";
    const { container } = render(<CheckedBox report={makeReport({ pagesVisited: [hostile] })} />);
    expect(container.querySelector("img")).toBeNull();
    expect(box()).toHaveTextContent("onerror=alert(1)");
  });
});
