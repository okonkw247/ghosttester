import { loadConfig } from "./config.js";
import { log } from "./logger.js";
import { PRODUCTION_POLICY } from "./safety/resolve.js";
import { runSafetySelfCheck } from "./safety/self-check.js";
import { ScanLock } from "./scan/lock.js";
import { createRunner } from "./scan/runner.js";
import { createApp } from "./server.js";
import { ScanStore } from "./store/scan-store.js";

// Refuse to start if the address rule gives wrong answers (for example a wrong ipaddr.js copy).
runSafetySelfCheck();

const config = loadConfig();
if (config.allowedOrigins.length === 0) {
  log("warn", "ALLOWED_ORIGINS is empty: no browser origin can use the API");
}

const store = new ScanStore({ ttlMs: config.resultTtlMs });
const stopSweeper = store.startSweeper();
const lock = new ScanLock();
// The only policy production ever uses: real address rules and real DNS.
const policy = PRODUCTION_POLICY;
const runner = createRunner({
  store,
  policy,
  scanTimeoutMs: config.scanTimeoutMs,
  maxPages: config.maxPages,
});
const app = createApp({ config, store, runner, lock, policy });

const server = app.listen(config.port, "0.0.0.0", () => {
  log("info", "scanner listening", {
    port: config.port,
    trustProxyHops: config.trustProxyHops,
    maxPages: config.maxPages,
    commit: config.commit ?? "unknown",
  });
});

function shutdown(signal: string): void {
  log("info", "shutting down", { signal });
  stopSweeper();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
