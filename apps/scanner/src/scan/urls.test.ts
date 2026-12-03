import { describe, expect, it } from "vitest";
import {
  isNonPageFile,
  LinkCollector,
  MAX_LINKS_PER_PAGE,
  pageKey,
  parseHttpLink,
  parseRawLinks,
  planPages,
  type RawLink,
} from "./urls.js";

const link = (href: string, inNav = false, text = href): RawLink => ({ href, text, inNav });
const start = new URL("https://example.com/");

describe("pageKey", () => {
  it.each([
    ["https://example.com/about", "https://example.com/about#team"],
    ["https://example.com/about", "https://example.com/about/"],
    ["https://example.com/about", "https://example.com/about?utm_source=news&utm_medium=email"],
    ["https://example.com/about", "https://example.com/about?fbclid=abc"],
    ["https://example.com/about", "https://example.com/about?gclid=abc#x"],
    ["https://example.com/", "https://example.com"],
    ["https://example.com/", "https://example.com/#top"],
    ["https://example.com/", "https://example.com/?utm_campaign=x"],
    ["https://example.com/a?x=1&y=2", "https://example.com/a?y=2&x=1"],
    ["https://example.com/a?x=1", "https://example.com/a/?x=1&utm_term=t"],
    ["https://example.com/", "https://EXAMPLE.com:443/"],
    ["http://example.com/", "http://example.com:80/"],
  ])("treats %s and %s as one page", (a, b) => {
    expect(pageKey(a)).toBe(pageKey(b));
  });

  it.each([
    ["https://example.com/about", "https://example.com/contact"],
    ["https://example.com/a?x=1", "https://example.com/a?x=2"],
    ["https://example.com/a", "https://example.com/a?id=1"],
    ["https://example.com/", "http://example.com/"],
    ["https://example.com/About", "https://example.com/about"], // paths are case-sensitive
    ["https://example.com/", "https://other.example.com/"],
  ])("treats %s and %s as different pages", (a, b) => {
    expect(pageKey(a)).not.toBe(pageKey(b));
  });

  it("keeps the root path as a single slash", () => {
    expect(pageKey("https://example.com///")).toBe("https://example.com/");
  });
});

describe("isNonPageFile", () => {
  it.each([
    "https://example.com/report.pdf",
    "https://example.com/a/b/archive.zip",
    "https://example.com/logo.PNG",
    "https://example.com/photo.jpeg?size=large",
    "https://example.com/clip.mp4",
    "https://example.com/song.mp3",
    "https://example.com/sheet.xlsx",
    "https://example.com/setup.exe",
    "https://example.com/app.js",
    "https://example.com/site.css",
    "https://example.com/data.json",
    "https://example.com/feed.xml",
    "https://example.com/font.woff2",
  ])("%s is a file", (url) => {
    expect(isNonPageFile(url)).toBe(true);
  });

  it.each([
    "https://example.com/",
    "https://example.com/about",
    "https://example.com/about.html",
    "https://example.com/index.php",
    "https://example.com/page.aspx",
    "https://example.com/blog/post.v2/",
    "https://example.com/v1.2/docs",
    "https://example.com/.well-known",
    "https://example.com/releases/1.0",
  ])("%s is a page", (url) => {
    expect(isNonPageFile(url)).toBe(false);
  });
});

describe("parseHttpLink", () => {
  it("accepts http and https only", () => {
    expect(parseHttpLink("https://example.com/x")?.href).toBe("https://example.com/x");
    expect(parseHttpLink("http://example.com/x")?.href).toBe("http://example.com/x");
    for (const bad of [
      "mailto:a@b.c",
      "tel:+123",
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://a.b/c",
      "file:///etc/passwd",
      "#top",
      "",
      "not a url",
    ]) {
      expect(parseHttpLink(bad), bad).toBeUndefined();
    }
  });
});

describe("planPages", () => {
  it("puts navigation links first, then the rest, each in page order", () => {
    const links = [
      link("https://example.com/body-one"),
      link("https://example.com/nav-one", true),
      link("https://example.com/body-two"),
      link("https://example.com/nav-two", true),
    ];
    const plan = planPages(links, { startUrl: start, extraPages: 10 });
    expect(plan.map((p) => p.url.pathname)).toEqual([
      "/nav-one",
      "/nav-two",
      "/body-one",
      "/body-two",
    ]);
  });

  it("returns at most extraPages pages, and none when there is no room", () => {
    const links = ["a", "b", "c", "d"].map((p) => link(`https://example.com/${p}`, true));
    expect(planPages(links, { startUrl: start, extraPages: 2 })).toHaveLength(2);
    expect(planPages(links, { startUrl: start, extraPages: 0 })).toEqual([]);
    expect(planPages(links, { startUrl: start, extraPages: -1 })).toEqual([]);
  });

  it("never plans the start page again, however it is written", () => {
    const links = [
      link("https://example.com/"),
      link("https://example.com"),
      link("https://example.com/#top"),
      link("https://example.com/?utm_source=x"),
      link("https://www.example.com/"), // same site, but a different host: still the same page? no, a different key
    ];
    const plan = planPages(links, { startUrl: start, extraPages: 10 });
    expect(plan.map((p) => p.url.href)).toEqual(["https://www.example.com/"]);
  });

  it("treats www and the bare domain as the same site", () => {
    const plan = planPages([link("https://www.example.com/about")], {
      startUrl: start,
      extraPages: 5,
    });
    expect(plan).toHaveLength(1);
    const reverse = planPages([link("https://example.com/about")], {
      startUrl: new URL("https://www.example.com/"),
      extraPages: 5,
    });
    expect(reverse).toHaveLength(1);
  });

  it("skips other sites, however close the name", () => {
    const links = [
      link("https://other.com/a"),
      link("https://example.com.evil.com/a"),
      link("https://sub.example.com/a"),
      link("https://notexample.com/a"),
    ];
    expect(planPages(links, { startUrl: start, extraPages: 10 })).toEqual([]);
  });

  it("skips files, schemes that are not web pages, and fragments-only links", () => {
    const links = [
      link("https://example.com/report.pdf"),
      link("https://example.com/logo.png"),
      link("mailto:hi@example.com"),
      link("tel:+1234"),
      link("javascript:void(0)"),
      link("https://example.com/real-page"),
    ];
    const plan = planPages(links, { startUrl: start, extraPages: 10 });
    expect(plan.map((p) => p.url.pathname)).toEqual(["/real-page"]);
  });

  it("skips anything that looks like an action, so the ghost never visits /logout or /delete", () => {
    const links = [
      link("https://example.com/logout", true),
      link("https://example.com/account/delete/12"),
      link("https://example.com/checkout"),
      link("https://example.com/?action=remove"),
      link("https://example.com/pricing", true),
    ];
    const plan = planPages(links, { startUrl: start, extraPages: 10 });
    expect(plan.map((p) => p.url.pathname)).toEqual(["/pricing"]);
  });

  it("treats URLs that differ only by fragment, trailing slash or tracking parameters as one page", () => {
    const links = [
      link("https://example.com/about"),
      link("https://example.com/about/"),
      link("https://example.com/about#team"),
      link("https://example.com/about?utm_source=a"),
    ];
    expect(planPages(links, { startUrl: start, extraPages: 10 })).toHaveLength(1);
  });

  it("keeps the first spelling of a URL and removes its fragment", () => {
    const plan = planPages([link("https://example.com/about?x=1#team")], {
      startUrl: start,
      extraPages: 5,
    });
    expect(plan[0]?.url.href).toBe("https://example.com/about?x=1");
  });

  it("records the page each link was found on", () => {
    const plan = planPages([link("https://example.com/a")], { startUrl: start, extraPages: 5 });
    expect(plan[0]?.foundOn).toBe("https://example.com/");
  });

  it("gives the demo site's plan: Features first, then About, Contact, and the broken link last", () => {
    const demo = new URL("https://ghosttester-demo.vercel.app/");
    const links = [
      link("https://ghosttester-demo.vercel.app/", true),
      link("https://ghosttester-demo.vercel.app/features.html", true),
      link("https://ghosttester-demo.vercel.app/about.html", true),
      link("https://ghosttester-demo.vercel.app/contact.html", true),
      link("https://ghosttester-demo.vercel.app/pricing-old.html"),
      link("https://ghosttester-demo-gone.invalid/"),
    ];
    const plan = planPages(links, { startUrl: demo, extraPages: 4 });
    expect(plan.map((p) => p.url.pathname)).toEqual([
      "/features.html",
      "/about.html",
      "/contact.html",
      "/pricing-old.html",
    ]);
  });
});

describe("LinkCollector", () => {
  const collect = (...pages: Array<[string, RawLink[]]>) => {
    const c = new LinkCollector("example.com");
    for (const [page, links] of pages) c.add(page, links);
    return c;
  };

  it("keeps one target per unique link and remembers every page that has it", () => {
    const c = collect(
      [
        "https://example.com/",
        [
          link("https://example.com/a", false, "Alpha"),
          link("https://example.com/a#x", false, "Alpha again"),
        ],
      ],
      ["https://example.com/b", [link("https://example.com/a/", false, "Elsewhere")]],
    );
    expect(c.size).toBe(1);
    const [target] = c.select(100).targets;
    expect(target).toMatchObject({
      text: "Alpha",
      foundOn: "https://example.com/",
      pages: ["https://example.com/", "https://example.com/b"],
      internal: true,
    });
  });

  it("ignores links that are not http(s)", () => {
    const c = collect([
      "https://example.com/",
      [link("mailto:a@b.c"), link("tel:1"), link("javascript:x()")],
    ]);
    expect(c.size).toBe(0);
  });

  it("puts same-site links before external ones, each in the order found", () => {
    const c = collect([
      "https://example.com/",
      [
        link("https://other.org/1"),
        link("https://example.com/1"),
        link("https://other.org/2"),
        link("https://example.com/2"),
      ],
    ]);
    expect(c.select(100).targets.map((t) => t.url.href)).toEqual([
      "https://example.com/1",
      "https://example.com/2",
      "https://other.org/1",
      "https://other.org/2",
    ]);
  });

  it("never selects an action URL, and reports how many it left out", () => {
    const c = collect([
      "https://example.com/",
      [
        link("https://example.com/logout"),
        link("https://example.com/delete/5"),
        link("https://other.org/unsubscribe?t=1"),
        link("https://example.com/fine"),
      ],
    ]);
    const { targets, skippedActions } = c.select(100);
    expect(targets.map((t) => t.url.pathname)).toEqual(["/fine"]);
    expect(skippedActions).toBe(3);
  });

  it("caps the selection and reports the overflow, with same-site links winning the room", () => {
    const links = [
      ...Array.from({ length: 150 }, (_, i) => link(`https://other.org/${i}`)),
      ...Array.from({ length: 20 }, (_, i) => link(`https://example.com/p${i}`)),
    ];
    const c = collect(["https://example.com/", links]);
    const { targets, skippedOverCap } = c.select(100);
    expect(targets).toHaveLength(100);
    expect(skippedOverCap).toBe(70);
    expect(targets.slice(0, 20).every((t) => t.internal)).toBe(true);
  });

  it("classifies www and the bare domain as internal", () => {
    const c = collect(["https://example.com/", [link("https://www.example.com/x")]]);
    expect(c.select(10).targets[0]?.internal).toBe(true);
  });
});

describe("parseRawLinks: the page's answer is not trusted", () => {
  it("keeps well-formed links and cleans their text", () => {
    expect(
      parseRawLinks([{ href: "https://example.com/a", text: "  Hello \n world  ", inNav: true }]),
    ).toEqual([{ href: "https://example.com/a", text: "Hello world", inNav: true }]);
  });

  it("treats anything but a true inNav as false", () => {
    const [a, b, c] = parseRawLinks([
      { href: "https://example.com/a", text: "", inNav: "yes" },
      { href: "https://example.com/b", text: "" },
      { href: "https://example.com/c", text: "", inNav: 1 },
    ]);
    expect([a?.inNav, b?.inNav, c?.inNav]).toEqual([false, false, false]);
  });

  it.each([undefined, null, "a string", 42, {}, { length: 3 }, () => [], new Map()])(
    "returns nothing for %s",
    (value) => {
      expect(parseRawLinks(value)).toEqual([]);
    },
  );

  it("drops items that are not objects or have no usable href", () => {
    const out = parseRawLinks([
      null,
      undefined,
      5,
      "x",
      [],
      { text: "no href" },
      { href: 42 },
      { href: "" },
      { href: { toString: () => "https://evil.example/" } },
      { href: "https://example.com/" + "a".repeat(3000) },
      { href: "https://example.com/good", text: "good" },
    ]);
    expect(out).toEqual([{ href: "https://example.com/good", text: "good", inNav: false }]);
  });

  it("takes at most the per-page maximum", () => {
    const many = Array.from({ length: MAX_LINKS_PER_PAGE + 50 }, (_, i) => ({
      href: `https://example.com/${i}`,
      text: "x",
      inNav: false,
    }));
    expect(parseRawLinks(many)).toHaveLength(MAX_LINKS_PER_PAGE);
  });

  it("caps the text length and removes control characters", () => {
    const [link] = parseRawLinks([
      { href: "https://example.com/", text: "a\u0000b" + "x".repeat(500) },
    ]);
    expect(link!.text.length).toBeLessThanOrEqual(120);
    expect(link!.text.startsWith("a b")).toBe(true);
  });
});
