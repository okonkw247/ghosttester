import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPIED_FOR_MS, CopyPromptButton } from "./CopyPromptButton";

const PROMPT = "## Page\nline two\n";

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}
afterEach(() => setClipboard(undefined));

describe("CopyPromptButton", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it("copies the prompt, shows Copied for 2 seconds, then goes back", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setClipboard({ writeText });
    render(<CopyPromptButton prompt={PROMPT} />);

    await user.click(screen.getByRole("button", { name: "Copy fix prompt" }));
    expect(writeText).toHaveBeenCalledWith(PROMPT);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("copied to the clipboard");
    expect(screen.queryByRole("textbox")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(COPIED_FOR_MS - 500);
    });
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByRole("button", { name: "Copy fix prompt" })).toBeInTheDocument();
  });

  it("shows the prompt selected in a visible text area when the Clipboard API fails", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    render(<CopyPromptButton prompt={PROMPT} />);

    await user.click(screen.getByRole("button", { name: "Copy fix prompt" }));
    const box = (await screen.findByRole("textbox", { name: "Fix prompt" })) as HTMLTextAreaElement;
    expect(box).toBeVisible();
    expect(box.value).toBe(PROMPT);
    await waitFor(() => expect(box.selectionEnd).toBe(PROMPT.length));
    expect(box.selectionStart).toBe(0);
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole("alert")).toHaveTextContent(/copy it by hand/i);
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("falls back to manual copy when there is no Clipboard API", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setClipboard(undefined);
    render(<CopyPromptButton prompt={PROMPT} />);
    await user.click(screen.getByRole("button", { name: "Copy fix prompt" }));
    expect(await screen.findByRole("textbox", { name: "Fix prompt" })).toHaveValue(PROMPT);
  });

  it("is disabled when there is no prompt", () => {
    render(<CopyPromptButton prompt="" />);
    expect(screen.getByRole("button", { name: "Copy fix prompt" })).toBeDisabled();
  });
});
