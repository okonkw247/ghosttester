import { loadConfig } from "./config.js";
import { log } from "./logger.js";
import { captureProof, createProofService } from "./proof.js";
import { createApp } from "./server.js";

const config = loadConfig();
const app = createApp({ proof: createProofService({ capture: captureProof }) });

const server = app.listen(config.port, "0.0.0.0", () => {
  log("info", "scanner listening", { port: config.port });
});

function shutdown(signal: string): void {
  log("info", "shutting down", { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
