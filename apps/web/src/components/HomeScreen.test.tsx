import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { HomeScreen, WAKING_AFTER_MS } from "./HomeScreen";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const createScan = vi.fn();
vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return {
    ...actual,
    createScan: (...args: unknown[]) => createScan(...args),
    wakeScanner: vi.fn(),
  };
});

const button = () => screen.getByRole("button", { name: /release the ghost|releasing|waking/i });

beforeEach(() => {
  push.mockReset();
  createScan.mockReset();
});

describe("HomeScreen", () => {
  it("disables the button until there is an address and consent", async () => {
    const user = userEvent.setup();
    render(<HomeScreen />);
    expect(button()).toBeDisabled();
    await user.type(screen.getByLabelText("Website address"), "example.com");
    expect(button()).toBeDisabled();
    await user.click(screen.getByLabelText(/I own this site/));
    expect(button()).toBeEnabled();
    await user.clear(screen.getByLabelText("Website address"));
    expect(button()).toBeDisabled();
  });

  it("prefills the address and leaves consent unticked", () => {
    render(<HomeScreen initialUrl="https://site.test/" />);
    expect(screen.getByLabelText("Website address")).toHaveValue("https://site.test/");
    expect(screen.getByLabelText(/I own this site/)).not.toBeChecked();
    expect(button()).toBeDisabled();
  });

  it("adds https, sends the scan and goes to the scan page", async () => {
    createScan.mockResolvedValue({ scanId: "abcDEF123_-xyz" });
    const user = userEvent.setup();
    render(<HomeScreen />);
    await user.type(screen.getByLabelText("Website address"), "  example.com ");
    await user.click(screen.getByLabelText(/I own this site/));
    await user.click(button());
    expect(createScan.mock.calls[0]?.[0]).toBe("https://example.com");
    expect(push).toHaveBeenCalledWith("/scan/abcDEF123_-xyz");
  });

  it.each([
    ["scanner_busy", "The ghost is busy. Try again in about 40 seconds."],
    ["rate_limited", "Too many scans. Try again in about 30 minutes."],
    ["invalid_url", "That does not look like a website address."],
  ])("shows the message for %s and lets the user try again", async (code, message) => {
    createScan.mockRejectedValue(new ApiError(code, message, 400));
    const user = userEvent.setup();
    render(<HomeScreen initialUrl="https://site.test/" />);
    await user.click(screen.getByLabelText(/I own this site/));
    await user.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(push).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
    expect(screen.getByLabelText("Website address")).toHaveValue("https://site.test/");
  });

  describe("waking the ghost", () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    it("shows the waking state when the server is slow, then goes to the scan", async () => {
      let finish: (v: { scanId: string }) => void = () => {};
      createScan.mockImplementation(() => new Promise((r) => (finish = r)));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<HomeScreen initialUrl="https://site.test/" />);
      await user.click(screen.getByLabelText(/I own this site/));
      await user.click(button());

      expect(button()).toHaveTextContent("Releasing…");
      expect(screen.queryByRole("status")).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(WAKING_AFTER_MS);
      });
      expect(button()).toHaveTextContent("Waking the ghost…");
      expect(button()).toBeDisabled();
      expect(screen.getByRole("status")).toHaveTextContent(/up to a minute/);

      await act(async () => finish({ scanId: "abcDEF123_-xyz" }));
      expect(push).toHaveBeenCalledWith("/scan/abcDEF123_-xyz");
    });
  });
});
