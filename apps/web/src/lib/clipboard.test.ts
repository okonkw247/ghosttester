import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

afterEach(() => setClipboard(undefined));

describe("copyText", () => {
  it("writes the text and reports copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await expect(copyText("hello")).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  it("reports failed when the Clipboard API rejects", async () => {
    setClipboard({
      writeText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
    });
    await expect(copyText("hello")).resolves.toBe("failed");
  });

  it("reports failed when the Clipboard API throws at once", async () => {
    setClipboard({
      writeText: () => {
        throw new Error("nope");
      },
    });
    await expect(copyText("hello")).resolves.toBe("failed");
  });

  it("reports failed when there is no Clipboard API", async () => {
    setClipboard(undefined);
    await expect(copyText("hello")).resolves.toBe("failed");
  });
});
