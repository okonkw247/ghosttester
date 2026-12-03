# Tasks: GhostTester v1

Work one top-level task at a time, in order. Each task ends with **Verify** (run it and report real output) and **Commit point**.

**Branches and deploys (solo project):** work happens on a feature branch. Once a task's tests pass, it is committed and merged into `main`, and `main` is pushed. Render deploys from `main`. Task 1 is pre-authorised for this. For later tasks I ask before merging, because every merge to `main` deploys to the public server (see `steering/workflow.md`).

Every task is labelled **MUST-HAVE** or **OPTIONAL**. All must-haves come first (tasks 1 to 9). Optional tasks (10 to 12) start only after task 9 is done and you say go. Tasks 10, 11 and 12 were never built (see their status lines).

`_Req x.y_` points to `requirements.md`. `[you]` marks a step only you can do (accounts, dashboards).

## Overview

| # | Task | Priority | Needs |
|---|---|---|---|
| 1 | Deploy proof: hardcoded screenshot of `https://example.com` | MUST-HAVE (safety gate) | none |
| 2 | Safety layer and egress guard (no public routes yet) | MUST-HAVE (safety) | 1 |
| 3 | Scan API behind the safety gates | MUST-HAVE (safety) | 2 passing |
| 4 | Public demo site with deliberate bugs | MUST-HAVE | 3 (to verify reachability) |
| 5 | Bug detection: links, console, page errors, failed requests | MUST-HAVE | 3, 4 |
| 6 | Home form, polling hook and report screen | MUST-HAVE | 5 |
| 7 | Fix prompt and health score | MUST-HAVE | 5, 6 |
| 8 | Scanning screen (live progress by polling) and states | MUST-HAVE | 6 |
| 9 | README, deployment and final end-to-end run | MUST-HAVE | 1 to 8 |
| 13 | "What this means for visitors" line on each finding | ADDED | 6, 7 |
| 14 | Exorcism mode: compare with the previous scan in the browser | ADDED | 6, 7, 13 |
| 15 | "What the ghost checked" box and README proof section | ADDED | 5, 6, 9 |
| 10 | Dead-button detection ("possible") | OPTIONAL, **NOT BUILT** (skipped by the owner) | 9 |
| 11 | Element highlight in screenshots | OPTIONAL, **NOT BUILT** (skipped by the owner) | 9 |
| 12 | Visual polish | OPTIONAL, **NOT BUILT** (never started) | 9 |

Cutting rule: if time runs short, drop optional tasks, then trim polish inside task 8. Never trim tasks 1 to 3 or the safety checks inside later tasks.

---

# MUST-HAVE TASKS

---

- [x] 1. Deploy proof: the scanner on Render screenshots one hardcoded URL — **MUST-HAVE (safety gate)**

  Goal: prove Chromium runs on the real host, and measure memory and cold start, while the public server accepts **no user input at all**.

  - [x] 1.1 Create root `package.json` (npm workspaces `apps/*`), `tsconfig.base.json`, Prettier and ESLint config. Do not add `.kiro` to `.gitignore`.
  - [x] 1.2 Create `apps/scanner` with TypeScript, Express, Playwright, Vitest. Add `config.ts` (zod-parsed env) and `GET /healthz`.
  - [x] 1.3 Add `GET /proof.jpg`: `const PROOF_URL = "https://example.com"` in source, no env var, no query, no header, no body read. One browser at a time (second caller gets `503 scanner_busy`), route handler aborts every request not to `example.com` or `www.example.com`, 5-minute cache of the JPEG.
  - [x] 1.4 Tests: config parsing. `/proof.jpg` ignores `?url=http://localhost` and any `X-` header (the screenshot is still of example.com). A test fails the build if the source contains any other route that reads a URL from the request.
  - [x] 1.5 Write `apps/scanner/Dockerfile` (Playwright base image matching the npm version, non-root, health check). The sandbox cannot run containers (podman has no `conmon`), so the image itself is first built on Render. Instead, every Dockerfile stage was replayed in a clean temp directory (`npm ci`, version-match guard, `tsc` build, `npm ci --omit=dev`, run from the runtime layout). That replay found and fixed a missing `tsconfig.base.json` copy.
  - [x] 1.6 [you] Create the Render Web Service from the repo, **branch `main`** (Docker, Dockerfile path `apps/scanner/Dockerfile`, context repo root, health check `/healthz`). Share the URL.
  - [x] 1.7 Request `/proof.jpg` on the deployed URL. Record cold-start time and peak memory. If the tier is too small, recommend the cheapest tier that fits.
    **Result on Render Free (512 MB):** `/healthz` 200, `/proof.jpg` returns a 1280x720 JPEG of example.com (39,280 bytes), and the same bytes come back when the query string and headers try to choose a URL. No user-URL route exists (`POST /api/scans`, `GET /api/scans/x`, `POST /proof.jpg`, `GET /` all 404). Cold start after more than 20 minutes idle: **33 s** to the first response, then 0.08 s warm. A fresh Chromium capture took **3.2 s** and **4.7 s** (two samples). The 512 MB Free instance completed every capture. Peak memory is not observable from outside, so read it on the Render dashboard (Metrics, Memory) while a scan runs in task 5. If it shows kills or restarts, move to `1c-2g`.

  **Verify:** `curl -o proof.jpg {render-url}/proof.jpg` returns a JPEG that shows the example.com page. `/healthz` returns `{"ok":true}`. `curl "{render-url}/proof.jpg?url=http://169.254.169.254"` still returns the example.com image.

  **Commit point:** `feat(scanner): hardcoded screenshot proof and docker image`

  _Req 18.1, 18.2, 2.9, 17.4, 17.5_

---

- [x] 2. Safety layer and egress guard — **MUST-HAVE (safety)**

  Goal: build and test everything that stands between a user URL and the network. No new public route is added in this task, and nothing is deployed with a user-URL route.

  - [x] 2.1 `safety/url-validate.ts` with tests: schemes, credentials, ports, length, localhost-style names, decimal/octal/hex IPs, fragment stripping, bracketed IPv6.
  - [x] 2.2 `safety/ip-policy.ts` with table-driven tests for every blocked range, IPv4-mapped IPv6, the metadata address, and a few allowed public addresses.
  - [x] 2.3 `safety/egress-proxy.ts` with tests: refuses blocked IPs, connects to the resolved IP only (rebinding test where the lookup changes its answer on the second call), supports `CONNECT` and plain HTTP, idle timeout, byte cap, clean close.
    Added `safety/resolve.ts` (resolve once, reject if any answer is internal), `safety/request-policy.ts` and `safety/self-check.ts`. Found and fixed by test: `http.request` with `agent: false` ignores `createConnection` and dials the host itself, which would have bypassed the guard.
  - [x] 2.4 Browser containment (design 4.4) and a minimal internal runner: launch Chromium through the guard with `bypass: "<-loopback>"`, contained context, visit a URL, take one screenshot. Not reachable from any route yet.
    Also added `scan/redirect-chain.ts` (design 4.4a). Playwright's `route()` never sees redirect hops, so without it a 302 to another site was followed by Chromium before any check ran.
  - [x] 2.5 Local fixture site (`apps/scanner/test/fixtures`) with the redirect and client-side-navigation routes from design section 8.
  - [x] 2.6 Safety end-to-end tests, **production policy**: fixture on `127.0.0.1` refused; browser navigation to loopback refused (proves `<-loopback>`); redirect to loopback refused; client-side navigation to another site aborted; non-http(s) request aborted. **Test policy** (loopback allowed): redirect to a different site gives `redirected_off_site`.
  - [x] 2.7 Run the `safety.md` review checklist and report each line.

  **Verify:** `npm test` passes in `apps/scanner` and prints the safety test names. I paste the output.

  **Commit point:** `feat(scanner): url validation, ip policy, egress guard, browser containment`

  _Req 2.1-2.8, 3.4, 3.5, 3.6, 3.7, 3.9_

---

- [x] 3. Scan API behind the safety gates — **MUST-HAVE (safety)**

  Goal: user URLs become acceptable only now, and only through the tested guard.

  - [x] 3.1 **Gate:** re-run the task 2 suite. If anything fails, stop here.
  - [x] 3.2 Call `runSafetySelfCheck()` in `main.ts` before listening and exit on failure. `createApp(deps)`, config additions (`ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS`, `SCAN_RATE_LIMIT_PER_HOUR`, `READ_RATE_LIMIT_PER_MINUTE`, `RESULT_TTL_MS`), security headers, CORS allowlist, JSON size limit.
  - [x] 3.3 `POST /api/scans`: zod schema, `consent: true` check, URL validation, DNS pre-flight, `ScanLock` (503), per-IP scan limit (429).
  - [x] 3.4 In-memory store with TTL and 20-record cap, log ring buffer (50), `snapshot()`. `GET /api/scans/{id}` returns the full `ScanSnapshot` with `Cache-Control: no-store`, read limit (429), 404 when unknown or expired. Screenshot route.
  - [x] 3.5 Runner (visit-only for now): start page via `visitStartPage` (guard, redirect preflight, contained browser), base screenshot, log lines, progress, `done`. Off-site redirect gives `failed` with `redirected_off_site`.
  - [x] 3.6 API tests with supertest: every error code, `Retry-After`, CORS allowed and denied origin, trust-proxy IP handling, lock released after success and after failure, snapshot shape for running, done and failed, both rate limits.
  - [x] 3.7 **Delete `/proof.jpg`** and its test, and replace the "no route reads a URL" test with one asserting that only `POST /api/scans` does.
  - [x] 3.8 Merge to `main` (Render deploys from `main`). No Render settings are required for the first deploy: `ALLOWED_ORIGINS` defaults to empty and `TRUST_PROXY_HOPS` to 1. Confirm the new build is live by checking that `/healthz` shows the new commit and `/proof.jpg` returns 404.
  - [x] 3.9 **Deployed smoke test** with `node apps/scanner/scripts/smoke.mjs https://ghosttester.onrender.com`: every blocked input returns its code, a real scan of `https://example.com` reaches `done`, and the screenshot is a JPEG.
  - [x] 3.10 **Verify the client address and remove the diagnostic.** Run `smoke.mjs ... --check-client-ip --spoof`. It compares the address the server sees with this machine's public address and sends 35 requests with forged `X-Forwarded-For` values. If the addresses differ or the forged requests never hit the limit, change `TRUST_PROXY_HOPS` in Render's environment and run it again. When it passes, delete `GET /api/client-ip` (and its route-list entry in `test/public-routes.test.ts`) in a follow-up commit.
    **Result:** Render needs `TRUST_PROXY_HOPS=3` (Cloudflare, then its load balancer). With 1 the key was a load-balancer address that varied between requests. After setting 3 the server saw this machine's real address even with four forged leading `X-Forwarded-For` entries, and `smoke.mjs --spoof` passed. The diagnostic route is deleted.
  - [x] 3.12 Follow-ups found by the deployed smoke test. (a) The guard reported connection resets and half-sent requests as "malformed requests" (Chromium opens speculative sockets and drops them), which put a false `Refused connection to (malformed)` line in every scan log. Only real parse errors are reported now, once per connection. (b) Cloudflare answers some inputs, such as `http://2130706433`, with its own HTML 403 page before the request reaches the scanner. The smoke script accepts that for that one input and nothing else. **The web app (6.4) must show a friendly message for a non-JSON 403.**
  - [x] 3.13 Memory discipline before task 5 (design 4.4c). One browser and one page at a time, pages closed after use and `withPage` as the only way to get a page, `MAX_PAGES` (default 2, maximum 5), no flags that hide evidence. Measured about 130 MB (18 to 20 percent) less Chromium memory on a three-page crawl. Images are verified to still load, with a test that a missing image is still requested and still broken.
  - [x] 3.11 [you] Set `ALLOWED_ORIGINS` in Render once the web app exists (task 9.4). Until then browsers cannot call the scanner, and curl still can.
    Done: Render answers `access-control-allow-origin: https://ghosttester-web.vercel.app`.

  **Verify:** `npm test` passes, then the deployed smoke test. Inputs and expected results:

  | Input | Expected |
  |---|---|
  | `http://localhost`, `http://127.0.0.1`, `http://169.254.169.254`, `http://[::1]`, `http://0x7f.1`, `http://2130706433`, `http://10.0.0.1`, `http://192.168.1.1`, `http://metadata.google.internal` | 400 `blocked_target` |
  | `file:///etc/passwd`, `ftp://example.com` | 400 `invalid_url` |
  | `https://user:pw@example.com`, `https://example.com:8443` | 400 `invalid_url` |
  | `https://example.com` without consent | 400 `consent_required` |
  | `Content-Type: text/plain` | 415 |
  | a name that does not exist | 400 `unresolvable_host` |
  | a foreign `Origin` header | 403 `origin_not_allowed` |
  | `GET /proof.jpg`, `GET /` | 404 |
  | `https://example.com` with consent | 202, then `done` with a JPEG screenshot |
  | the 7th accepted scan within an hour (`--rate-limit`, optional, uses the whole hourly budget) | 429 `rate_limited` with `Retry-After` |

  **Commit point:** `feat(scanner): scan API with consent, rate limits and polling snapshot`

  _Req 1.6, 2.9, 12.1, 12.2, 12.10, 14.1-14.4, 14.6, 16.2-16.4, 17.6_

---

- [x] 4. Public demo site with deliberate bugs — **MUST-HAVE**

  Goal: a site you own, at a public URL, with known bugs for testing and the video.

  - [x] 4.1 Create `apps/demo` as in design section 6: `index.html`, `about.html`, `contact.html`, `features.html`, CSS, two small scripts. Home page banner says the bugs are deliberate. `noindex` on every page. No forms, no `vercel.json` rewrites.
  - [x] 4.2 Plant bugs 1 to 6 exactly as in the design table.
  - [x] 4.3 Write `apps/demo/README.md`: the bug table, expected findings and severities, expected score (58, "Haunted"), and how to deploy.
  - [x] 4.4 Check locally with a plain static file server in the background: each page loads; `/pricing-old.html` returns 404; `/api/featured` returns 404; `/img/missing-ghost.png` returns 404; the browser console shows the two planted errors.
    Checked with a real browser instead of by eye: `apps/scanner/test/demo-site.e2e.test.ts` (24 tests) serves the folder with Vercel's behaviour, loads every page in Chromium and asserts the exact console errors, page errors and 404s. Every planted bug is present and nothing else is. Seven mutations (fixing a bug, adding an unplanned bug, adding a form, adding an off-site script, reordering the nav) are each caught. The home page links to Features first, so the default 2-page scan reaches all six bugs.
  - [x] 4.5 [you] Create a second Vercel project from the repo: root directory `apps/demo`, framework "Other", no build command. Turn off Deployment Protection for it. Share the production URL.
  - [x] 4.6 Verify the **scanner host** can reach it: run a scan of the demo URL against the deployed scanner (visit-only runner is enough) and confirm the screenshot shows the demo home page, not a Vercel login page.
    **Result (2026-12-03):** the demo is public at `https://ghosttester-demo.vercel.app` (200 on all pages, real 404s for the three planted missing URLs, `X-Robots-Tag: noindex`, no login or redirects). The Render scanner (`ef87514`) scanned it to `done` in 5.5 s and the screenshot shows the Ghost Pantry home page with the purple banner, not a Vercel login page.

  **Verify:** the demo URL opens in a normal browser without login. The scanner's screenshot shows the demo page. `curl -I {demo}/pricing-old.html` returns 404.

  **Commit point:** `feat(demo): public demo site with planted bugs`

  _Req 18.4-18.8_

---

- [x] 5. Bug detection: links, console errors, page errors, failed requests — **MUST-HAVE**

  Goal: the ghost finds four of the five bug types with evidence, inside the limits. No clicking.

  - [x] 5.1 Extend the local fixture with the planted problems in design section 8 (broken links, console and page errors, failed image, script and `fetch`, hanging route).
  - [x] 5.2 `scan/detectors.ts` and `report/dedupe.ts` with unit tests: severity matrix, "Failed to load resource" drop, `ERR_ABORTED` ignored, merge counts, visited-404 page merges with the link checker's finding.
    Done as `report/findings.ts` (merge, title, steps, expected text, sort) and `scan/detectors.ts`. Text from the site is cleaned by `report/sanitize.ts`. A linked page that answers 404 is no longer opened and merged with the link check; the redirect preflight sees the status, so it is skipped and reported once.
  - [x] 5.3 Page planning and navigation: same-site rule with `www` equivalence, URL normalisation, skip file extensions and denylisted paths, at most `MAX_PAGES` pages (default 2). Open pages only through `withPage`. Run `followRedirects` before every `page.goto`.
    Done in `scan/urls.ts` (`pageKey`, `planPages`, `LinkCollector`), `scan/session.ts`, `scan/page-load.ts` and `scan/scan-site.ts`. Added `safety/action-url.ts`: the scanner never visits or link-checks a URL that looks like `/logout`, `/delete/12` or `/checkout`.
  - [x] 5.4 Console, page error and network listeners wired into detectors. Start-page failure ends with `start_page_failed` and a `critical` finding.
  - [x] 5.5 `scan/link-checker.ts` through the guard with undici `ProxyAgent`: HEAD then GET fallback, redirect cap, concurrency 4, 100-link cap, status classification (internal all 4xx/5xx; external only 404, 410, 5xx, connection failure).
    `link-checker.ts` ends each link as ok, status, failed, blocked or unverified. A guard 502 on a plain `http://` link counts as a connection error for the HEAD to GET retry. A test found it only worked for `https://` links at first.
  - [x] 5.6 Screenshots: one base shot per page, 25-shot cap, `latestScreenshotId`, screenshot route returns the right bytes.
  - [x] 5.7 Progress calculation (design 4.11) with unit tests: monotonic, capped at 99 until done.
  - [x] 5.8 Deadline: global 90 s `AbortController`, partial report with `stopReason: "timeout"`. Test with the hanging fixture route.
    The timeout test found a real race: after the deadline closed the browser, a second `close()` returned before Chromium had finished shutting down, so the next scan could hit `BrowserBusyError`. `closeBrowser()` is now memoized. Also: the scan closes the browser before the link check, and a test watches the machine to prove it.
  - [x] 5.9 Integration test: scan the fixture and assert the exact findings, assert no more than `MAX_PAGES` pages and never two pages open at once, assert zero clicks.
    `test/detection-demo.e2e.test.ts` scans the demo and asserts the six findings of the README table at 1, 2 and 5 pages, plus: no finding from the clean pages, only GET and HEAD sent to the site, never more than the page limit, never more than one Chromium page, no Chromium process during the link check or after the scan. `test/scan-site.e2e.test.ts` covers a start page that fails, a partial report on a timeout, action links, the 100-link cap and off-site redirects. The old per-test `visitStartPage` is a test helper over the real `scanSite`.
  - [x] 5.10 `GET /api/scans/{id}` returns the report with `score` and `fixPrompt` as empty placeholders until task 7.
    The report has real findings and the severity counts. `score.value` is 0 and `label` is `pending` until task 7, so no placeholder claims a score of 100. Fix prompts stay empty.
  - [x] 5.11 [you] Push and redeploy. Scan the public demo URL through the deployed scanner and compare the findings with `apps/demo/README.md`.
    **Done early, locally:** the built scanner (production policy, real DNS and internet) scanned the live demo at `https://ghosttester-demo.vercel.app` and returned exactly the six README findings in 1.7 s: 3 high and 3 medium, on the right pages. The deployed Render scan (commit `6e2775d`, `/healthz` ok) then returned the same six findings, nothing else: 3 high and 3 medium, on the right pages.

  **Verify:** `npm test` passes. The deployed scan of the demo site returns the six planted findings and nothing unexpected. I paste the findings list.

  **Commit point:** `feat(scanner): detect broken links, console errors, page errors, failed requests`

  _Req 4.1, 4.3-4.8, 5.1-5.6, 6.1-6.4, 7.1-7.5, 9.1, 9.3, 9.4, 12.8_

---

- [x] 6. Home form, polling hook and report screen — **MUST-HAVE**

  Goal: a usable app in the browser: start a scan, wait, read the report.

  - [x] 6.1 Scaffold `apps/web` (Next.js App Router, TypeScript strict, Tailwind). Add the theme tokens from `ui-style.md` and fonts through `next/font`.
  - [x] 6.2 `lib/types.ts` (copy of the scanner contract), `lib/api.ts`, `lib/normalize-url.ts` with tests, `.env.example`.
  - [x] 6.3 `lib/usePollScan.ts`: `setTimeout` chain every 2 s, one request in flight, stops on `done`, `failed`, 404 and unmount, 3 consecutive failures give `unreachable`, `Try again` resumes. Tests with fake timers for each of those paths.
  - [x] 6.4 `HomeScreen`: a "waking the ghost" state and a POST timeout of at least 60 s (Render Free cold start measured at 33 s), headline, URL box, permission checkbox, "Release the ghost", disabled logic, a message for each API error code (including `scanner_busy` and `rate_limited` with wait time), `?url=` prefill.
  - [x] 6.5 `/scan/[id]`: loading, scanning placeholder (percent text only, the full view is task 8), expired, unreachable and failed states.
  - [x] 6.6 `ReportView`: score area, label, formula, severity counts, pages visited, duration, partial-scan note, `FindingCard` (title, severity badge with text, screenshot, steps, error, copy button disabled until task 7), "Scan again", empty state.
  - [x] 6.7 Component tests: `FindingCard` renders hostile strings such as `<img src=x onerror=alert(1)>` as plain text; `ReportView` empty and partial states.
  - [x] 6.8 Manual check against a local scanner and the fixture, with screenshots at 360, 768 and 1280 px.

  Notes: the scanning view (`ScanningView`, `LogPanel`, `LatestShot`, `ProgressBar`, ghost animation, reduced-motion) was built in this task to match the approved mockup, so task 8.1 and part of 8.3 are already in place. Tasks 8.2 to 8.6 remain. `ghost` token is now `#5cffb1` (from the mockup). The score ring shows "not scored yet" while the scanner reports `pending`, until task 7. 6.8 was run against a local scanner scanning the live demo site (the fixture is on localhost, which the production policy refuses); screenshots at 360, 768 and 1280 px, no horizontal scroll.

  **Verify:** `npm test` and `npm run typecheck` pass. Screenshots show home and report at three widths with no horizontal scroll.

  **Commit point:** `feat(web): home form, polling hook and report screen`

  _Req 1.1-1.5, 12.3-12.6, 12.9, 12.10, 13.1-13.7, 14.5, 15.2-15.4, 15.6_

---

- [x] 7. Fix prompt and health score — **MUST-HAVE**

  - [x] 7.1 `report/score.ts` with tests: zero findings, floor at 0, label boundaries (39/40, 69/70, 89/90), formula string.
  - [x] 7.2 `report/fix-prompt.ts` with tests: every finding kind in use, truncation at 500, control-character removal, code-fence neutralisation, injection strings stay inside the data block, no unfilled `{placeholders}`.
  - [x] 7.3 Wire score and prompts into report building. Findings sorted by severity, then occurrences.
  - [x] 7.4 `lib/clipboard.ts` and `CopyPromptButton`: copy, "Copied" for 2 s, manual-copy fallback with a visible text area. Tests with the Clipboard API mocked to succeed and to fail.
  - [x] 7.5 End-to-end check: scan the demo site, expect score 58 "Haunted", and show one prompt of each kind in chat for your review.

  Notes: the prompt keeps the five sections (Page, Element, Steps, Error, Expected) but puts every site-supplied value inside a fenced `DATA (untrusted)` block, one block per section, instead of one block at the end. This follows requirement 11.3 (page text only inside data blocks) and means the page URL and steps are also fenced. Runs of three or more backticks inside values become apostrophes. 7.5 was run on a local scanner against the live demo: score 58 "Haunted", and prompts for broken link, failed request, page error and console error, plus `page_load_failed` from scanning `/nope.html` (80, "A few spooks"). `dead_button` has no detector until task 10, so its prompt was built by hand for review.

  **Verify:** `npm test` passes in both apps. The demo scan shows 58 and prompts that match the template.

  **Commit point:** `feat: health score and fix prompts`

  _Req 10.1-10.5, 11.1-11.6_

---

- [x] 8. Scanning screen (live progress by polling) and states — **MUST-HAVE**

  Goal: the scanning experience and every remaining state, using the polling hook from task 6.

  - [x] 8.1 `ScanningView`: floating inline-SVG ghost, `LogPanel` (monospace, `aria-live="polite"`, stick-to-bottom, level word for `warn` and `block`), `LatestShot`, progress bar with `role="progressbar"` and percent.
  - [x] 8.2 Loading skeleton, `unreachable` panel with "Try again", `failed` panel with the scanner's message, busy and rate-limited messages on the home screen.
  - [x] 8.3 `prefers-reduced-motion` stops the ghost animation. Visible focus ring on every interactive element. Touch targets at least 44 px. Contrast check on each token pair in use.
  - [x] 8.4 Responsive pass with screenshots at 360, 768 and 1280 px of home, scanning, report, empty report, expired, failed and unreachable.
  - [x] 8.5 Refresh test: reload `/scan/{id}` mid-scan and confirm the log and progress reappear from the snapshot with no extra logic.
  - [x] 8.6 Component tests for `ScanningView` and `LogPanel` (levels, 50-line input, hostile strings as text).

  Results (2026-12-03): 8.1 to 8.2 were built with the web app (task 6). 8.3: `prefers-reduced-motion` turns off every animation globally (checked in a real browser: ghost `animation-name: none`), a visible focus ring is set once for `:focus-visible`, and no tap target on any of 15 screens is under 44 px. Contrast of every token pair in use (WCAG AA 4.5:1 needed): text on bg 16.4, text on surface 15.3, muted on bg 6.7, muted on surface 6.3, muted on surface-2 5.8, ghost on bg 15.4, spirit on bg 7.2, spirit on surface 6.8, severity colours on surface 6.2 (critical), 8.7 (high), 12.3 (medium), 7.8 (low), bg text on the ghost button 15.4. All pass. 8.4: the 75-combination responsive run (15 screens at 360, 768, 1280 and two landscape phone sizes) found no overflow, no text under 13 px and no small tap targets. 8.5: in a real browser against a local scanner, a reload during a scan showed the same percent (10) and both log lines straight away, from the snapshot alone. 8.6: `LogPanel` (7 tests: live log, level words, 50 lines, hostile text, stick to bottom) and `ScanningView` (8 tests: real percent, pages and findings, clamping, screenshot placeholder).

  **Verify:** tests pass. Screenshots of every state. A refresh mid-scan shows the current log and percent.

  **Commit point:** `feat(web): scanning screen with live progress`

  _Req 12.7, 12.8, 15.1-15.6_

---

- [x] 9. README, deployment and final end-to-end run — **MUST-HAVE**

  - [x] 9.1 README: what it is, screenshot, how it works, safety model, limits, local setup, env vars, deploy to Render and Vercel, the demo site and its expected report, known limitations (bot-protected sites, no clicking unless task 10 is done), licence.
  - [x] 9.2 Confirm `LICENSE` is MIT with the right holder. The holder line now reads "Adams Solaris", as given by the owner on 2026-12-03, and the rest of the file is the standard MIT text. Confirm `.gitignore` excludes `.env*` except `.env.example` and does not match `.kiro`.
  - [x] 9.3 Both `.env.example` files complete and matching `config.ts` and `tech.md`.
  - [x] 9.4 [you] Deploy `apps/web` to Vercel (root directory `apps/web`, `NEXT_PUBLIC_SCANNER_URL`). Set `ALLOWED_ORIGINS` on Render to the Vercel URL.
  - [x] 9.5 Deployed end-to-end run: scan the demo site from the live web app, watch the progress, read the report, copy a prompt. Trigger the busy and rate-limit messages once each.
  - [x] 9.6 Final `safety.md` checklist, `git ls-files .kiro`, `npm audit` summary, and a list of anything left undone.

  Results (2026-12-03):
  - 9.1 `README.md` written with live URLs, screenshots in `docs/screenshots/`, limits, the third-party-embed limitation, env vars, Render and Vercel steps, and a link to `docs/kiro-usage.md` (draft). It states the design mockup was made with Claude.
  - 9.2 `LICENSE` is MIT. Holder line reads "Adams x project_shadow-operator": **owner then gave the holder as "Adams Solaris" and `LICENSE` was changed to match (2026-12-03).** `.gitignore` ignores `.env` and `.env.*` except `.env.example`, and does not match `.kiro` (`git check-ignore` returns nothing for `.kiro` and both `.env.example` files).
  - 9.3 Both `.env.example` files list every variable `config.ts` reads (`RENDER_GIT_COMMIT` is set by Render, so it stays a comment) and match `tech.md`. The scanner example uses `TRUST_PROXY_HOPS=0` for local use, as documented in the file.
  - 9.4 Done by the owner: web app at `https://ghosttester-web.vercel.app`, `NEXT_PUBLIC_SCANNER_URL` set, `ALLOWED_ORIGINS` set on Render.
  - 9.5 Live run in a real browser at 360 px: scan of the demo reached the report with score 58 "Haunted", six cards, no horizontal scroll, "Copy fix prompt" put a full prompt on the clipboard, "Copied" reverted after 2 s. The rate-limit message ("a lot lately... about 52 minutes") was triggered on the live app. **The busy message was checked against a local scanner and web app, not the live ones**: the live hourly allowance had already been used, and the scanner checks the hourly limit before the busy check, so busy could not be reached again for about an hour.
  - 9.6 Checklist: no scanner code changed in this task (documentation, screenshots and this file only), so every item is unchanged from task 7's report. `git ls-files .kiro` lists the six steering files and three spec files. `npm audit`: 0 vulnerabilities (all and production-only). Licences of production dependencies: 83 MIT, 8 Apache-2.0, 6 ISC, 2 BSD-3-Clause, 1 0BSD, plus `geist` (SIL Open Font), `caniuse-lite` (CC-BY-4.0 data) and the `sharp-libvips` binaries (LGPL-3.0, optional dependencies of Next.js that the app does not call directly); nothing copyleft is linked into this project's own code.
  - Left undone: optional tasks 10, 11 and 12 (skipped on purpose); the task 8 checks (`ScanningView` and `LogPanel` component tests, refresh-mid-scan test, responsive screenshots of every state) were not run; the cosmetic Render log line under Known issues is still open.

  **Verify:** the deployed app completes a scan of the demo site with score 58. `git ls-files .kiro` lists the steering and spec files.

  **Commit point:** `docs: readme and deployment notes`

  _Req 17.1-17.7, 16.1, 18.8_

---

# ADDED TASKS (requested after the first release, built before the optional tasks)

Both are web-only. They change no scanner code, no API field and no safety rule.

---

- [x] 13. "What this means for visitors" line — **ADDED**

  - [x] 13.1 Add requirement 19 and design 5.5a (done in the spec).
  - [x] 13.2 `lib/impact.ts`: a fixed template per finding kind, plus the other-website sentence when the problem's address is on a different host. Unit tests: every kind has text, no text from the finding leaks in (hostile strings in title and message), the other-website sentence appears only for a different host (`www` equivalence), `dead_button` says it is a guess.
  - [x] 13.3 `VisitorImpact` in `FindingCard`, visible without opening "Show evidence". Component test with hostile strings.
  - [x] 13.4 Check on the live demo scan: a line on all six cards, and the `.invalid` link gets the other-website sentence.

  Result: the line shows on all six cards of a live-style demo scan and the `.invalid` link gets the other-website sentence (checked in a real browser: 6 lines, 1 other-website sentence).

  **Verify:** `npm test` and `npm run typecheck` pass. Screenshot of a report at 360 px.

  **Commit point:** `feat(web): plain-English impact line on each finding`

  _Req 19.1-19.5_

---

- [x] 14. Exorcism mode — **ADDED**

  - [x] 14.1 Add requirement 20 and design 5.5b (done in the spec).
  - [x] 14.2 `lib/exorcism.ts` with tests: same finding stays "remaining"; gone finding is banished only when the scan completed, the page was visited and (for links) the link cap was not hit; partial scan banishes nothing; unvisited page gives "not rechecked"; new finding is new; `www`, fragment and trailing-slash differences in page keys; first scan has no comparison.
  - [x] 14.3 `lib/history.ts` with tests: round trip, caps (3 per address, 30 total), malformed JSON, malformed entries dropped, storage that throws, partial scans not saved, saving the same scan twice.
  - [x] 14.4 `usePreviousScan` and the UI: `ExorcismSummary`, `BanishedList` with the fade-out, "Still haunting" and "New" tags on cards, "Not rechecked" note. `prefers-reduced-motion` shows the final state with no movement. Component tests for each state and for no comparison.
  - [x] 14.5 Manual check: two scans of the demo with a changed copy of the demo (one bug fixed, one added) against a local scanner, screenshots at 360 px, plus a reduced-motion run. Real browser, real local storage.

  Notes: one scanner change was needed. `Report.stats.linksNotChecked` (links over the 100 cap plus links left unverified) is added to the contract in both `types.ts` files, as an optional field. The web app banishes a broken link only when it is exactly 0, so a reload against an older scanner (field missing) never banishes a link. No safety rule, route, limit or network path changed.
  14.5 was run in a real browser against a local scanner and web app, scanning the live demo: scan 1 at `MAX_PAGES=1` (4 findings, no panel), scan 2 at 2 pages (4 still haunting, 2 new, 0 banished), scan 3 at 1 page (0 banished, the 2 `/features.html` findings "not rechecked", 4 still haunting). **The banished case was simulated**: there is no way to fix the live demo, so one extra finding on `/` was added to the saved earlier scan, and the next view showed "1 banished". The fade-out was captured mid-way and at the end, and under `prefers-reduced-motion` the ghost has `animation-name: none` and the check mark is shown at once.

  **Verify:** `npm test` and `npm run typecheck` pass. Screenshots show banished, remaining and new, and a partial scan banishing nothing.

  **Commit point:** `feat(web): exorcism mode compares a rescan with the previous report`

  _Req 20.1-20.8_

---

- [x] 15. "What the ghost checked" box and README proof section — **ADDED**

  - [x] 15.1 Requirement 21 and design 5.5c.
  - [x] 15.2 `CheckedBox` (web only, no scanner change) with 12 tests: numbers come from the report (3 pages, 37 links in the test, not the demo's), per-check counts, links with no answer, older scanner without `linksNotChecked`, click count, page limit given and not given, timed-out and start-page-failed scans, hostile page addresses.
  - [x] 15.3 README "Proof" section from measured results (test counts from a fresh run, the deployed smoke test, live demo scans, task 1 and 3.13 measurements).
  - [x] 15.4 Real-browser check on a local scanner scanning the live demo: the box shows 2 pages, 6 links, 2 / 1 / 1 / 2 problems per check, no clicks, page limit 2; no overflow at 360, 768 and 1280 px. The 75-combination responsive script (including long addresses and landscape phones) still finds no overflow, no text under 13 px and no tap target under 44 px.

  **Verify:** `npm test` and `npm run typecheck` pass.

  **Commit point:** `feat(web): what the ghost checked box, README proof section`

  _Req 21.1-21.6_

---

# OPTIONAL TASKS

Start only after task 9 is done and you say go. Each one can be skipped without breaking v1.

---

- [ ] 10. Dead-button detection ("possible") — **OPTIONAL, NOT BUILT**

  **Status (2026-12-03): not built.** The owner decided to skip this task. No click code exists in the scanner, and the ghost never clicks. Nothing below was started, so every box stays unticked on purpose.

  The only task that makes the ghost click. All of requirement 3 applies in full, and clicking stays off until 10.2 to 10.5 pass (requirement 3.8).

  - [ ] 10.1 Extend the local fixture: a form with a submit button, a button inside a form with explicit `type="button"`, "Delete account" and "Log out" decoys, a working "Show menu" toggle, a "Save draft" button that does nothing, and the `/__hits` counter.
  - [ ] 10.2 `safety/click-policy.ts` with table tests: safe and unsafe examples, joined tokens such as `logOut`, form rules, hidden and disabled elements.
  - [ ] 10.3 Mutation block: abort non-GET/HEAD requests during a click, log as blocked, same-site blocked requests count as activity, third-party ones do not. Tests with the fixture.
  - [ ] 10.4 `scan/explorer.ts`: reload per click, candidate extraction, activity detection, per-page budget, 10-click cap. **Not wired into the runner until 10.2 and 10.3 pass.**
  - [ ] 10.5 Integration test: `/__hits` shows zero hits after a full scan, no decoy was clicked, "Save draft" is flagged "possible", "Show menu" is not, clicks never exceed 10, the form was never submitted.
  - [ ] 10.6 Progress weights change to 0.5 / 0.3 / 0.2 with updated unit tests. Add `clicking` phase to logs.
  - [ ] 10.7 UI: "Possible" tag on dead-button cards (already in `FindingCard`), checked with a real finding.
  - [ ] 10.8 Update `apps/demo/README.md` and the README: expected demo score changes (add one `low` finding: 57), and the clicking safety rules are described.
  - [ ] 10.9 Run the `safety.md` checklist again, plus a deployed scan of the demo site confirming the decoy buttons were not clicked (the page text they would change is unchanged in the screenshot).

  **Verify:** `npm test` passes including the zero-hits test. Deployed demo scan shows the new "possible" finding and the score from the updated table.

  **Commit point:** `feat(scanner): possible dead-button detection with click safety`

  _Req 8.1-8.6, 3.1-3.3, 4.2, 18.9_

---

- [ ] 11. Element highlight in screenshots — **OPTIONAL, NOT BUILT**

  **Status (2026-12-03): not built.** The owner decided to skip this task. Screenshots are the plain page shot, with no outline on the problem element. Design note kept for later: the scanner closes the browser before the link check, so highlighting a broken link needs either a separate evidence-page budget (a change to safety rule 9) or drawing on the saved screenshot from positions recorded during the visit.

  - [ ] 11.1 For findings tied to a visible element (broken link, and dead button if task 10 is done): scroll into view, apply a temporary outline, capture, remove it. Fall back to the base shot when the element is hidden.
  - [ ] 11.2 Tests with the fixture: highlighted shot differs from the base shot, hidden element falls back, shot cap still holds.

  **Verify:** the demo scan's broken-link finding shows the link outlined. I show the image.

  **Commit point:** `feat(scanner): highlight the problem element in screenshots`

  _Req 9.2_

---

- [ ] 12. Visual polish — **OPTIONAL**

  **Status (2026-12-03): not built.** Never started. The visual work that did happen (responsive pass, text size, wrapping) is recorded under tasks 6, 8 and 13 to 15.

  - [ ] 12.1 Glow on primary button and score, spacing and type scale refinement, score ring animation, shimmer on progress bar (all disabled under `prefers-reduced-motion`).
  - [ ] 12.2 Ghost illustration details and small touches on the home headline.
  - [ ] 12.3 Copy review of every message for tone and clarity.
  - [ ] 12.4 Screenshots at 360, 768 and 1280 px, before and after.

  **Verify:** screenshots, no horizontal scroll, contrast still passes.

  **Commit point:** `style(web): visual polish`

  _Req 15.1_

---

## Known issues

| Issue | Impact | Status |
|---|---|---|
| A scan log on Render can show `[block] Refused connection to (malformed) (malformed request)` before "Opening ...". Found on the deployed smoke test of `e778009`. The guard's filter ignores connection resets and half-sent requests, and the line does not appear locally under Node 22 or Node 26 (the Render image runs Node 26), in 20 unit tests or in 9 real scans. Something in the Render environment still sends the guard bytes that Node's HTTP parser rejects. | Cosmetic. Scans complete normally, and nothing is blocked by it. The text is misleading because nothing was refused. | Open, deliberately not worked on. If it needs fixing later, the first step is to log the parser's error code (for example `HPE_INVALID_METHOD`) with the event, so the next deploy shows the cause. |

## Things only you can do

| When | What |
|---|---|
| Task 1.6 | Create the Render service and share its URL |
| Task 3.11 | Set `ALLOWED_ORIGINS` in Render once the web app exists |
| Task 4.5 | Create the second Vercel project for the demo site, turn off Deployment Protection, share the URL |
| Task 5.11 | Let Render redeploy before the demo scan |
| Task 9.4 | Create the Vercel project for the web app, set env vars, update `ALLOWED_ORIGINS` |
