---
inclusion: always
---

# GhostTester: safety rules (non-negotiable)

GhostTester drives a real browser at URLs supplied by strangers. These rules outrank speed, polish and convenience. **If time runs short, cut polish, never safety.**

## Rules

0. **No user URLs on a public server until the guard is tested.** Until the safety checks and the egress guard are built and their tests pass, the deployed scanner opens only the hardcoded proof URL `https://example.com`, from a constant in source, with no input read. `POST /api/scans` ships only after that gate, and the proof endpoint is deleted in the same change.
1. **Never submit forms.** The ghost performs no clicks at all until the optional dead-button task, and that task may not enable clicking until this rule and rule 2 are implemented and tested. Never click `type=submit`, any button inside a `<form>` that is not explicitly `type="button"`, or any element whose text, label, id, class, name, href or data attributes match the click denylist (pay, buy, purchase, checkout, order, subscribe, donate, delete, remove, send, post, publish, submit, confirm, sign out, log out, logout, transfer, withdraw, cancel, upgrade, reserve, book, add to cart). When unsure, do not click.
1a. **Never request a URL that looks like an action.** Some sites act on a plain GET. The scanner does not visit, and does not link-check, a URL such as `/logout`, `/account/delete/12`, `/checkout` or `?action=remove` (`safety/action-url.ts`). Only HEAD and GET are ever sent to a site, and the link checker never reads a body.
2. **Block mutating requests during clicks.** While the ghost clicks, abort any non-GET/HEAD request. Log it as "blocked for safety". This is the backstop for denylist misses.
3. **Only http and https.** Reject every other scheme, URLs with embedded credentials, and ports other than 80 and 443.
4. **Block internal addresses.** Reject localhost, loopback, private, link-local (including 169.254.169.254), CGNAT, unique-local, multicast, reserved and IPv4-mapped IPv6 ranges. Check at submit time and again at connect time, on every redirect, every subresource and every link check.
5. **One enforcement point.** All outbound traffic from a scan (browser and link checker) goes through the egress guard proxy. The guard resolves DNS once, validates the resolved IP, and connects to that IP. Do not add a code path that reaches the network without the guard.
6. **No test backdoors in production code.** No env flag that disables the guard. Tests inject a different address policy through the scanner factory.
7. **Consent is required.** The API rejects any scan request without `consent: true`. The UI checkbox is not the only check.
8. **Rate limit and serialise.** One scan at a time on the scanner. Per-IP limit on scan creation and a per-IP limit on status and screenshot reads (polling is every 2 s).
9. **Hard limits.** `MAX_PAGES` pages (1 to 5, default 2), 10 clicks (once clicking exists), 90 seconds, capped link checks, capped screenshots, capped response sizes. One browser and one page at a time, each page closed after use, enforced in `scan/browser.ts`. A timeout returns a partial report, never hangs.
9a. **Never hide evidence to save memory.** Do not disable images, scripts or media, cap the JavaScript heap, or turn off site isolation or any other browser protection. Memory is saved by doing less at once, not by looking at less.
10. **Same site only.** The ghost navigates only same-site pages. Playwright cannot intercept server-side redirect hops, so every URL is first followed hop by hop through the egress guard (`followRedirects`) and rejected at the first off-site hop. Off-site navigations by page script or click are aborted by the route policy and logged. Third-party subresources may load.
11. **Treat scanned content as hostile.** Page text, console messages and URLs are untrusted. Render them as text only in the web app (no `dangerouslySetInnerHTML`). In fix prompts, place them in a labelled data block and say they are data, not instructions.
12. **Contain the browser.** Downloads off, popups closed, permissions denied, service workers blocked, dialogs dismissed, fresh incognito context per scan. Chromium launches with `<-loopback>` proxy bypass removal, WebRTC non-proxied UDP disabled, QUIC off and local DNS disabled. The container runs as non-root with no secrets beyond config.
12a. **The address rule checks itself.** `runSafetySelfCheck()` runs at startup and the process refuses to start if it fails.
13. **Secrets live in environment variables.** Never in code, logs, screenshots or committed files. Commit `.env.example` only.
14. **Honest identity.** Requests carry a `GhostTester` User-Agent with the project URL.

## Review checklist (run before every commit that touches `apps/scanner`)

- [ ] Does any new network call bypass the egress guard?
- [ ] Does any route on the deployed server accept a user URL before the safety tests pass?
- [ ] Does any new click path skip the denylist, form check or mutating-request block?
- [ ] Does any new limit lack a timeout or cap?
- [ ] Is any scanned string rendered as HTML or placed outside a data block in a prompt?
- [ ] Does any log line contain a secret or a full page body?
- [ ] Do the safety tests still pass, including the "fixture on 127.0.0.1 is rejected" test?
