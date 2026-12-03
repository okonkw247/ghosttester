import { z } from "zod";

/** Default page limit. Small on purpose: Chromium is what fills the 512 MB host. */
export const DEFAULT_MAX_PAGES = 2;

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  /** Comma-separated list of web origins allowed to call the API from a browser. Empty means none. */
  ALLOWED_ORIGINS: z.string().default(""),
  /** How many reverse proxies sit in front of the scanner. Decides which X-Forwarded-For entry is the client. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  SCAN_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(6),
  READ_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).max(10_000).default(240),
  SCAN_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(90_000),
  /**
   * Most pages one scan may open, including the start page. 1 to 5.
   * The default of 2 suits the 512 MB free Render instance. Raise it (up to 5) on a bigger one.
   */
  MAX_PAGES: z.coerce.number().int().min(1).max(5).default(DEFAULT_MAX_PAGES),
  RESULT_TTL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(1_800_000),
  /** Set by Render. Shown by /healthz so a deploy can be identified. */
  RENDER_GIT_COMMIT: z.string().max(64).optional(),
});

export interface Config {
  port: number;
  allowedOrigins: string[];
  trustProxyHops: number;
  scanRateLimitPerHour: number;
  readRateLimitPerMinute: number;
  scanTimeoutMs: number;
  /** Most pages one scan may open, 1 to 5. */
  maxPages: number;
  resultTtlMs: number;
  /** First 7 characters of the deployed commit, when known. */
  commit?: string;
}

function parseOrigins(raw: string): string[] {
  const origins: string[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    let origin: string | undefined;
    try {
      const url = new URL(entry);
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.origin === entry &&
        !entry.includes("*")
      ) {
        origin = url.origin;
      }
    } catch {
      origin = undefined;
    }
    if (origin === undefined) {
      throw new Error(
        "Invalid configuration: ALLOWED_ORIGINS: each entry must be an origin such as https://app.example.com (scheme, host, optional port, no path, no wildcard)",
      );
    }
    origins.push(origin);
  }
  return [...new Set(origins)];
}

/** Parse configuration from environment variables. Throws a readable error, never echoes values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const e = parsed.data;
  const config: Config = {
    port: e.PORT,
    allowedOrigins: parseOrigins(e.ALLOWED_ORIGINS),
    trustProxyHops: e.TRUST_PROXY_HOPS,
    scanRateLimitPerHour: e.SCAN_RATE_LIMIT_PER_HOUR,
    readRateLimitPerMinute: e.READ_RATE_LIMIT_PER_MINUTE,
    scanTimeoutMs: e.SCAN_TIMEOUT_MS,
    maxPages: e.MAX_PAGES,
    resultTtlMs: e.RESULT_TTL_MS,
  };
  if (e.RENDER_GIT_COMMIT) config.commit = e.RENDER_GIT_COMMIT.slice(0, 7);
  return config;
}
