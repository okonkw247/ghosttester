# How GhostTester was built with Kiro (draft)

Draft for the project write-up, based only on what is in the repository, its task notes and its git history, plus
checks run on 2026-12-03. Tasks 1 to 5 were finished before the later work, so for them this draft relies on the notes
recorded in `tasks.md`. It contains no timings or effort figures, because none were recorded. Edit the voice before
publishing.

## What is live

Checked on 2026-12-03:

- Web app <https://ghosttester-web.vercel.app> (Vercel), scanner <https://ghosttester.onrender.com> (Render free
  instance, commit `93d211c` when checked) and demo site <https://ghosttester-demo.vercel.app> (Vercel).
- A scan of the demo through the live web app gave score 58 "Haunted" with six findings. A second scan of the same
  address in the same browser showed the Exorcism report: 0 banished, 6 still haunting, 0 new.

## What was built, and what was not

Built: the scanner (broken links, console errors, uncaught page errors, failed requests), the health score, fix
prompts with a copy button, polling progress, the report, a plain-English "What this means for visitors" line,
Exorcism mode, and a "What the ghost checked" box.

Not built:

- Task 10, dead-button detection: skipped by the owner. The ghost never clicks.
- Task 11, element highlight in screenshots: skipped by the owner.
- Task 12, visual polish: never started.
- "Screen Test": no such feature was ever specified or built.

Two things are only partly shown. Exorcism mode's "banished" case could not be produced with a real fix, because the
demo site cannot be edited from here. Its logic is covered by unit tests, and a browser run used a simulated fixed
bug. The "visitor" lines are fixed templates per kind of finding, not AI-written text.

## The design mockup

The "Haunted Terminal" mockup (near-black background, ghost green, purple, floating ghost, monospace logs) was made
with Claude. The web app was built in Kiro to match it. The ghost is an original inline SVG, and the score and text
in the mockup were treated as examples only: the app shows real data from the scanner.

## Specs

Three files under `.kiro/specs/ghosttester/`:

- `requirements.md`: 18 requirements at the start, each marked Safety, Must-have or Optional. Requirements 19 to 21
  were added later.
- `design.md`: the API contract, scanner components, web state machine, demo site, Docker and deployment, test
  strategy and a risk table, with sections added for the later features.
- `tasks.md`: tasks 1 to 12 at the start (1 to 9 must-have, 10 to 12 optional). Tasks 13 to 15 were added later. Each
  task has a "Verify" step and a commit message, and the notes record what actually happened, including what was not
  done.

The three later features were written into the spec first and built afterwards.

## Steering

Six files in `.kiro/steering/`: `product.md`, `structure.md`, `tech.md`, `safety.md`, `ui-style.md` (loaded only for
files under `apps/web`) and `workflow.md`. The workflow file set the working rules: one task at a time, report real
results, never force-push, and ask before any merge to `main` because Render deploys from `main`. The repository has
no Kiro hooks.

## Safety gates

The order of work came from the safety rules:

1. Task 1 deployed a scanner that screenshots one hardcoded address and reads no user input. This showed Chromium
   runs on the real host (cold start measured at 33 s on Render Free, 3.2 s and 4.7 s per capture) before any user
   address was accepted.
2. Task 2 built the address rules and the egress guard with no public route.
3. Task 3 re-ran the task 2 suite as a gate, then added `POST /api/scans` and deleted the proof endpoint in the same
   change. A startup self-check makes the process refuse to start if the address rules fail. A deployed smoke test
   then sent every blocked input to the live scanner.
4. Every later change that touched `apps/scanner` ran the checklist in `safety.md` before merging. The one scanner
   change after the first release (`stats.linksNotChecked`) added no route, network call, click path or limit.

## Tests

On 2026-12-03: scanner 1028 tests in 28 files (395 safety unit tests and 134 end-to-end tests with a real Chromium),
web 149 tests in 15 files, all passing, run with Vitest. They include a test that fails if any route other than
`POST /api/scans` reads a URL, a test that hostile strings such as `<img src=x onerror=alert(1)>` render as plain text,
and a test that loads the demo site and asserts exactly the six planted bugs. The deployed smoke test passed 32
checks with 0 failures against the live scanner.

## Bugs found by tests and checks

From the task notes:

- **Guard bypass (task 2.3).** `http.request` with `agent: false` ignores `createConnection` and dials the host
  itself, which would have skipped the egress guard. A test caught it.
- **Redirects (task 2.4).** Playwright's `route()` never sees redirect hops, so a redirect to another site was
  followed before any check ran. A redirect preflight through the guard was added.
- **Docker build (task 1.5).** Replaying every Dockerfile stage in a clean directory found a missing
  `tsconfig.base.json` copy before the first Render build.
- **Plain `http://` links (task 5.5).** A test showed the link checker's retry only worked for `https://` links.
- **Browser shutdown race (task 5.8).** The timeout test found that a second `close()` returned before Chromium had
  finished shutting down, so the next scan could fail with a busy-browser error.
- **Deployed smoke test (task 3).** It found a false "malformed request" log line on every scan, and that Cloudflare
  answers some inputs with its own HTML 403 before the request reaches the scanner.
- **Client address (task 3.10).** The spoofing check showed Render needs `TRUST_PROXY_HOPS=3`.

Found later in the session:

- **Clipboard test.** The `user-event` library replaces `navigator.clipboard` when it is set up, which overwrote the
  test's own mock.
- **A gap in "banished".** Writing the rule down showed the report did not say whether every link had been checked, so
  a broken link that timed out on a rescan would have looked fixed. The scanner now reports `linksNotChecked`, and a
  broken link is banished only when it is 0.
- **Responsive check.** A screenshot pass over 15 screens at five sizes found a long address running off the screen in
  the failed-scan message (a `break-words` rule does not shrink the minimum width of centred text), 12 px text in
  several places, and a bug where saved addresses were cut to 300 characters so a rescan of a long address never found
  its earlier scan. All three were fixed, and the final run had no overflow, no text under 13 px and no tap target
  under 44 px across 75 combinations.

## What went wrong

- The first end-to-end run used up the live hourly scan allowance before the "busy" message was tried. The scanner
  checks the hourly limit before the busy check, so the busy message was verified on a local copy, not on the live
  site. This is recorded in `tasks.md`.
- Several browser test scripts failed on their first run because of the scripts, not the app: they typed before the
  page had finished loading in the browser, and one waited for a page load that never fires on a client-side
  navigation.
- The sandbox's Playwright browser did not match the installed Playwright version, so a matching Chromium was
  downloaded to run the scanner's browser tests.
- Next.js generated an `AGENTS.md` file in `apps/web`. It was not asked for, so it was left out of git and ignored.

## Process

- Work happened on feature branches and was merged to `main` with merge commits, each only after the owner approved the
  commit and the merge. Task 1 was pre-authorised.
- Steps needing accounts were done by the owner: the Render service, the two Vercel projects, and `ALLOWED_ORIGINS`.
- One limitation in the README came from the owner: some third-party services, such as Vimeo embeds, may refuse
  automated browsers, so a failed third-party request may not affect real visitors.
