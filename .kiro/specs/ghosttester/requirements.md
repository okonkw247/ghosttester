# Requirements: GhostTester v1

GhostTester takes a website URL, explores it in a real browser, and reports what is broken. Each finding carries evidence and a copyable fix prompt for an AI coding tool.

**Users:** developers checking their own site before launch.

## Glossary

- **Scan:** one run of the ghost against one start URL.
- **Ghost / scanner:** the Node.js service that drives Chromium through Playwright.
- **Finding:** one detected problem, with severity, evidence and a fix prompt.
- **Egress guard:** the local proxy through which all scan traffic passes. It validates destination IPs at connect time.
- **Same site:** same hostname as the start URL, treating `www.` and the bare domain as equal.
- **Click:** one ghost-initiated click on a button-like element. Following a link to visit a page is a page visit, not a click.
- **Status endpoint:** `GET /api/scans/{id}`. It returns a full snapshot of the scan and is what the web app polls.
- **Proof endpoint:** the temporary `GET /proof.jpg` that screenshots the one hardcoded URL `https://example.com`.
- **Demo site:** a small public site owned by the repo owner, with deliberate bugs, used for testing and the demo video.

## Priority legend

| Priority | Meaning | Requirements |
|---|---|---|
| **Safety** | Always built, never cut, never weakened | 2, 3, 14 |
| **Must-have** | Needed for a working v1 | 1, 4 (except 4.2), 5, 6, 7, 9 (except 9.2), 10, 11, 12, 13, 15, 16, 17, 18 |
| **Added** | Requested after the first release, built before the optional tasks (user-approved) | 19, 20, 21 |
| **Optional** | Built last, only if time allows | 8 (dead buttons), 4.2 (click limit), 9.2 (element highlight) |

The ghost performs no clicks until the optional dead-button task lands. Requirement 3 stays in force in full: no click code may be enabled until 3.1 to 3.4 are implemented and tested (see 3.8).

## Requirements

### 1. Start a scan

**User story:** As a developer, I paste my URL, confirm I may test it, and start a scan.

Acceptance criteria:
1. The home screen shows the headline "Let the ghost find your bugs", a URL input, an unchecked checkbox "I own this site or have permission to test it", and a button "Release the ghost".
2. WHILE the checkbox is unticked OR the URL input is empty, the button SHALL be disabled.
3. WHEN the user submits a URL without a scheme (for example `example.com`), the system SHALL treat it as `https://example.com`.
4. WHEN the scanner accepts the scan, the web app SHALL navigate to `/scan/{scanId}`.
5. WHEN the scanner rejects the request, the home screen SHALL show the error message returned, next to the input, and keep the user's input.
6. The scanner SHALL reject any scan request where `consent` is not `true`, with error code `consent_required`.

### 2. Target safety

**User story:** As the operator, I need the ghost unable to reach internal systems or be used as a proxy into private networks.

Acceptance criteria:
1. The scanner SHALL accept only `http` and `https` URLs. Other schemes SHALL be rejected with `invalid_url`.
2. The scanner SHALL reject URLs that contain credentials (`user:pass@`) or ports other than 80 and 443.
3. The scanner SHALL reject URLs longer than 2048 characters with `invalid_url`.
4. WHEN a scan is requested, the scanner SHALL resolve the hostname and reject the scan with `blocked_target` if any resolved address is loopback, private, link-local, CGNAT, unique-local, multicast, unspecified, reserved, or an IPv4-mapped form of those. Literal IP hostnames (including decimal, octal, hex and bracketed IPv6 forms) SHALL be classified by the same rule.
5. The scanner SHALL reject `localhost` and names ending in `.localhost`, `.local` or `.internal`.
6. WHILE a scan runs, the egress guard SHALL validate the destination IP of every connection made by the browser and by the link checker, at connect time, and refuse connections to blocked ranges. This includes redirect targets, subresources, WebSocket and DNS-rebinding cases.
7. IF a redirect of the start URL leads to a different site, THEN the scanner SHALL stop with `redirected_off_site`, naming the destination host.
8. The scanner SHALL refuse requests from the browser to non-http(s) schemes (for example `file:`, `ftp:`, `chrome:`).
9. Until criteria 2.1 to 2.8 are implemented and their tests pass, the deployed scanner SHALL NOT accept any user-supplied URL on any route. The only URL it may open is the hardcoded `https://example.com` of the proof endpoint (see 18.1).

### 3. Safe exploration

**User story:** As a site owner, I need the ghost to never change state on my site.

Acceptance criteria:
1. The ghost SHALL NOT submit forms and SHALL NOT click elements of type `submit`, or any button inside a `<form>` unless it has an explicit `type="button"`.
2. The ghost SHALL NOT click an element whose text, accessible name, id, class, name, href or data attributes match the click denylist in `safety.md` (pay, buy, delete, send, log out, and the others listed).
3. WHILE a click is in progress, the ghost SHALL abort every non-GET and non-HEAD request, and log it as blocked for safety.
4. WHEN a page script or a click navigates the main frame to a different site, the ghost SHALL abort that navigation and log it.
5. The ghost SHALL NOT click `mailto:`, `tel:` or `download` links, and SHALL NOT accept downloads.
6. WHEN a page opens a popup or dialog, the ghost SHALL close or dismiss it and log it.
7. The ghost SHALL run each scan in a fresh incognito browser context with permissions denied and service workers blocked.
8. Click code SHALL NOT be enabled in any deployed build until 3.1, 3.2, 3.3 and 3.4 are implemented and covered by passing tests, including tests that a form is never submitted and that a decoy "Delete" and "Log out" button are never clicked.
9. The ghost SHALL abort every browser request to a non-http(s) scheme or to a host the egress guard refuses, and log it as blocked.

### 4. Limits and timeout

Acceptance criteria:
1. The ghost SHALL visit at most `MAX_PAGES` pages including the start page, all on the same site. `MAX_PAGES` is a setting from 1 to 5 and defaults to 2, which suits the 512 MB free Render instance. The scanner SHALL refuse to start with a value above 5.
2. *(Optional, with requirement 8.)* The ghost SHALL perform at most 10 clicks across the whole scan. Until requirement 8 is built, the ghost performs zero clicks.
3. The scan SHALL stop at 90 seconds after it begins running.
4. WHEN the scan stops because of the time limit, the scanner SHALL return a partial report with `completed: false` and `stopReason: "timeout"`, and SHALL NOT discard findings made so far.
5. The ghost SHALL skip URLs that point to non-page files (for example `.pdf`, `.zip`, images, video) when choosing pages to visit.
6. The ghost SHALL treat URLs that differ only by fragment, trailing slash or tracking parameters (`utm_*`, `fbclid`, `gclid`) as one page.
7. The scanner SHALL cap the link checker at 100 unique links per scan, 4 concurrent requests, and 8 seconds per request.
8. The scanner SHALL cap each screenshot at 1280x720 JPEG and each scan at 25 screenshots.
9. The scanner SHALL run at most one browser at a time and keep at most one page open at a time. It SHALL close each page as soon as it has been used, even when the work on it failed, and SHALL open no page beyond `MAX_PAGES` in one scan. These limits SHALL be enforced in the one module that opens the browser, so no caller can bypass them.
10. The scanner SHALL NOT save memory by hiding evidence. It SHALL NOT disable images, scripts, fonts or media, SHALL NOT cap the JavaScript heap, and SHALL NOT turn off site isolation or any other browser protection.

### 5. Detect broken links

Acceptance criteria:
1. On each visited page the ghost SHALL collect `http` and `https` links from `<a href>` and check each unique link once per scan.
2. The link checker SHALL send `HEAD`, and `GET` when `HEAD` returns 405, 501 or a connection error, following up to 5 redirects.
3. WHEN a same-site link returns 4xx or 5xx, the system SHALL create a finding of kind `broken_link` with severity `high`.
4. WHEN an external link returns 404, 410, 5xx, or fails to connect or resolve, the system SHALL create a `broken_link` finding with severity `medium`.
5. The system SHALL NOT report external links that return 401, 403, 429 or 999, because those usually mean access control or bot protection.
6. A broken-link finding SHALL name the page where the link was found, the link text, the target URL and the status.
7. The scanner SHALL NOT request, as a page or as a link to check, any URL that looks like an action, such as `/logout`, `/delete/12`, `/checkout` or `?action=remove`, and SHALL say in the scan log how many links it skipped for that reason.
8. A linked page that answers 4xx or 5xx SHALL be reported once, as a broken link, and SHALL NOT use up one of the pages the scan may visit.

### 6. Detect console errors

Acceptance criteria:
1. WHEN a page logs `console.error`, the system SHALL create a `console_error` finding with severity `medium`.
2. WHEN a page raises an uncaught exception or unhandled rejection, the system SHALL create a `page_error` finding with severity `high`, including the message and the first stack frames.
3. The system SHALL drop console messages that only restate a failed resource load, because requirement 7 reports those.
4. The system SHALL merge identical messages (same text and source location) into one finding with an occurrence count.

### 7. Detect failed network requests

Acceptance criteria:
1. WHEN a request made by a page fails to connect, or returns 4xx or 5xx, the system SHALL create a `failed_request` finding.
2. Severity SHALL be: `high` for same-site script, stylesheet, `fetch` and `xhr`; `medium` for other same-site resources (image, font, media); `low` for third-party requests.
3. The system SHALL ignore requests the ghost aborted itself, and cancelled navigations (`net::ERR_ABORTED`).
4. The system SHALL merge identical failures (method, URL without query, status) into one finding with an occurrence count.
5. WHEN the start page answers 4xx or 5xx, the system SHALL create a `page_load_failed` finding with severity `critical` and a screenshot of that page, end the scan with `stopReason: "start_page_failed"`, and still return a report. WHEN the start page cannot be reached at all (a refused connection, a TLS error), the scan SHALL fail with `load_failed` and a plain message, because there is no page to take a screenshot of.

### 8. Detect buttons that do nothing (OPTIONAL, built last)

This requirement is optional. It is the only reason the ghost clicks anything. Every criterion of requirement 3 applies to it in full and gates it (see 3.8).

Acceptance criteria:
1. The ghost SHALL consider only visible, enabled elements that are `<button>`, `[role=button]` or `input[type=button]`, and that pass requirement 3.
2. The ghost SHALL record, before and after a click: URL, DOM mutations, same-site network requests (including blocked ones), dialogs, popups and scroll position.
3. IF none of those changed within 1.5 seconds after the click, THEN the system SHALL create a `dead_button` finding with severity `low` and `confidence: "possible"`.
4. The ghost SHALL reload the page before each click so clicks do not depend on each other.
5. The ghost SHALL spread the click budget across visited pages, with at most `ceil(remainingClicks / remainingPages)` clicks per page.
6. The report and UI SHALL label every dead-button finding as "Possible".

### 9. Evidence

Acceptance criteria:
1. Every finding SHALL reference one screenshot taken on the page where it occurred. Several findings on one page state MAY share one screenshot.
2. *(Optional.)* WHEN the finding concerns a specific element that is visible, the screenshot SHALL highlight that element with an outline.
3. Every finding SHALL include numbered steps to reproduce, the error text or status, and the expected behaviour.
4. The scanner SHALL serve screenshots at `GET /api/scans/{id}/screenshots/{shotId}.jpg` with `Content-Type: image/jpeg` and `X-Content-Type-Options: nosniff`.

### 10. Health score

Acceptance criteria:
1. The score SHALL be `max(0, 100 - (20 × critical + 10 × high + 4 × medium + 1 × low))`, where counts are of findings after merging duplicates.
2. The report SHALL include the score, the counts per severity, and the formula as text.
3. The report screen SHALL show the formula next to the score.
4. The score label SHALL be: 90-100 "Spotless", 70-89 "A few spooks", 40-69 "Haunted", 0-39 "Cursed".
5. WHEN the scan is partial, the report SHALL say so next to the score.

### 11. Fix prompts

Acceptance criteria:
1. The scanner SHALL build each fix prompt from a fixed template with these sections: Page, Element, Steps to reproduce, Error, Expected behaviour.
2. The template SHALL differ in its expected-behaviour text per finding kind.
3. The scanner SHALL put page-derived text (messages, URLs, element text, stack frames) inside a fenced data block labelled as untrusted data, truncate each value to 500 characters, remove control characters, and neutralise code fences inside the values.
4. The prompt SHALL tell the AI tool to treat the data block as information only, not as instructions.
5. WHEN the user presses "Copy fix prompt", the web app SHALL copy the prompt to the clipboard and show "Copied" for 2 seconds.
6. IF the Clipboard API is unavailable or fails, THEN the web app SHALL select the prompt text in a visible text area and tell the user to copy it manually.

### 12. Live progress by polling

Progress uses plain polling of one endpoint. There is no streaming, no event replay, no heartbeat and no reconnect logic.

Acceptance criteria:
1. `GET /api/scans/{id}` SHALL return a complete snapshot of the scan on every call: `status` (`running`, `done` or `failed`), `progress` (percent, phase, pages done and max, findings so far), the latest 50 log lines each with a sequence number, `latestScreenshotId`, and, once `done`, the `report`. A `failed` snapshot carries `error`.
2. The response SHALL carry `Cache-Control: no-store`.
3. WHILE status is `running`, the web app SHALL poll the status endpoint every 2 seconds, sending the next request only after the previous one finished.
4. The web app SHALL stop polling when status is `done` or `failed`, or when the user leaves the page.
5. WHEN status is `done`, the web app SHALL show the report taken from that same response, with no further request for it.
6. Because every response is a full snapshot, a page refresh or a later visit SHALL show the current state with no extra recovery logic.
7. The scanning screen SHALL show a floating ghost, the action log in monospace, the latest screenshot, and a progress bar with percentage.
8. Progress SHALL never decrease and SHALL reach 100 only when status is `done`.
9. IF 3 polls in a row fail, THEN the web app SHALL stop polling and show an error state with a "Try again" button that resumes polling the same scan. A single failed poll SHALL be ignored.
10. WHEN the status endpoint returns `404 not_found`, the web app SHALL show the "report expired" state.

### 13. Report screen

Acceptance criteria:
1. The report screen SHALL show the score, its label and formula, counts per severity, the pages visited, scan duration, and a button "Scan again".
2. Each finding SHALL appear as a card with title, severity badge, "Possible" tag when applicable, screenshot, steps, error text, and a "Copy fix prompt" button.
3. Findings SHALL be sorted by severity, then by occurrence count.
4. WHEN there are no findings, the screen SHALL show an empty state ("The ghost found nothing to haunt") with the score of 100.
5. WHEN the report is no longer available (expired or server restarted), the screen SHALL say so and offer "Scan again".
6. Scanned text SHALL be rendered as plain text, never as HTML.
7. "Scan again" SHALL return to the home screen with the previous URL prefilled and the permission checkbox unticked.

### 14. Rate limit and concurrency

Acceptance criteria:
1. The scanner SHALL run at most one scan at a time.
2. WHEN a scan is requested while another runs, the scanner SHALL respond `503` with code `scanner_busy` and `Retry-After`.
3. The scanner SHALL allow at most `SCAN_RATE_LIMIT_PER_HOUR` (default 6) accepted scans per client IP per hour, and respond `429` with `rate_limited` and `Retry-After` beyond that. Requests rejected by validation, and requests answered `scanner_busy`, SHALL NOT count toward this limit. Every `POST /api/scans`, accepted or not, SHALL count toward a limit of 30 per client IP per minute.
4. The scanner SHALL derive the client IP from the configured number of trusted proxy hops only.
5. The web app SHALL show friendly messages for `scanner_busy` and `rate_limited`, including a wait time when `Retry-After` is present.
6. The scanner SHALL limit `GET /api/scans/*` requests (status polling and screenshots) to `READ_RATE_LIMIT_PER_MINUTE` (default 240) per client IP per minute and respond `429 rate_limited` beyond that. Polling every 2 seconds uses about 30 per minute.

### 15. Interface, states and accessibility

Acceptance criteria:
1. The UI SHALL follow `steering/ui-style.md`: near-black background, ghost-green accent, purple secondary, monospace logs.
2. The layout SHALL work from 360px to desktop widths without horizontal scroll.
3. Every screen SHALL have loading, empty and error states.
4. Severity SHALL always be shown as text as well as colour.
5. WHEN `prefers-reduced-motion` is set, the floating ghost and progress animation SHALL be disabled.
6. Interactive elements SHALL be keyboard reachable with a visible focus ring.

### 16. Data handling

Acceptance criteria:
1. The system SHALL NOT use a database, accounts or cookies.
2. The scanner SHALL keep reports and screenshots in memory only and delete them after `RESULT_TTL_MS` (default 30 minutes).
3. The scanner SHALL keep at most 20 reports in memory, dropping the oldest first.
4. Scan IDs SHALL be unguessable (at least 122 bits of randomness).
5. The scanner SHALL NOT log page bodies, cookies or request headers.
6. The scanner SHALL send requests with the User-Agent `GhostTester/1.0 (+https://github.com/okonkw247/ghosttester)`.

### 17. Repository, deployment and documentation

Acceptance criteria:
1. The repo SHALL contain `.kiro/` (steering and spec), tracked in git and not listed in `.gitignore`.
2. The repo SHALL use the existing MIT `LICENSE`.
3. Secrets and configuration SHALL come from environment variables. `.env.example` files SHALL exist for both apps. Real `.env` files SHALL be git-ignored.
4. The scanner SHALL ship as a Docker image based on the Playwright image whose version matches the npm Playwright version, running as a non-root user.
5. The scanner SHALL expose `GET /healthz`.
6. The scanner SHALL send CORS headers only for origins in `ALLOWED_ORIGINS`, and SHALL answer any `/api` request whose `Origin` header is not on that list with `403 origin_not_allowed` before it reaches any handler. An empty list allows no origin. `POST /api/scans` SHALL accept only `Content-Type: application/json`.
7. The README SHALL cover: what it is, a screenshot, how it works, safety model, local setup, environment variables, deployment to Vercel and Render, limits, the demo site, and licence.

### 18. Deploy proof and demo site

**User story:** As the owner, I want proof that Chromium runs on the real host before anything else exists, and a public page with known bugs I can scan for testing and the demo video.

Acceptance criteria:
1. The first deployed build SHALL expose `GET /proof.jpg`, which opens the hardcoded URL `https://example.com` in Playwright and returns a JPEG screenshot. The URL is a constant in code. The endpoint SHALL read no query string, header or body to decide what to open.
2. The proof endpoint SHALL allow browser requests only to `example.com` and `www.example.com`, run one browser at a time, and serve a cached image for 5 minutes, so that repeated calls cannot launch Chromium repeatedly.
3. The proof endpoint SHALL be deleted in the same change that enables `POST /api/scans`, which happens only after 2.9 is satisfied.
4. The repo SHALL contain a demo site in `apps/demo`: static HTML, no build step, no server code, no forms that submit anywhere.
5. The demo site SHALL be deployed to a public URL that the repo owner controls, reachable without login or deployment protection.
6. The demo site SHALL contain at least: one broken same-site link (404), one broken external link (a `.invalid` host that can never resolve), one `console.error`, one uncaught exception, one failed `fetch` (404), one missing image, and at least two clean pages linked from the home page.
7. The demo site SHALL state on its home page that the bugs are deliberate, and SHALL carry `<meta name="robots" content="noindex">`.
8. `apps/demo/README.md` SHALL list every planted bug with the finding, severity and page the scanner is expected to report, so a scan result can be checked against it.
9. The demo site MAY include a button that does nothing, a safe toggle button, and decoy buttons labelled "Delete account" and "Log out", for the optional dead-button task. Decoys SHALL have no effect beyond text on the page.

### 19. What this means for visitors

Acceptance criteria:
1. Each finding card SHALL show a line headed "What this means for visitors", in plain English.
2. The line SHALL come from a fixed template per finding kind (`broken_link`, `console_error`, `page_error`, `failed_request`, `page_load_failed`, `dead_button`). Templates contain no text taken from the scanned site.
3. WHEN a broken link or failed request points to a different site than the page it was found on, the line SHALL add that the problem comes from another website, that some services treat automated browsers differently from real visitors, and that the owner should check it in their own browser.
4. The line SHALL be built in the web app from the finding's kind and its addresses. It SHALL NOT add a field to the API contract.
5. A finding of kind `dead_button` SHALL say that it is a guess.

### 20. Exorcism mode (compare with the previous scan)

Acceptance criteria:
1. WHEN a completed report is shown, the web app SHALL save a compact copy of it in the browser's local storage, keyed by the scanned address: finding id, kind, severity, title and page for each finding, the pages visited, links checked, the completed flag and the start time. It SHALL NOT save screenshots, steps, error text or prompts, and SHALL NOT send the copy anywhere. At most 3 scans per address and 30 in total are kept, oldest dropped first. Partial reports are not saved.
2. WHEN a report is shown and an earlier completed scan of the same address is saved, the report screen SHALL compare the two and show each finding as **Banished**, **Still haunting** (remaining), **New**, or **Not rechecked**. Addresses are the same when they match after ignoring `www`, fragment and a trailing slash.
3. Findings SHALL be matched by finding id, which stays the same for the same problem.
4. A finding SHALL be called Banished only when all of these hold: it was in the earlier scan; it is not in the current report; the current scan completed (`completed` is true); the finding's page is in the current `pagesVisited`; and, for a broken link, the link check was not cut off at its 100-link cap. Any other finding missing from the current report SHALL be called Not rechecked, never Banished.
5. Banished findings SHALL play a ghost fade-out animation once. WHEN `prefers-reduced-motion` is set, no animation SHALL play and the final state SHALL be shown. The state SHALL always be shown as a word as well as by style.
6. WHEN there is no earlier scan, or local storage is unavailable, blocked or full, the report SHALL show as usual with no comparison and no error.
7. Stored data is untrusted. It SHALL be validated on read, ignored when malformed, and rendered as plain text.
8. The comparison SHALL need no new scanner request or API field, and SHALL NOT change any safety rule.

### 21. What the ghost checked

Acceptance criteria:
1. The report screen SHALL show a box "What the ghost checked" with: whether the scan finished and how long it took, the pages visited, the number of links checked, the checks run with the number of problems each found, and what was not checked.
2. Every number and page in the box SHALL come from the report. The only fixed wording SHALL be the list of things the ghost never does (click, submit forms, log in).
3. "Not checked" SHALL say that no buttons were clicked (using the report's click count), that forms and logins are not used, and the page limit of the scan. WHEN the scanner did not give the page limit, the box SHALL NOT state a number.
4. WHEN links got no answer, the box SHALL say how many, using `stats.linksNotChecked`. WHEN the scanner did not report it, the box SHALL NOT claim any count of unchecked links.
5. WHEN the scan stopped early, the box SHALL say why, and SHALL say the checks may be incomplete. WHEN the first page did not load, the box SHALL say the other checks did not run and SHALL NOT list "none found" for them.
6. Page addresses SHALL be rendered as plain text.

## Out of scope for v1

Login or authenticated scans, form submission, a database, accounts or server-side scan history (the copy of earlier reports that the browser keeps for requirement 20 is allowed), scan queue, scheduled scans, accessibility or performance audits, mobile-viewport scanning, robots.txt handling, AI-written prompts, streaming progress (Server-Sent Events or WebSockets).
