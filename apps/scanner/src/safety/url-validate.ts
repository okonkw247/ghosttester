import { isIP } from "node:net";
import { isPublicAddress } from "./ip-policy.js";

export const MAX_URL_LENGTH = 2048;

export type RejectCode = "invalid_url" | "blocked_target";

export type ParseResult = { ok: true; url: URL } | { ok: false; code: RejectCode; message: string };

export interface ParseOptions {
  /**
   * Replace the default port rule. Only the test harness passes this.
   * Default: http must use 80 and https must use 443.
   */
  allowedPorts?: readonly number[];
  /**
   * Address rule for IP-literal hosts. Production leaves this unset and gets the real rule.
   * The test harness passes the same function it gives the egress guard, so a fixture on 127.0.0.1
   * can be reached under a test policy and refused under the production one.
   */
  isPublicAddress?: (ip: string) => boolean;
}

/** Names that can only mean "inside someone's network". Matched on the name minus trailing dots. */
const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".private",
] as const;

function invalid(message: string): ParseResult {
  return { ok: false, code: "invalid_url", message };
}

function blocked(message: string): ParseResult {
  return { ok: false, code: "blocked_target", message };
}

/**
 * Validate a user-supplied target URL. Pure. Does no DNS.
 *
 * Accepts only http(s) URLs with no credentials, on the standard port, whose host is a public
 * IP literal or a name that is not obviously internal. The WHATWG parser normalises decimal,
 * octal and hex IPv4 hosts (such as http://2130706433 or http://0x7f.1) to dotted form, so the
 * literal check below sees the real address.
 */
export function parseTarget(input: string, options: ParseOptions = {}): ParseResult {
  if (typeof input !== "string") return invalid("Enter a website address.");
  const raw = input.trim();
  if (raw === "") return invalid("Enter a website address.");
  if (raw.length > MAX_URL_LENGTH) {
    return invalid(`The address is too long (limit ${MAX_URL_LENGTH} characters).`);
  }
  // Control characters, spaces and backslashes are parsed differently by different tools.
  // Matching control characters is the whole point of this check.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(raw)) {
    return invalid("The address contains characters that are not allowed.");
  }
  if (!/^https?:\/\//i.test(raw)) {
    return invalid("Only http:// and https:// addresses are allowed.");
  }
  if (/^https?:\/\/[^/?#]*@/i.test(raw)) {
    return invalid("Addresses with a username or password are not allowed.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid("That does not look like a valid web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return invalid("Only http:// and https:// addresses are allowed.");
  }
  if (url.username !== "" || url.password !== "") {
    return invalid("Addresses with a username or password are not allowed.");
  }

  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  const portOk = options.allowedPorts
    ? options.allowedPorts.includes(port)
    : url.protocol === "https:"
      ? port === 443
      : port === 80;
  if (!portOk) {
    return invalid("Only the standard web ports are allowed (80 for http, 443 for https).");
  }

  const host = url.hostname; // lower-cased; IPv6 keeps its brackets
  if (host === "") return invalid("That does not look like a valid web address.");

  const literal = host.startsWith("[") ? host.slice(1, -1) : host;
  if (isIP(literal) !== 0) {
    const addressRule = options.isPublicAddress ?? isPublicAddress;
    if (!addressRule(literal)) {
      return blocked("That address points to a private or internal network.");
    }
  } else {
    const bare = host.replace(/\.+$/, "");
    if (bare === "localhost" || BLOCKED_SUFFIXES.some((suffix) => bare.endsWith(suffix))) {
      return blocked("That address points to a private or internal network.");
    }
    if (host !== bare) {
      return invalid("Remove the trailing dot from the host name.");
    }
    if (!bare.includes(".")) {
      return blocked("That address points to a private or internal network.");
    }
  }

  url.hash = "";
  return { ok: true, url };
}
