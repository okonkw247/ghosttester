# How GhostTester was built with Kiro (draft)

Draft for the project write-up. Everything below comes from the repository, its task notes and its git history.
Edit the voice and add timings or opinions before publishing. Nothing here is measured beyond what is stated.

## The design mockup

The "Haunted Terminal" mockup (near-black background, ghost green, purple, floating ghost, monospace logs) was
made with Claude. The web app was then built in Kiro to match it. The ghost is an original inline SVG, and the
score and text in the mockup were only examples: the app shows real API data.

## Specs

The feature lives in three files under `.kiro/specs/ghosttester/`:

- `requirements.md`: 18 numbered requirements with acceptance criteria, each marked Safety, Must-have or Optional.
- `design.md`: the API contract, scanner components, web app state machine, demo site, Docker and deployment, test
  strategy and a risk table.
- `tasks.md`: 12 tasks. Tasks 1 to 9 are must-haves in a fixed order, tasks 10 to 12 are optional. Every task has
  its own "Verify" step and a commit message, and task notes record what actually happened.

The tasks were worked one at a time. Tasks 10 and 11 (dead-button detection and screenshot highlights) were
deliberately skipped for this release.

## Steering

Six files in `.kiro/steering/`, each with a different job:

- `product.md`, `structure.md`, `tech.md`: what the product is, where files go, the stack and the environment
  variables.
- `safety.md`: non-negotiable rules for a tool that drives a browser at strangers' addresses, plus a review
  checklist run before every commit that touches the scanner.
- `ui-style.md`: design tokens and accessibility rules, loaded only when files under `apps/web` are involved.
- `workflow.md`: the working agreement. One task at a time, report real results, never force-push, and ask before
  any merge to `main` because Render deploys from `main`.

## Safety gates

The order of work was set by the safety rules, not by convenience:

1. **Task 1** deployed a scanner that screenshots one hardcoded address (`https://example.com`) and reads no user
   input at all. This proved Chromium runs on the real host (cold start measured at 33 s, 3 to 5 s per capture on
   Render Free) before any user address was accepted.
2. **Task 2** built the address rules and the egress guard, with no public route. Its end-to-end tests run under the
   production policy.
3. **Task 3** re-ran the task 2 suite as a gate, then added `POST /api/scans` and deleted the proof endpoint in the
   same change. A startup self-check makes the process refuse to start if the address rules fail. A deployed smoke
   test then sent every blocked input to the live scanner.
4. Every later change that touched `apps/scanner` ran the checklist in `safety.md` and reported it before merging.

## Tests

The scanner has 1028 tests in 28 files and the web app 61 in 8 files, run with Vitest. They include table tests for
address ranges, end-to-end tests with a real Chromium against a local fixture site, a test that fails if any route
other than `POST /api/scans` reads a URL, polling tests with fake timers, and a test that renders hostile strings
such as `<img src=x onerror=alert(1)>` as plain text. A test loads the demo site in a browser and asserts the exact
six planted bugs, and mutation checks (fixing a bug, adding an unplanned one, adding a form) each have to be caught.

## Bugs the tests and checks caught

From the task notes in `tasks.md`:

- **Guard bypass (task 2.3).** `http.request` with `agent: false` ignores `createConnection` and dials the host
  itself, which would have skipped the egress guard. A test caught it.
- **Redirects (task 2.4).** Playwright's `route()` never sees redirect hops, so a 302 to another site was followed
  before any check ran. A redirect preflight through the guard was added.
- **Docker build (task 1.5).** Replaying every Dockerfile stage in a clean directory found a missing
  `tsconfig.base.json` copy before the first Render build.
- **Plain `http://` links (task 5.5).** A test showed the link checker's retry only worked for `https://` links
  when the guard answered 502.
- **Browser shutdown race (task 5.8).** The timeout test found that a second `close()` returned before Chromium had
  finished shutting down, so the next scan could fail with a busy-browser error. `closeBrowser()` is now memoized.
- **Memory (task 3.13).** One browser, one page at a time, and pages closed after use cut Chromium memory by about
  130 MB (18 to 20 percent) on a three-page crawl. A test confirms a missing image is still requested and still
  reported, so evidence is not hidden to save memory.
- **Deployed smoke test (task 3).** It found that the guard logged a false "malformed request" line for every scan
  (Chromium opens speculative sockets and drops them), and that Cloudflare answers some inputs with its own HTML 403
  before the request reaches the scanner. The web app now shows a friendly message for a non-JSON 403.
- **Client address (task 3.10).** The spoofing check showed Render needs `TRUST_PROXY_HOPS=3`. With 1, the rate-limit
  key was a load balancer address that changed between requests.
- **Web tests (task 7).** The clipboard component tests first failed because the `user-event` library replaces
  `navigator.clipboard` when it is set up, which overwrote the test's own mock. The mock is now installed after setup.

One open item is recorded rather than fixed: a cosmetic `Refused connection to (malformed)` log line that appears
only on Render (see Known issues in `tasks.md`).

## Added after the first release

Two features were requested after the must-have tasks were done: a plain-English "What this means for visitors"
line on each finding, and exorcism mode (compare a rescan with the previous report kept in the browser). Both were
written into the spec first (requirements 19 and 20, design 5.5a and 5.5b, tasks 13 and 14) and then built. Writing
the "banished" rule down first exposed a gap: the report did not say whether every link had been checked, so a
broken link that timed out on the rescan would have looked fixed. The scanner now reports `linksNotChecked`, and the
web app never banishes a broken link unless it is 0.

## Process

- Work happened on feature branches (`feat/web-app`, `feat/score-and-prompts`, and this documentation branch) and
  was merged to `main` only after the user approved each commit and merge.
- Steps that need an account were done by the user: creating the Render service, the two Vercel projects, and
  setting `ALLOWED_ORIGINS`.
- The end-to-end run on the live site scanned the demo through the deployed app and got score 58, "Haunted", with a
  fix prompt on all six findings, then copied one from the browser. The rate-limit message was triggered on the live
  app. The busy message was checked on a local copy because the live hourly allowance was already used up by then
  (the hourly limit is checked before the busy check).

## Not done

- Dead-button detection and element highlights (tasks 10 and 11), by choice.
- Task 8 (scanning screen and states) has a working first version, built with the web app, but its own checks have
  not been run: component tests for the scanning view and log panel, the refresh-mid-scan test, and the responsive
  screenshots of every state.
