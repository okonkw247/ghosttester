export type CopyResult = "copied" | "failed";

/** Copies with the Clipboard API. "failed" means the caller should offer manual copy. */
export async function copyText(text: string): Promise<CopyResult> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return "failed";
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}
