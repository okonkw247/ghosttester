import { describe, expect, it } from "vitest";
import { ScanLock } from "./lock.js";

describe("ScanLock", () => {
  it("allows one holder at a time", () => {
    const lock = new ScanLock();
    const release = lock.tryAcquire();
    expect(release).toBeTypeOf("function");
    expect(lock.isHeld()).toBe(true);
    expect(lock.tryAcquire()).toBeUndefined();
    release!();
    expect(lock.isHeld()).toBe(false);
    expect(lock.tryAcquire()).toBeTypeOf("function");
  });

  it("release is idempotent and a stale release cannot free a newer holder", () => {
    const lock = new ScanLock();
    const first = lock.tryAcquire()!;
    first();
    const second = lock.tryAcquire()!;
    first(); // called again by a buggy caller
    expect(lock.isHeld()).toBe(true);
    expect(lock.tryAcquire()).toBeUndefined();
    second();
    expect(lock.isHeld()).toBe(false);
  });
});
