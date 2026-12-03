import { cleanLine } from "../report/sanitize.js";
import { isActionUrl } from "../safety/action-url.js";
import { isSameSite } from "../safety/request-policy.js";

/** A link found on a page, as extracted in the browser. Plain data, no DOM handles. */
export interface RawLink {
  /** Absolute URL as the browser resolved it. */
  href: string;
  /** Visible text, or the accessible name when there is none. */
  text: string;
  /** True when the link sits inside a nav, header or navigation landmark. */
  inNav: boolean;
}

/** Most links taken from one page. A page with thousands of links is not worth the memory. */
export const MAX_LINKS_PER_PAGE = 300;

/**
 * What the page handed back when asked for its links, checked and cleaned. A page's own scripts can change what
 * the DOM returns, so nothing about this value is trusted: it must be a list of objects with a string `href`.
 * Anything else is dropped, and text is cleaned and capped.
 */
export function parseRawLinks(value: unknown): RawLink[] {
  if (!Array.isArray(value)) return [];
  const links: RawLink[] = [];
  for (const item of value) {
    if (links.length >= MAX_LINKS_PER_PAGE) break;
    if (typeof item !== "object" || item === null) continue;
    const { href, text, inNav } = item as Record<string, unknown>;
    if (typeof href !== "string" || href.length === 0 || href.length > 2048) continue;
    links.push({ href, text: cleanLine(text, 120), inNav: inNav === true });
  }
  return links;
}

/** Query parameters that only track a visit. Two URLs that differ only by these are one page. */
const TRACKING_PARAM =
  /^(utm_[a-z0-9_]*|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|igshid)$/i;

/** Extensions that are files to download or media to play, not pages to scan. */
const NON_PAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  "pdf",
  "zip",
  "gz",
  "tgz",
  "tar",
  "rar",
  "7z",
  "bz2",
  "xz",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
  "ico",
  "bmp",
  "tif",
  "tiff",
  "heic",
  "mp4",
  "webm",
  "mov",
  "avi",
  "mkv",
  "m4v",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "csv",
  "rtf",
  "epub",
  "exe",
  "dmg",
  "pkg",
  "msi",
  "deb",
  "rpm",
  "apk",
  "iso",
  "bin",
  "css",
  "js",
  "mjs",
  "map",
  "json",
  "xml",
  "rss",
  "atom",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "txt",
]);

/**
 * A key that is the same for URLs that are the same page: no fragment, no tracking parameters,
 * no trailing slash (except the root), lower-case host, default port removed, parameters sorted.
 * Used only to compare URLs. The URL that is actually requested is the original.
 */
export function pageKey(input: string | URL): string {
  const url = new URL(typeof input === "string" ? input : input.href);
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  let path = url.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  const search = url.searchParams.toString();
  return `${url.protocol}//${url.host.toLowerCase()}${path}${search ? `?${search}` : ""}`;
}

/** True for URLs that point at a file rather than a page, judged by the path's extension. */
export function isNonPageFile(input: string | URL): boolean {
  const path = (typeof input === "string" ? new URL(input) : input).pathname;
  const last = path.split("/").pop() ?? "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0 && !(dot === 0 && last.length > 1)) return false;
  return NON_PAGE_EXTENSIONS.has(last.slice(dot + 1).toLowerCase());
}

/** Parse an href into an http(s) URL, or undefined for mailto:, tel:, javascript:, data: and the like. */
export function parseHttpLink(href: string): URL | undefined {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export interface PlanOptions {
  /** Where the links were found. Never planned again. */
  startUrl: URL;
  /** How many MORE pages to plan after the start page. */
  extraPages: number;
}

export interface PlannedPage {
  url: URL;
  /** Page the link was found on. */
  foundOn: string;
}

/**
 * Choose which pages to visit after the start page, from the links on the start page.
 *
 * Only same-site links to real pages. Never files, never anything that looks like an action
 * (logout, delete, checkout), never the start page again. Links in the navigation come first, each group in
 * the order the page lists them, so the result is the same every time.
 */
export function planPages(links: readonly RawLink[], options: PlanOptions): PlannedPage[] {
  if (options.extraPages <= 0) return [];
  const seen = new Set<string>([pageKey(options.startUrl)]);
  const nav: PlannedPage[] = [];
  const rest: PlannedPage[] = [];

  for (const link of links) {
    const url = parseHttpLink(link.href);
    if (!url) continue;
    if (!isSameSite(url.hostname, options.startUrl.hostname)) continue;
    if (isNonPageFile(url) || isActionUrl(url)) continue;
    const key = pageKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    url.hash = "";
    (link.inNav ? nav : rest).push({ url, foundOn: options.startUrl.href });
  }
  return [...nav, ...rest].slice(0, options.extraPages);
}

export interface LinkTarget {
  url: URL;
  /** Text of the first link that points here. */
  text: string;
  /** The page the link was first found on. */
  foundOn: string;
  /** Every distinct page that has this link. */
  pages: string[];
  internal: boolean;
}

/** Collects the links of every visited page into unique targets, keyed by `pageKey`. */
export class LinkCollector {
  private readonly targets = new Map<string, LinkTarget>();

  constructor(private readonly startHost: string) {}

  /** Add the links found on one page. Returns how many new targets that created. */
  add(pageUrl: string, links: readonly RawLink[]): number {
    let added = 0;
    for (const link of links) {
      const url = parseHttpLink(link.href);
      if (!url) continue;
      url.hash = "";
      const key = pageKey(url);
      const existing = this.targets.get(key);
      if (existing) {
        if (!existing.pages.includes(pageUrl)) existing.pages.push(pageUrl);
        continue;
      }
      this.targets.set(key, {
        url,
        text: link.text,
        foundOn: pageUrl,
        pages: [pageUrl],
        internal: isSameSite(url.hostname, this.startHost),
      });
      added++;
    }
    return added;
  }

  get size(): number {
    return this.targets.size;
  }

  /**
   * The targets worth checking: never an action URL, same-site first, then external, each in the order found,
   * at most `limit`. Also reports how many were left out and why.
   */
  select(limit: number): { targets: LinkTarget[]; skippedActions: number; skippedOverCap: number } {
    const all = [...this.targets.values()];
    const skippedActions = all.filter((t) => isActionUrl(t.url)).length;
    const usable = all.filter((t) => !isActionUrl(t.url));
    const ordered = [...usable.filter((t) => t.internal), ...usable.filter((t) => !t.internal)];
    return {
      targets: ordered.slice(0, limit),
      skippedActions,
      skippedOverCap: Math.max(0, ordered.length - limit),
    };
  }
}
