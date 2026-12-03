import { beforeEach, describe, expect, it } from "vitest";
import type { StoredScan } from "./exorcism";
import {
  findPrevious,
  loadScans,
  MAX_PER_ADDRESS,
  MAX_TOTAL,
  saveScan,
  STORAGE_KEY,
} from "./history";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

function scan(n: number, over: Partial<StoredScan> = {}): StoredScan {
  return {
    scanId: `scan${n}`,
    targetUrl: "https://site.test/",
    startedAt: new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString(),
    completed: true,
    pagesVisited: ["https://site.test/"],
    linksChecked: 3,
    linksNotChecked: 0,
    findings: [
      {
        id: "a",
        kind: "console_error",
        severity: "medium",
        title: "A",
        pageUrl: "https://site.test/",
      },
    ],
    ...over,
  };
}

let storage: MemoryStorage;
beforeEach(() => {
  storage = new MemoryStorage();
});

describe("saveScan and loadScans", () => {
  it("round-trips a finished scan", () => {
    expect(saveScan(scan(1), storage)).toBe(true);
    expect(loadScans(storage)).toEqual([scan(1)]);
  });

  it("never saves a partial scan", () => {
    expect(saveScan(scan(1, { completed: false }), storage)).toBe(false);
    expect(loadScans(storage)).toEqual([]);
  });

  it("saving the same scan twice keeps one copy", () => {
    saveScan(scan(1), storage);
    saveScan(scan(1), storage);
    expect(loadScans(storage)).toHaveLength(1);
  });

  it("keeps the newest 3 scans per address", () => {
    for (let n = 1; n <= 5; n++) saveScan(scan(n), storage);
    const kept = loadScans(storage).map((s) => s.scanId);
    expect(kept).toHaveLength(MAX_PER_ADDRESS);
    expect(kept).toEqual(["scan5", "scan4", "scan3"]);
  });

  it("keeps different addresses apart and caps the total at 30", () => {
    for (let n = 1; n <= 40; n++)
      saveScan(scan(n, { targetUrl: `https://site${n}.test/` }), storage);
    const all = loadScans(storage);
    expect(all).toHaveLength(MAX_TOTAL);
    expect(all[0]?.scanId).toBe("scan40");
    expect(all.some((s) => s.scanId === "scan1")).toBe(false);
  });

  it("saves only compact data", () => {
    saveScan(scan(1), storage);
    const raw = storage.getItem(STORAGE_KEY) ?? "";
    expect(raw).not.toMatch(/screenshot|fixPrompt|steps/);
  });
});

describe("loadScans with bad data", () => {
  it.each([
    ["not json", "{oops"],
    ["a string", JSON.stringify("hi")],
    ["null", "null"],
    ["no scans list", JSON.stringify({ version: 1 })],
    ["scans is not a list", JSON.stringify({ scans: "x" })],
  ])("returns nothing for %s", (_name, raw) => {
    storage.setItem(STORAGE_KEY, raw);
    expect(loadScans(storage)).toEqual([]);
  });

  it("drops malformed scans and keeps the good ones", () => {
    const bad = [
      { ...scan(2), completed: "yes" },
      {
        ...scan(3),
        findings: [{ id: "a", kind: "made_up", severity: "high", title: "t", pageUrl: "u" }],
      },
      {
        ...scan(4),
        findings: [{ id: "a", kind: "page_error", severity: "huge", title: "t", pageUrl: "u" }],
      },
      { ...scan(5), startedAt: "not a date" },
      { ...scan(6), pagesVisited: [1, 2] },
      { ...scan(7), linksChecked: "six" },
      { ...scan(8), linksNotChecked: "x" },
      null,
      42,
    ];
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, scans: [scan(1), ...bad] }));
    expect(loadScans(storage).map((s) => s.scanId)).toEqual(["scan1"]);
  });

  it("limits the length of stored text", () => {
    const long = "x".repeat(5000);
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scans: [
          scan(1, {
            findings: [
              {
                id: "a",
                kind: "page_error",
                severity: "high",
                title: long,
                pageUrl: "https://site.test/",
              },
            ],
          }),
        ],
      }),
    );
    expect(loadScans(storage)[0]?.findings[0]?.title.length).toBe(300);
  });
});

describe("long addresses", () => {
  it("keeps a long address whole, so a rescan of it still finds the earlier scan", () => {
    const long = `https://site.test/${"segment/".repeat(200)}?token=${"x".repeat(300)}`;
    expect(long.length).toBeGreaterThan(1900);
    const earlier = scan(1, { targetUrl: long, pagesVisited: [long] });
    saveScan(earlier, storage);
    expect(loadScans(storage)[0]?.targetUrl).toBe(long);
    expect(findPrevious(scan(2, { targetUrl: long }), loadScans(storage))?.scanId).toBe("scan1");
  });
});

describe("storage that fails", () => {
  it("reads nothing when getItem throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(loadScans(broken)).toEqual([]);
  });

  it("does not throw when setItem throws (storage full)", () => {
    const full = new MemoryStorage();
    full.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    expect(saveScan(scan(1), full)).toBe(false);
  });

  it("does nothing when the browser blocks local storage", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    try {
      expect(loadScans()).toEqual([]);
      expect(saveScan(scan(1))).toBe(false);
    } finally {
      if (original) Object.defineProperty(window, "localStorage", original);
    }
  });
});

describe("findPrevious", () => {
  it("picks the newest finished scan of the same address that started earlier", () => {
    const scans = [scan(1), scan(2), scan(4), scan(3, { targetUrl: "https://other.test/" })];
    expect(findPrevious(scan(5), scans)?.scanId).toBe("scan4");
    expect(findPrevious(scan(3), scans)?.scanId).toBe("scan2");
  });

  it("matches the same address written differently", () => {
    const scans = [scan(1, { targetUrl: "https://www.site.test" })];
    expect(findPrevious(scan(2, { targetUrl: "http://site.test/" }), scans)?.scanId).toBe("scan1");
  });

  it("ignores the scan itself, partial scans and later scans", () => {
    const scans = [scan(2), scan(1, { completed: false }), scan(9)];
    expect(findPrevious(scan(2), scans)).toBeUndefined();
    expect(findPrevious(scan(5), [scan(1, { completed: false })])).toBeUndefined();
  });

  it("returns nothing on the first scan", () => {
    expect(findPrevious(scan(1), [])).toBeUndefined();
  });
});
