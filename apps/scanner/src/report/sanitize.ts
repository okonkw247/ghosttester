/**
 * Text that came from a scanned site (messages, link text, URLs, stack frames) is untrusted.
 * These helpers make it safe to store, log and show: no control characters, bounded length.
 * They do not make it safe to treat as instructions. The web app renders it as plain text, and fix prompts
 * (task 7) put it in a labelled data block.
 */

const ELLIPSIS = "…";

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_AND_NEWLINES = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

function truncate(value: string, max: number): string {
  if (max <= 0) return "";
  if (value.length <= max) return value;
  if (max === 1) return ELLIPSIS;
  return value.slice(0, max - 1) + ELLIPSIS;
}

/** One line: control characters and line breaks become spaces, runs of spaces collapse, length is capped. */
export function cleanLine(value: unknown, max = 200): string {
  const text =
    typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return truncate(text.replace(CONTROL_AND_NEWLINES, " ").replace(/\s+/g, " ").trim(), max);
}

/** Several lines, such as a stack trace: control characters other than \n and \t are removed, length is capped. */
export function cleanBlock(value: unknown, max = 1000): string {
  const text =
    typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return truncate(
    text
      .replace(/\r\n?/g, "\n")
      .replace(CONTROL, "")
      .replace(/[\u2028\u2029]/g, "\n")
      .trim(),
    max,
  );
}

/** A URL for display: host and path only, no query or fragment, capped. Falls back to a cleaned line. */
export function displayUrl(value: string, max = 80): string {
  try {
    const url = new URL(value);
    return cleanLine(`${url.host}${url.pathname}`, max);
  } catch {
    return cleanLine(value, max);
  }
}
