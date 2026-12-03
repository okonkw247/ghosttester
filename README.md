# GhostTester

Paste a website address. A "ghost" opens the site in a real browser, finds what is broken, and hands you a
ready-to-paste fix prompt for each problem, with a screenshot, the steps to reproduce and the error as evidence.

|                                 |                                                                           |
| ------------------------------- | ------------------------------------------------------------------------- |
| **Live app**                    | <https://ghosttester-web.vercel.app>                                      |
| **Scanner API**                 | <https://ghosttester.onrender.com> (`/healthz` shows the deployed commit) |
| **Demo site with planted bugs** | <https://ghosttester-demo.vercel.app>                                     |
| **Licence**                     | MIT                                                                       |

<p>
  <img src="docs/screenshots/home.jpg" alt="Home screen" width="240">
  <img src="docs/screenshots/scanning.jpg" alt="Scanning screen with progress bar and live log" width="240">
  <img src="docs/screenshots/report.jpg" alt="Report screen showing the score 58, Haunted" width="240">
</p>

## Status

Checked on 2026-12-03 against the live deployment.

| Part                                             | State                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app, <https://ghosttester-web.vercel.app>    | **Live** on Vercel, deployed from `main`                                                                                                                                                                                                                             |
| Scanner, <https://ghosttester.onrender.com>      | **Live** on Render (free instance), commit `93d211c` at the time of writing                                                                                                                                                                                          |
| Demo site, <https://ghosttester-demo.vercel.app> | **Live** on Vercel, six planted bugs                                                                                                                                                                                                                                 |
| Live check                                       | A scan of the demo through the live web app gave 58 "Haunted" with six findings, a visitor line on each, and the "What the ghost checked" box. A second scan of the same address in the same browser showed the Exorcism report: 0 banished, 6 still haunting, 0 new |

What is built: scanning with broken-link, console-error, uncaught-error and failed-request detection; the health
score; fix prompts with a copy button; live progress by polling; the report screen; the plain-English "What this
means for visitors" line; Exorcism mode; the "What the ghost checked" box.

**What is not built**

- **Dead-button detection** (task 10): not built. The ghost never clicks anything.
- **Element highlight in screenshots** (task 11): not built. Screenshots are the plain page.
- **Visual polish** (task 12): never started.
- There is no feature called "Screen Test". It was never specified or built.

Try it: open the live app, paste `https://ghosttester-demo.vercel.app`, tick the permission box and press
**Release the ghost**. The expected result is the table in [The demo site](#the-demo-site).

> The first request can take about half a minute. The scanner runs on a free Render instance that sleeps when idle,
> and the app shows a "waking the ghost" message while it starts.

## What it finds

The ghost visits pages and watches. It never clicks (dead-button detection was not built).

| Finding             | How it is detected                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Broken link         | Every link on a visited page is checked (HEAD, then GET). Same-site links fail on any 4xx or 5xx. External links fail only on 404, 410, 5xx or no connection |
| Console error       | The browser console on each visited page                                                                                                                     |
| Uncaught page error | JavaScript exceptions on each visited page                                                                                                                   |
| Failed request      | Images, scripts, `fetch` and other requests that end in an error status or no response                                                                       |
| Page failed to load | The start page does not load (reported as critical)                                                                                                          |

The report ends with a **What the ghost checked** box built from the scan's own data: pages visited, links checked,
the checks run and how many problems each found, and what was not checked (no clicks, forms or logins, and the page
limit).

Each finding has a severity, a screenshot, numbered steps, the error text, a plain-English line headed
**What this means for visitors**, and a **Copy fix prompt** button. The visitor line comes from a fixed template per
kind of finding. When the problem comes from another website, it adds that some services treat automated browsers
differently from real visitors, so you should check it in your own browser.

**Exorcism mode:** scan the same address again and the report compares it with your previous scan, which your
browser keeps. Each problem is **Banished**, **Still haunting**, **New** or **Not rechecked**. A problem is called
banished only when the new scan finished, visited the page it was on, and (for a broken link) managed to check every
link. Otherwise it is "not rechecked", because a scan that did not look cannot say it is fixed. "Banished" still only
means "not seen this time", so a problem that appears only some of the time can be banished by luck. The comparison
is stored in your browser only (a compact copy of up to 3 finished scans per address, no screenshots), is never sent
anywhere, and is skipped without any error if the browser blocks local storage.

**Health score:** `100 - (20 x critical + 10 x high + 4 x medium + 1 x low)`, minimum 0.
90 to 100 Spotless, 70 to 89 A few spooks, 40 to 69 Haunted, 0 to 39 Cursed.

**Fix prompts** follow one fixed template: Page, Element, Steps to reproduce, Error, Expected behaviour, What to do.
Everything that came from the scanned site sits inside a fenced `DATA (untrusted)` block, is cut to 500 characters,
has control characters removed and cannot close the block. The prompt tells the AI tool to treat that data as
information only.

## How it works

```
Browser (Vercel, Next.js)                     Scanner (Render, Docker)
  POST /api/scans  {url, consent} ───────────▶ validate, resolve DNS, one scan at a time
                                               ghost drives Chromium through the egress guard
  GET /api/scans/{id}  every 2 s  ◀──────────  full snapshot: progress, last 50 log lines,
                                               latest screenshot, report when done
```

- No database, no accounts, no cookies. Reports and screenshots live in scanner memory for 30 minutes (at most 20). Only exorcism mode keeps anything longer, and that copy stays in your own browser.
- Progress is plain polling of one endpoint. Every response is a complete snapshot, so a page refresh shows the
  current state with no recovery logic.
- All traffic from a scan, browser and link checker, goes through one local proxy (the egress guard) that checks
  the destination address when it connects.

## Safety model

GhostTester drives a browser at addresses typed by strangers, so the rules in
[`.kiro/steering/safety.md`](.kiro/steering/safety.md) outrank features. In short:

- **Consent:** the API rejects any scan without `consent: true`. The checkbox is not the only check.
- **Public sites only:** http and https on ports 80 and 443, no credentials in the URL. Localhost, private,
  link-local (including the cloud metadata address), CGNAT, multicast and other internal ranges are refused at
  submit time, at connect time, on every redirect hop, every subresource and every link check.
- **One enforcement point:** DNS is resolved once, the resolved address is validated, and the guard connects to
  that address, so DNS rebinding does not help. There is no environment flag that turns the guard off. The
  scanner runs a self-check at startup and refuses to start if the address rules fail.
- **Same site only:** pages on other sites are never opened. Redirects are followed hop by hop through the guard.
- **No actions:** only GET and HEAD are sent to a site. The scanner never visits or link-checks addresses that look
  like actions (`/logout`, `/delete/12`, `/checkout`), never submits forms and never clicks.
- **Contained browser:** fresh incognito context per scan, downloads off, popups closed, permissions denied,
  service workers blocked, non-root container, no secrets beyond configuration.
- **Hostile content:** scanned text is shown as plain text in the app (never HTML) and fenced as data in prompts.
- **Honest identity:** requests carry `GhostTester/1.0 (+https://github.com/okonkw247/ghosttester)`.
- **Abuse limits:** one scan at a time, 6 accepted scans per IP per hour, 30 scan requests per IP per minute,
  240 status reads per IP per minute.

## Limits

| Limit                  | Value                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| Pages per scan         | 2 by default (the start page and one more). `MAX_PAGES` can raise it to 5 on a bigger host |
| Scan time              | 90 s. A scan that runs out of time returns a partial report, marked as partial             |
| Links checked          | 100 per scan                                                                               |
| Screenshots            | 25 per scan                                                                                |
| Scans at the same time | 1. A second request gets "the ghost is busy"                                               |
| Scans per person       | 6 per hour per IP address                                                                  |
| Reports kept           | 30 minutes, 20 at most, lost when the scanner restarts                                     |

Known limitations:

- **Heavy sites may fail or come back partial.** The scanner runs one Chromium page at a time on a 512 MB free
  instance. Very large or slow pages can hit the 90 s limit or run out of memory.
- **Sites with bot protection** (Cloudflare challenges, CAPTCHAs) may block the scanner. It sends an honest
  user agent and does not try to get around blocks. The report shows what failed.
- **Third-party services may refuse automated browsers.** Some services, for example Vimeo embeds, answer a
  scanner differently from a real visitor. A failed third-party request in a report may not affect real visitors.
  Check it in your own browser before acting on it.
- **No clicking.** Buttons that do nothing are not detected. Pages behind a login, forms and multi-step flows are
  not explored.
- **Same site only,** and a start page that redirects to a different site ends the scan as failed.
- **Cold start.** After it has been idle for a while, the free Render instance needs about 30 seconds to wake up (measured at 33 s).
- Some scanner connection lines can appear as `Refused connection to (malformed)` in the log on Render. It is
  cosmetic, scans are not affected, and it is listed under Known issues in `.kiro/specs/ghosttester/tasks.md`.

## Proof

Measured on 2026-12-03 from this repository and the live deployment. Reproduce with the commands under the table.

| What                                                 | Result                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scanner tests                                        | 1028 pass in 28 files (395 safety unit tests, 134 end-to-end tests that drive a real Chromium)                                                                                                                                                                                                                                                                         |
| Web tests                                            | 149 pass in 15 files                                                                                                                                                                                                                                                                                                                                                   |
| Safety unit tests                                    | url-validate 127, ip-policy 100, egress-proxy 68, action-url 58, request-policy 24, resolve 14, self-check 4                                                                                                                                                                                                                                                           |
| Safety end-to-end tests (production address policy)  | 28 pass: a fixture on `127.0.0.1` is refused, Chromium's `<-loopback>` setting is proven, redirects to another site or loopback are stopped, DNS rebinding is refused, a script that navigates off-site or to `file://` is stopped, a WebSocket to loopback does not skip the guard, popups closed, downloads cancelled                                                |
| Demo site, local end-to-end                          | The default 2-page scan reports exactly the six planted bugs and nothing else. At 1 page it finds 4, at 5 pages the same 6. Only GET and HEAD were sent to the site, zero clicks, never more than the page limit, never more than one Chromium page, no Chromium process left behind                                                                                   |
| Deployed smoke test (live scanner, commit `c96418f`) | 32 checks, 0 failures: 17 refused inputs (localhost, `127.0.0.1`, the cloud metadata address, `[::1]`, `0x7f.1`, decimal `2130706433`, private ranges, `file://`, `ftp://`, credentials in the URL, port 8443, a missing consent flag, a foreign Origin), CORS for the web app's origin, and a real scan of `https://example.com` that finished with a JPEG screenshot |
| Live demo scan                                       | Score 58 "Haunted", 3 high and 3 medium findings, a fix prompt on each. 5.7 to 10 s on Render in five runs (10 s was the first run after a quiet spell), 1.6 to 2.0 s on a local scanner                                                                                                                                                                               |
| Render Free (512 MB)                                 | Cold start after idle 33 s. A fresh Chromium capture took 3.2 s and 4.7 s (two samples)                                                                                                                                                                                                                                                                                |
| Memory                                               | One browser and one page at a time, pages closed after use, used about 130 MB (18 to 20 percent) less Chromium memory on a three-page crawl                                                                                                                                                                                                                            |
| Screens                                              | 15 screens checked at 360, 768, 1280 and two landscape phone sizes, with long addresses: 75 combinations with no horizontal overflow, no text under 13 px and no tap target under 44 px                                                                                                                                                                                |
| Dependencies                                         | `npm audit`: 0 vulnerabilities                                                                                                                                                                                                                                                                                                                                         |

```bash
npm test                                                   # both apps
node apps/scanner/scripts/smoke.mjs https://ghosttester.onrender.com --origin https://ghosttester-web.vercel.app
```

The tests also found real bugs while the project was built (a guard bypass through `http.request`, a browser
shutdown race, a link-checker retry that only worked for `https://`). They are listed in
[`docs/kiro-usage.md`](docs/kiro-usage.md).

## The demo site

`apps/demo` is a small static site with six deliberate bugs at <https://ghosttester-demo.vercel.app>. A scan of it
must report exactly these, and nothing on the About and Contact pages:

| Page             | Bug                                                       | Severity |
| ---------------- | --------------------------------------------------------- | -------- |
| `/`              | Link to `/pricing-old.html`, which is a 404               | high     |
| `/`              | Link to a `.invalid` host that can never resolve          | medium   |
| `/`              | `console.error("Demo: newsletter widget failed to load")` | medium   |
| `/`              | `fetch("/api/featured")` answers 404                      | high     |
| `/features.html` | Uncaught `TypeError`                                      | high     |
| `/features.html` | Image `/img/missing-ghost.png` is a 404                   | medium   |

Score: `100 - (30 + 12) = 58`, "Haunted". (Temporarily, for a demo video, bug 1 is fixed on the live demo, so a scan
finds five problems and scores 68.) Details are in [`apps/demo/README.md`](apps/demo/README.md). A test
(`apps/scanner/test/demo-site.e2e.test.ts`) loads the demo in Chromium and fails if a bug is missing or an
unplanned one appears.

## Run it locally

Needs Node 22.12 or newer.

```bash
npm install
npx playwright install chromium          # once, for the scanner
cp apps/scanner/.env.example apps/scanner/.env   # optional, defaults work
cp apps/web/.env.example apps/web/.env.local     # optional, points at http://localhost:8080

npm run dev:scanner      # http://localhost:8080  (set ALLOWED_ORIGINS=http://localhost:3000)
npm run dev:web          # http://localhost:3000
```

The scanner refuses `localhost` targets, so scan a public site, for example the demo site.

```bash
npm test                 # vitest in both apps
npm run typecheck
npm run lint
npm run format:check
```

## Environment variables

Scanner (`apps/scanner/.env.example`):

| Name                         | Default   | Purpose                                                                                                           |
| ---------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------- |
| `PORT`                       | `8080`    | HTTP port. Render sets it                                                                                         |
| `ALLOWED_ORIGINS`            | empty     | Comma-separated exact web origins that may call the API from a browser. Empty allows none. No wildcards, no paths |
| `TRUST_PROXY_HOPS`           | `1`       | Reverse proxies in front of the scanner. **Render needs `3`**. Check with `smoke.mjs --spoof`                     |
| `SCAN_RATE_LIMIT_PER_HOUR`   | `6`       | Accepted scans per IP per hour                                                                                    |
| `READ_RATE_LIMIT_PER_MINUTE` | `240`     | Status and screenshot reads per IP per minute                                                                     |
| `SCAN_TIMEOUT_MS`            | `90000`   | Hard scan limit                                                                                                   |
| `MAX_PAGES`                  | `2`       | Pages per scan, 1 to 5                                                                                            |
| `RESULT_TTL_MS`              | `1800000` | How long reports stay in memory                                                                                   |

Web (`apps/web/.env.example`):

| Name                      | Purpose                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SCANNER_URL` | Public base URL of the scanner. Baked in at build time, so redeploy after changing it |

There are no secrets in version one. Never put a secret in a `NEXT_PUBLIC_*` variable.

## Deploy

**Scanner on Render**

1. New Web Service from this repository, branch `main`, runtime **Docker**.
2. Dockerfile path `apps/scanner/Dockerfile`, build context the repository root, health check path `/healthz`.
3. Environment: `TRUST_PROXY_HOPS=3` (Cloudflare, then Render's load balancer) and `ALLOWED_ORIGINS` set to the
   exact origin of the web app, for example `https://ghosttester-web.vercel.app`. Several origins are comma-separated.
4. The image is based on the Playwright image that matches the npm Playwright version, and the build stops if they
   differ. It runs as a non-root user. The free 512 MB instance works with `MAX_PAGES=2`. A larger instance can use
   more pages and has no cold start.
5. After deploy, check that `/healthz` shows the new commit, then run the smoke test:
   `node apps/scanner/scripts/smoke.mjs https://<your-service>.onrender.com` (add `--spoof` to confirm
   `TRUST_PROXY_HOPS`).

**Web app on Vercel**

1. Import the repository, set **Root Directory** to `apps/web`, leave the framework as Next.js, use Node 22.
2. Add `NEXT_PUBLIC_SCANNER_URL` with the Render URL, then deploy.
3. Add the production URL to `ALLOWED_ORIGINS` on Render. Vercel preview URLs change on every deploy and are
   refused unless added.

**Demo site on Vercel** is a second project with Root Directory `apps/demo`, framework **Other**, no build command
and Deployment Protection off for production. See [`apps/demo/README.md`](apps/demo/README.md).

## Repository layout

```
.kiro/                 steering and spec (requirements, design, tasks), tracked in git
apps/scanner/          Express + Playwright scanner, Dockerfile, tests, smoke script
apps/web/              Next.js app (home, scan and report screens)
apps/demo/             static demo site with planted bugs
docs/                  screenshots and the Kiro usage write-up
```

## Built with Kiro

The project was built with Kiro from a spec, steering files and a task list, with safety gates ahead of any feature
that touches a user-supplied address. **The design mockup ("Haunted Terminal") was made with Claude.** The write-up
of what happened, including what went wrong, is in [`docs/kiro-usage.md`](docs/kiro-usage.md).

## Licence

[MIT](LICENSE), Copyright (c) 2026 Adams Solaris.

Dependency licences were checked on 2026-12-03: of the 106 production packages, 83 are MIT, 8 Apache-2.0, 6 ISC,
2 BSD-3-Clause and 1 0BSD. Three other packages are worth knowing about: `geist` (the font) is SIL Open Font
Licence, `caniuse-lite` (browser data used by the build) is CC-BY-4.0, and the `sharp-libvips` binaries that
Next.js installs as optional dependencies are LGPL-3.0. The app does not call them directly. `npm audit` reports 0
vulnerabilities.
