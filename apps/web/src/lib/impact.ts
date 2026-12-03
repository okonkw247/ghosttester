import type { Finding, FindingKind } from "./types";

/** Fixed wording per kind. Nothing from the scanned site is ever put into these sentences. */
const IMPACT: Record<FindingKind, string> = {
  broken_link:
    "Visitors who click this link get an error page, or nothing at all, instead of the page you meant them to see.",
  console_error:
    "Visitors will not see this message, but it can mean a part of the page did not start properly, such as a widget that failed to load.",
  page_error:
    "A script on this page crashed. Visitors may find a feature on this page missing or not responding, even though the rest of the page can still look normal.",
  failed_request:
    "Something this page asked for did not arrive. Visitors may see a missing image, a feature that does not work, or empty content, depending on what it was.",
  page_load_failed:
    "Visitors who open this page see an error or a blank page instead of your site.",
  dead_button:
    "A visitor who clicks this button may see nothing happen. This is a guess from watching the page, so try the button yourself.",
};

const OTHER_SITE =
  "This comes from another website. Some services treat automated browsers differently from real visitors, so open it in your own browser to check whether visitors are really affected.";

function host(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** True when the address the problem is about belongs to a different site than the page it was found on. */
export function isOtherSite(finding: Pick<Finding, "pageUrl" | "error">): boolean {
  const target = finding.error.url ? host(finding.error.url) : undefined;
  const page = host(finding.pageUrl);
  return target !== undefined && page !== undefined && target !== page;
}

/** Plain-English "what this means for visitors" text for one finding. */
export function visitorImpact(finding: Pick<Finding, "kind" | "pageUrl" | "error">): string {
  const base = IMPACT[finding.kind];
  const thirdPartyKind = finding.kind === "broken_link" || finding.kind === "failed_request";
  return thirdPartyKind && isOtherSite(finding) ? `${base} ${OTHER_SITE}` : base;
}
