/**
 * URLs that look like they DO something (log out, delete, pay) and not like they SHOW something.
 *
 * Some sites perform an action on a plain GET, so even a harmless-looking request to /logout or
 * /account/delete/12 could change something. The scanner therefore never requests such a URL: it does not
 * visit it, and the link checker does not probe it. This is the URL counterpart of the click denylist in
 * safety.md rule 1. When unsure, skip.
 *
 * Matching is on whole words, so /orders, /payments and /deleted-items are fine, and /logout, /log-out,
 * /signOut and ?action=delete are not. A page that merely contains such a word, like /remove-background-tool,
 * is skipped too. That costs a missed page, which is the right side to err on.
 */

/** Whole words that mark an action. Lower case. */
const ACTION_WORDS: ReadonlySet<string> = new Set([
  "logout",
  "logoff",
  "signout",
  "delete",
  "destroy",
  "remove",
  "unsubscribe",
  "subscribe",
  "checkout",
  "purchase",
  "buy",
  "pay",
  "payment",
  "cancel",
  "confirm",
  "activate",
  "donate",
  "withdraw",
  "transfer",
  "upgrade",
  "reserve",
  "addtocart",
]);

/** Pairs of adjacent words that together mark an action: "log out", "sign out", "opt out". */
const ACTION_PAIRS: ReadonlySet<string> = new Set(["logout", "signout", "optout", "addtocart"]);

/** Split "signOut-now_2" into ["sign", "out", "now", "2"], lower case. */
function words(piece: string): string[] {
  return piece
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");
}

function hasActionWord(piece: string): boolean {
  const parts = words(piece);
  for (let i = 0; i < parts.length; i++) {
    if (ACTION_WORDS.has(parts[i]!)) return true;
    if (i + 1 < parts.length && ACTION_PAIRS.has(parts[i]! + parts[i + 1]!)) return true;
    if (i + 2 < parts.length && ACTION_PAIRS.has(parts[i]! + parts[i + 1]! + parts[i + 2]!)) {
      return true;
    }
  }
  return false;
}

/** True when the URL's path, query names or query values contain an action word. */
export function isActionUrl(input: string | URL): boolean {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : input;
  } catch {
    return true; // cannot tell, so do not request it
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep the raw path */
  }
  for (const segment of path.split("/")) {
    if (hasActionWord(segment)) return true;
  }
  for (const [name, value] of url.searchParams) {
    if (hasActionWord(name) || hasActionWord(value)) return true;
  }
  return false;
}
