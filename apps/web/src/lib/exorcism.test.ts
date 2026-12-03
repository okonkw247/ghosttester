import { describe, expect, it } from "vitest";
import {
  addressKey,
  compareScans,
  toStoredScan,
  type StoredFinding,
  type StoredScan,
} from "./exorcism";
import { makeFinding, makeReport } from "./fixtures";

const finding = (id: string, over: Partial<StoredFinding> = {}): StoredFinding => ({
  id,
  kind: "console_error",
  severity: "medium",
  title: `Finding ${id}`,
  pageUrl: "https://site.test/",
  ...over,
});

function scan(over: Partial<StoredScan> = {}): StoredScan {
  return {
    scanId: "s1",
    targetUrl: "https://site.test/",
    startedAt: "2026-01-01T10:00:00.000Z",
    completed: true,
    pagesVisited: ["https://site.test/", "https://site.test/features.html"],
    linksChecked: 6,
    linksNotChecked: 0,
    findings: [],
    ...over,
  };
}

const ids = (list: readonly StoredFinding[]) => list.map((f) => f.id);

describe("compareScans", () => {
  it("keeps a finding that is still there as remaining", () => {
    const c = compareScans(
      scan({ findings: [finding("a")] }),
      scan({ scanId: "s2", findings: [finding("a")] }),
    );
    expect([...c.remainingIds]).toEqual(["a"]);
    expect(c.banished).toEqual([]);
    expect(c.notRechecked).toEqual([]);
    expect([...c.newIds]).toEqual([]);
  });

  it("calls a finding new when the earlier scan did not have it", () => {
    const c = compareScans(
      scan({ findings: [finding("a")] }),
      scan({ scanId: "s2", findings: [finding("a"), finding("b")] }),
    );
    expect([...c.newIds]).toEqual(["b"]);
    expect([...c.remainingIds]).toEqual(["a"]);
  });

  it("banishes a finding that is gone from a finished scan that visited its page", () => {
    const c = compareScans(
      scan({ findings: [finding("a"), finding("b")] }),
      scan({ scanId: "s2", findings: [finding("a")] }),
    );
    expect(ids(c.banished)).toEqual(["b"]);
    expect(c.notRechecked).toEqual([]);
    expect(c.partial).toBe(false);
  });

  it("banishes nothing when the new scan is partial", () => {
    const c = compareScans(
      scan({ findings: [finding("a"), finding("b")] }),
      scan({ scanId: "s2", completed: false, findings: [] }),
    );
    expect(c.banished).toEqual([]);
    expect(ids(c.notRechecked)).toEqual(["a", "b"]);
    expect(c.partial).toBe(true);
  });

  it("does not banish a finding whose page the new scan did not visit", () => {
    const c = compareScans(
      scan({ findings: [finding("a", { pageUrl: "https://site.test/features.html" })] }),
      scan({ scanId: "s2", pagesVisited: ["https://site.test/"], findings: [] }),
    );
    expect(c.banished).toEqual([]);
    expect(ids(c.notRechecked)).toEqual(["a"]);
  });

  it("matches pages ignoring www, fragment, trailing slash and scheme", () => {
    const c = compareScans(
      scan({ findings: [finding("a", { pageUrl: "https://www.site.test/features.html#top" })] }),
      scan({ scanId: "s2", pagesVisited: ["http://site.test/features.html/"], findings: [] }),
    );
    expect(ids(c.banished)).toEqual(["a"]);
  });

  it("does not match a different page with the same start", () => {
    const c = compareScans(
      scan({ findings: [finding("a", { pageUrl: "https://site.test/features" })] }),
      scan({ scanId: "s2", pagesVisited: ["https://site.test/features-old"], findings: [] }),
    );
    expect(c.banished).toEqual([]);
  });

  describe("broken links", () => {
    const link = finding("l", { kind: "broken_link", severity: "high" });

    it("are banished when every link got an answer", () => {
      const c = compareScans(
        scan({ findings: [link] }),
        scan({ scanId: "s2", linksNotChecked: 0, findings: [] }),
      );
      expect(ids(c.banished)).toEqual(["l"]);
    });

    it("are not banished when some links were not checked (cap or timeout)", () => {
      const c = compareScans(
        scan({ findings: [link] }),
        scan({ scanId: "s2", linksNotChecked: 3, findings: [] }),
      );
      expect(c.banished).toEqual([]);
      expect(ids(c.notRechecked)).toEqual(["l"]);
    });

    it("are not banished when the scanner did not say (older report)", () => {
      const c = compareScans(
        scan({ findings: [link] }),
        scan({ scanId: "s2", linksNotChecked: null, findings: [] }),
      );
      expect(c.banished).toEqual([]);
    });

    it("do not hold other kinds back", () => {
      const c = compareScans(
        scan({ findings: [finding("e")] }),
        scan({ scanId: "s2", linksNotChecked: 40, findings: [] }),
      );
      expect(ids(c.banished)).toEqual(["e"]);
    });
  });

  it("sorts a mixed result into all four groups", () => {
    const previous = scan({
      findings: [
        finding("stay"),
        finding("gone"),
        finding("unseen", { pageUrl: "https://site.test/contact.html" }),
      ],
    });
    const current = scan({ scanId: "s2", findings: [finding("stay"), finding("fresh")] });
    const c = compareScans(previous, current);
    expect([...c.remainingIds]).toEqual(["stay"]);
    expect([...c.newIds]).toEqual(["fresh"]);
    expect(ids(c.banished)).toEqual(["gone"]);
    expect(ids(c.notRechecked)).toEqual(["unseen"]);
    expect(c.previous).toEqual({ scanId: "s1", startedAt: previous.startedAt, findings: 3 });
  });

  it("with a clean previous scan, everything now is new", () => {
    const c = compareScans(scan(), scan({ scanId: "s2", findings: [finding("a")] }));
    expect([...c.newIds]).toEqual(["a"]);
    expect(c.banished).toEqual([]);
  });
});

describe("addressKey", () => {
  it("treats the same address written differently as one", () => {
    const a = addressKey("https://www.Site.test/path/?b=2&a=1#frag");
    expect(addressKey("http://site.test/path?a=1&b=2")).toBe(a);
  });
  it("keeps different paths and sites apart", () => {
    expect(addressKey("https://site.test/a")).not.toBe(addressKey("https://site.test/b"));
    expect(addressKey("https://site.test/")).not.toBe(addressKey("https://other.test/"));
  });
  it("copes with something that is not a URL", () => {
    expect(addressKey("  Not A URL ")).toBe("not a url");
  });
});

describe("toStoredScan", () => {
  it("keeps only what the comparison needs", () => {
    const stored = toStoredScan(
      makeReport({
        stats: { pages: 1, clicks: 0, linksChecked: 5, linksNotChecked: 2 },
        findings: [makeFinding({ id: "x" })],
      }),
    );
    expect(stored.linksChecked).toBe(5);
    expect(stored.linksNotChecked).toBe(2);
    expect(Object.keys(stored.findings[0] ?? {}).sort()).toEqual([
      "id",
      "kind",
      "pageUrl",
      "severity",
      "title",
    ]);
    expect(JSON.stringify(stored)).not.toContain("screenshot");
    expect(JSON.stringify(stored)).not.toContain("Open https://");
  });

  it("marks links not checked as unknown for an older report", () => {
    expect(toStoredScan(makeReport()).linksNotChecked).toBeNull();
  });
});
