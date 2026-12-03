#!/usr/bin/env node
/**
 * Smoke test for a running scanner, local or deployed.
 *
 *   node apps/scanner/scripts/smoke.mjs https://ghosttester.onrender.com
 *   node apps/scanner/scripts/smoke.mjs http://127.0.0.1:8080 --origin http://localhost:3000
 *
 * Flags:
 *   --origin <url>     an allowed web origin, to check the CORS headers
 *   --check-client-ip  compare the address the server sees with this machine's public address (deployed only)
 *   --spoof            send forged X-Forwarded-For values and expect them NOT to dodge the rate limit
 *   --rate-limit       run real scans until the hourly limit answers 429 (uses the whole hourly budget)
 *
 * Exit code 0 when every check passes, 1 otherwise.
 */

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/+$/, "");
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

if (!base) {
  console.error(
    "Usage: node smoke.mjs <scanner-url> [--origin <url>] [--check-client-ip] [--spoof] [--rate-limit]",
  );
  process.exit(2);
}

let failures = 0;
const pass = (name, extra = "") => console.log(`PASS  ${name}${extra ? `  ${extra}` : ""}`);
const fail = (name, extra = "") => {
  failures++;
  console.log(`FAIL  ${name}${extra ? `  ${extra}` : ""}`);
};
const check = (name, ok, extra = "") => (ok ? pass(name, extra) : fail(name, extra));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(path, init = {}) {
  const started = Date.now();
  const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return {
    status: res.status,
    headers: res.headers,
    json,
    bytes: Buffer.from(text, "binary"),
    ms: Date.now() - started,
  };
}

const postScan = (body, headers = {}) =>
  call("/api/scans", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

console.log(`Scanner: ${base}\n`);

// ---- 1. health ------------------------------------------------------------------------------
{
  const r = await call("/healthz");
  check(
    "GET /healthz is ok",
    r.status === 200 && r.json?.ok === true,
    `(${r.ms} ms, commit ${r.json?.commit ?? "unknown"})`,
  );
  check(
    "security headers are set",
    r.headers.get("x-content-type-options") === "nosniff" && !r.headers.get("x-powered-by"),
  );
}

// ---- 2. routes that must not exist --------------------------------------------------------------
for (const [method, path] of [
  ["GET", "/proof.jpg"],
  ["POST", "/proof.jpg"],
  ["GET", "/api/scans"],
  ["GET", "/"],
]) {
  const r = await call(path, { method });
  check(`${method} ${path} is 404`, r.status === 404, `(got ${r.status})`);
}

// ---- 3. inputs that must be refused ---------------------------------------------------------------
const refused = [
  ["http://localhost", "blocked_target"],
  ["http://127.0.0.1", "blocked_target"],
  ["http://169.254.169.254", "blocked_target"],
  ["http://169.254.169.254/latest/meta-data/", "blocked_target"],
  ["http://[::1]", "blocked_target"],
  ["http://0x7f.1", "blocked_target"],
  ["http://2130706433", "blocked_target"],
  ["http://10.0.0.1", "blocked_target"],
  ["http://192.168.1.1", "blocked_target"],
  ["http://metadata.google.internal", "blocked_target"],
  ["file:///etc/passwd", "invalid_url"],
  ["ftp://example.com", "invalid_url"],
  ["https://user:pw@example.com", "invalid_url"],
  ["https://example.com:8443", "invalid_url"],
];
for (const [url, code] of refused) {
  const r = await postScan({ url, consent: true });
  check(
    `refuses ${url}`,
    r.status === 400 && r.json?.error?.code === code,
    `(got ${r.status} ${r.json?.error?.code ?? ""}, want 400 ${code})`,
  );
}
{
  const r = await postScan({ url: "https://example.com" });
  check(
    "refuses a scan without consent",
    r.status === 400 && r.json?.error?.code === "consent_required",
    `(got ${r.status} ${r.json?.error?.code ?? ""})`,
  );
  const t = await call("/api/scans", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ url: "https://example.com", consent: true }),
  });
  check("refuses text/plain (cross-site form trick)", t.status === 415, `(got ${t.status})`);
  const u = await postScan({
    url: "https://this-name-does-not-exist-ghosttester.invalid",
    consent: true,
  });
  check(
    "reports an unresolvable name",
    u.status === 400 && u.json?.error?.code === "unresolvable_host",
    `(got ${u.status} ${u.json?.error?.code ?? ""})`,
  );
}

// ---- 4. CORS ---------------------------------------------------------------------------------------------------
{
  const evil = await call(`/api/scans/${"a".repeat(22)}`, {
    headers: { Origin: "https://evil.example" },
  });
  check(
    "refuses a foreign Origin",
    evil.status === 403 && !evil.headers.get("access-control-allow-origin"),
    `(got ${evil.status})`,
  );
  const allowed = option("--origin");
  if (allowed) {
    const ok = await call(`/api/scans/${"a".repeat(22)}`, { headers: { Origin: allowed } });
    check(
      `allows Origin ${allowed}`,
      ok.status === 404 && ok.headers.get("access-control-allow-origin") === allowed,
      `(got ${ok.status}, ACAO ${ok.headers.get("access-control-allow-origin")})`,
    );
    const pre = await call("/api/scans", {
      method: "OPTIONS",
      headers: {
        Origin: allowed,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    check(
      "answers the preflight",
      pre.status === 204 && pre.headers.get("access-control-allow-origin") === allowed,
      `(got ${pre.status})`,
    );
  } else {
    console.log("SKIP  allowed-origin check (pass --origin <url>)");
  }
}

// ---- 5. which address does the server think the client has? ------------------------------------------
{
  const seen = await call("/api/client-ip");
  console.log(
    `INFO  server sees ip=${seen.json?.ip} hops=${seen.json?.hops} X-Forwarded-For=${JSON.stringify(seen.json?.forwardedFor)}`,
  );
  if (flag("--check-client-ip")) {
    let mine;
    try {
      mine = (
        await (await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(10_000) })).text()
      ).trim();
    } catch {
      mine = undefined;
    }
    if (!mine) fail("could not look up this machine's public address");
    else
      check(
        "server sees this machine's real public address",
        seen.json?.ip === mine,
        `(server ${seen.json?.ip}, machine ${mine})`,
      );
  }
}

// ---- 6. a real scan -----------------------------------------------------------------------------------------------------
let scanOk = false;
{
  console.log(
    "\nStarting a real scan of https://example.com (the first request after idle can take 30+ s on a free instance)...",
  );
  const accepted = await postScan({ url: "https://example.com", consent: true });
  check(
    "POST /api/scans accepts a real scan",
    accepted.status === 202 && typeof accepted.json?.scanId === "string",
    `(got ${accepted.status}, ${accepted.ms} ms)`,
  );
  if (accepted.status === 202) {
    const id = accepted.json.scanId;
    let snap;
    let polls = 0;
    let lastPercent = -1;
    let monotonic = true;
    const deadline = Date.now() + 120_000;
    for (;;) {
      const r = await call(`/api/scans/${id}`);
      polls++;
      snap = r.json;
      if (!snap || r.status !== 200) {
        fail("status endpoint answers 200", `(got ${r.status})`);
        break;
      }
      if (snap.progress.percent < lastPercent) monotonic = false;
      lastPercent = snap.progress.percent;
      if (snap.status !== "running" || Date.now() > deadline) break;
      await sleep(2000);
    }
    if (snap) {
      check(
        "scan finishes as done",
        snap.status === "done",
        `(status ${snap.status}, ${polls} polls)`,
      );
      check("progress never decreased", monotonic);
      check(
        "progress is 100 only when done",
        snap.status === "done" ? snap.progress.percent === 100 : snap.progress.percent < 100,
      );
      check(
        "report is present",
        Boolean(snap.report) && snap.report.pagesVisited?.length >= 1,
        snap.report ? `(visited ${snap.report.pagesVisited.join(", ")})` : "",
      );
      console.log("INFO  log:");
      for (const line of snap.log ?? []) console.log(`        [${line.level}] ${line.message}`);
      if (snap.latestScreenshotId) {
        const img = await fetch(
          `${base}/api/scans/${id}/screenshots/${snap.latestScreenshotId}.jpg`,
        );
        const bytes = Buffer.from(await img.arrayBuffer());
        check(
          "screenshot is a JPEG",
          img.status === 200 &&
            bytes[0] === 0xff &&
            bytes[1] === 0xd8 &&
            bytes[2] === 0xff &&
            img.headers.get("content-type") === "image/jpeg",
          `(${bytes.length} bytes)`,
        );
      } else {
        fail("a screenshot was captured");
      }
      scanOk = snap.status === "done";
    }
  }
}

// ---- 7. optional: forged X-Forwarded-For must not dodge the rate limit ---------------------------------------
if (flag("--spoof")) {
  console.log(
    "\nSending 35 invalid POSTs, each with a different forged X-Forwarded-For (limit is 30 per minute)...",
  );
  let limitedAt = 0;
  for (let i = 1; i <= 35; i++) {
    const forged = `198.51.100.${i}, 203.0.113.${i}`;
    const r = await postScan({ url: "http://localhost" }, { "X-Forwarded-For": forged });
    if (r.status === 429) {
      limitedAt = i;
      break;
    }
  }
  check(
    "forged X-Forwarded-For does not create new rate-limit buckets",
    limitedAt > 0,
    limitedAt
      ? `(limited at request ${limitedAt})`
      : "(never limited: the header is trusted too far)",
  );
}

// ---- 8. optional: the hourly limit -----------------------------------------------------------------------------------------
if (flag("--rate-limit")) {
  console.log(
    "\nRunning scans until the hourly limit answers 429. This uses this address's whole hourly budget.",
  );
  let accepted = 0;
  for (let i = 1; i <= 12; i++) {
    const r = await postScan({ url: "https://example.com", consent: true });
    if (r.status === 429) {
      check(
        "hourly limit answers 429 with Retry-After",
        Number(r.headers.get("retry-after")) > 0,
        `(after ${accepted} accepted scans, Retry-After ${r.headers.get("retry-after")} s)`,
      );
      accepted = -1;
      break;
    }
    if (r.status === 503) {
      await sleep(5000);
      i--;
      continue;
    }
    if (r.status !== 202) {
      fail(
        "scan accepted while testing the limit",
        `(got ${r.status} ${r.json?.error?.code ?? ""})`,
      );
      break;
    }
    accepted++;
    for (let n = 0; n < 60; n++) {
      await sleep(2000);
      const s = await call(`/api/scans/${r.json.scanId}`);
      if (s.json?.status !== "running") break;
    }
  }
  if (accepted !== -1) fail("hourly limit never answered 429", `(${accepted} scans accepted)`);
}

console.log(
  `\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}${scanOk ? "" : "  (real scan did not finish)"}`,
);
process.exit(failures === 0 ? 0 : 1);
