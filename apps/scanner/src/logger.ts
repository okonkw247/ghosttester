type Level = "info" | "warn" | "error";

/**
 * Minimal structured logger: one JSON object per line on stdout.
 * Callers must pass only ids, counts and short messages. Never page bodies, cookies or headers.
 */
export function log(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}
