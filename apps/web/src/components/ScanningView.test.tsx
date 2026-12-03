import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeSnapshot } from "../lib/fixtures";
import { ScanningView } from "./ScanningView";

const running = (over = {}) =>
  makeSnapshot({
    status: "running",
    progress: { percent: 37, phase: "visiting", pagesDone: 1, pagesMax: 2, findings: 2 },
    log: [
      {
        seq: 1,
        ts: "2026-12-03T10:00:00.000Z",
        level: "info",
        message: "Opening https://site.test/",
      },
    ],
    ...over,
  });

describe("ScanningView", () => {
  it("shows the progress bar with the real percent, pages and findings", () => {
    render(<ScanningView snapshot={running()} />);
    const bar = screen.getByRole("progressbar", { name: "Scan progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "37");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(screen.getByText("37% · 1 of 2 pages · 2 findings")).toBeInTheDocument();
  });

  it("follows the snapshot: other numbers give other text", () => {
    render(
      <ScanningView
        snapshot={running({
          progress: {
            percent: 81,
            phase: "checking_links",
            pagesDone: 3,
            pagesMax: 5,
            findings: 1,
          },
        })}
      />,
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "81");
    expect(screen.getByText("81% · 3 of 5 pages · 1 finding")).toBeInTheDocument();
  });

  it("leaves out the findings count until there is one", () => {
    render(
      <ScanningView
        snapshot={running({
          progress: { percent: 5, phase: "starting", pagesDone: 0, pagesMax: 2, findings: 0 },
        })}
      />,
    );
    expect(screen.getByText("5% · 0 of 2 pages")).toBeInTheDocument();
  });

  it("clamps a percent outside 0 to 100", () => {
    const { rerender } = render(
      <ScanningView
        snapshot={running({
          progress: { percent: 140, phase: "visiting", pagesDone: 1, pagesMax: 2, findings: 0 },
        })}
      />,
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    rerender(
      <ScanningView
        snapshot={running({
          progress: { percent: -5, phase: "visiting", pagesDone: 1, pagesMax: 2, findings: 0 },
        })}
      />,
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });

  it("shows the log from the snapshot", () => {
    render(<ScanningView snapshot={running()} />);
    expect(
      within(screen.getByRole("log")).getByText("Opening https://site.test/"),
    ).toBeInTheDocument();
  });

  it("shows a placeholder until there is a screenshot, then the scanner's image", () => {
    const { rerender } = render(<ScanningView snapshot={running()} />);
    expect(screen.getByText("latest screenshot")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Latest screenshot/ })).toBeNull();

    rerender(<ScanningView snapshot={running({ latestScreenshotId: "abc123" })} />);
    const img = screen.getByRole("img", { name: /Latest screenshot/ });
    expect(img.getAttribute("src")).toMatch(
      /\/api\/scans\/scan-id-0001\/screenshots\/abc123\.jpg$/,
    );
  });

  it("has a heading and keeps the decorative ghost out of the accessibility tree", () => {
    const { container } = render(<ScanningView snapshot={running()} />);
    expect(screen.getByRole("heading", { name: "Haunting your site…" })).toBeInTheDocument();
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("starts the floating animation on the ghost (the global reduced-motion rule turns it off)", () => {
    const { container } = render(<ScanningView snapshot={running()} />);
    expect(container.querySelector(".animate-float")).not.toBeNull();
  });
});
