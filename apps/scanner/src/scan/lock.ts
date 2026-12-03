/**
 * One scan at a time on the whole scanner. A scan holds the lock from the moment it is accepted
 * until its runner has closed the browser, whatever the outcome.
 */
export class ScanLock {
  private held = false;

  /** Returns a release function, or undefined if a scan is already running. Release is idempotent. */
  tryAcquire(): (() => void) | undefined {
    if (this.held) return undefined;
    this.held = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held = false;
    };
  }

  isHeld(): boolean {
    return this.held;
  }
}
