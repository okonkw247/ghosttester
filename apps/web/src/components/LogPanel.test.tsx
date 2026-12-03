import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { LogLine } from "../lib/types";
import { LogPanel } from "./LogPanel";

const line = (seq: number, over: Partial<LogLine> = {}): LogLine => ({
  seq,
  ts: `2026-12-03T10:00:${String(seq % 60).padStart(2, "0")}.000Z`,
  level: "info",
  message: `message ${seq}`,
  ...over,
});

describe("LogPanel", () => {
  it("is a polite live log with a name", () => {
    render(<LogPanel lines={[line(1)]} />);
    const log = screen.getByRole("log", { name: "What the ghost is doing" });
    expect(log).toHaveAttribute("aria-live", "polite");
    expect(log).toHaveAttribute("tabindex", "0");
  });

  it("shows each line with its time and message", () => {
    render(<LogPanel lines={[line(1), line(2)]} />);
    expect(screen.getByText("message 1")).toBeInTheDocument();
    expect(screen.getByText("message 2")).toBeInTheDocument();
    expect(screen.getAllByText(/^\[\d\d:\d\d:\d\d\]/)).toHaveLength(2);
  });

  it("names the level for warn and blocked lines, so colour is never the only cue", () => {
    render(
      <LogPanel
        lines={[
          line(1),
          line(2, { level: "warn", message: "careful" }),
          line(3, { level: "block", message: "stopped" }),
        ]}
      />,
    );
    expect(screen.getByText("warn:")).toBeInTheDocument();
    expect(screen.getByText("blocked:")).toBeInTheDocument();
    expect(screen.queryByText("info:")).toBeNull();
  });

  it("renders the 50 lines the scanner sends, in the order received", () => {
    const lines = Array.from({ length: 50 }, (_, i) => line(i + 1));
    render(<LogPanel lines={lines} />);
    const rows = screen.getByRole("log").querySelectorAll("p");
    expect(rows).toHaveLength(50);
    expect(rows[0]).toHaveTextContent("message 1");
    expect(rows[49]).toHaveTextContent("message 50");
  });

  it("renders hostile text from the scanned site as plain text", () => {
    const hostile = "<img src=x onerror=alert(1)><script>alert(2)</script>";
    const { container } = render(<LogPanel lines={[line(1, { message: hostile })]} />);
    expect(screen.getByText(hostile)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
  });

  it("stays empty without error when there are no lines", () => {
    render(<LogPanel lines={[]} />);
    expect(screen.getByRole("log").querySelectorAll("p")).toHaveLength(0);
  });

  it("scrolls to the bottom when lines arrive, unless the reader scrolled up", () => {
    const { rerender } = render(<LogPanel lines={[line(1)]} />);
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 100, configurable: true });

    rerender(<LogPanel lines={[line(1), line(2)]} />);
    expect(log.scrollTop).toBe(500);

    // The reader scrolls up to read: new lines must not yank them down.
    log.scrollTop = 50;
    log.dispatchEvent(new Event("scroll", { bubbles: true }));
    rerender(<LogPanel lines={[line(1), line(2), line(3)]} />);
    expect(log.scrollTop).toBe(50);

    // Back at the bottom: sticking resumes.
    log.scrollTop = 400;
    log.dispatchEvent(new Event("scroll", { bubbles: true }));
    rerender(<LogPanel lines={[line(1), line(2), line(3), line(4)]} />);
    expect(log.scrollTop).toBe(500);
  });
});
