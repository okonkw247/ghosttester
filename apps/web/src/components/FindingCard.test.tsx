import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeFinding } from "../lib/fixtures";
import { FindingCard } from "./FindingCard";

const HOSTILE = "<img src=x onerror=alert(1)>";

function renderCard(overrides = {}) {
  return render(
    <ul>
      <FindingCard finding={makeFinding(overrides)} scanId="scan-id-0001" />
    </ul>,
  );
}

describe("FindingCard", () => {
  it("renders hostile strings from the scanned site as plain text", () => {
    const { container } = renderCard({
      title: HOSTILE,
      pageUrl: "https://site.test/<script>alert(1)</script>",
      steps: [HOSTILE],
      expected: HOSTILE,
      error: { message: HOSTILE, url: HOSTILE },
    });
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(HOSTILE);
    expect(container.querySelector("script")).toBeNull();
    // The only <img> is our own screenshot, and its source is the scanner URL.
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toMatch(/\/screenshots\/shot1\.jpg$/);
    expect(images[0]?.getAttribute("onerror")).toBeNull();
    expect(screen.getAllByText(HOSTILE, { exact: false }).length).toBeGreaterThanOrEqual(3);
  });

  it("shows the severity as a word", () => {
    renderCard({ severity: "medium" });
    expect(screen.getByText("Medium")).toBeInTheDocument();
  });

  it("tags a possible finding", () => {
    renderCard({ confidence: "possible" });
    expect(screen.getByText("Possible")).toBeInTheDocument();
  });

  it("does not tag a confirmed finding", () => {
    renderCard();
    expect(screen.queryByText("Possible")).toBeNull();
  });

  it("shows the occurrence count only when there is more than one", () => {
    const { unmount } = renderCard({ occurrences: 3 });
    expect(screen.getByText("× 3")).toBeInTheDocument();
    unmount();
    renderCard({ occurrences: 1 });
    expect(screen.queryByText(/×/)).toBeNull();
  });

  it("keeps the copy button disabled while there is no fix prompt", () => {
    renderCard({ fixPrompt: "" });
    expect(screen.getByRole("button", { name: "Copy fix prompt" })).toBeDisabled();
  });

  it("shows what the problem means for visitors without opening the evidence", () => {
    renderCard({ kind: "page_error" });
    expect(screen.getByText("What this means for visitors")).toBeVisible();
    expect(screen.getByText(/script on this page crashed/)).toBeVisible();
  });

  it("adds the other-website sentence for a third-party failure, and keeps hostile text out of it", () => {
    renderCard({
      kind: "failed_request",
      title: HOSTILE,
      error: { message: HOSTILE, url: "https://player.vimeo.com/video/1" },
    });
    const impact = screen.getByText(/another website/);
    expect(impact).toHaveTextContent(/your own browser/);
    expect(impact.textContent).not.toContain("onerror");
  });

  it("has no other-website sentence for a same-site problem", () => {
    renderCard();
    expect(screen.queryByText(/another website/)).toBeNull();
  });
});
