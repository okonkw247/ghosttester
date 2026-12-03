const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Tidies what the user typed. It trims spaces and adds `https://` when there is no scheme.
 * It does not judge safety. The scanner decides what may be scanned.
 */
export function normalizeUrl(input: string): string {
  const text = input.trim();
  if (text === "") return "";
  if (text.startsWith("//")) return `https:${text}`;
  return HAS_SCHEME.test(text) ? text : `https://${text}`;
}
