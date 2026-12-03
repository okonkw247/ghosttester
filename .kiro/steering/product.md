---
inclusion: always
---

# GhostTester: product

GhostTester takes a website URL. A "ghost" explores the site in a real browser, finds what is broken, and returns a ready-to-paste fix prompt for each problem.

**Main feature:** every bug comes with evidence (screenshot, steps, error) and a one-click "Copy fix prompt" for an AI coding tool.

**Users:** developers checking their own site before launch.

## Version one scope

**Must-have**

- Scan one URL. Same domain only. Up to `MAX_PAGES` pages (default 2, at most 5), 90-second limit.
- Detect: broken links (4xx/5xx), console errors and uncaught page errors, failed network requests.
- One screenshot reference per finding.
- Health score 0-100 with a visible formula.
- Fix prompt from a fixed template (no LLM in v1).
- Live progress by polling one status endpoint every 2 seconds.
- A public demo site (`apps/demo`) with deliberate bugs, for testing and the demo video.
- No login, no database, no accounts.

**Optional (built last, only if time allows)**

- Buttons that do nothing, always labelled "possible", max 10 clicks. This is the only feature that makes the ghost click.
- Highlight the problem element in the screenshot.
- Visual polish beyond the basics.

## Non-goals for v1

Authenticated scanning, form filling or submission, scheduled scans, scan history, accessibility or performance audits, mobile-viewport scans, a scan queue, LLM-written prompts, streaming progress (SSE or WebSockets).

## Voice

Playful on the home and scanning screens ("Release the ghost"). Plain and exact in the report. Bug titles say what is wrong and where, never "Oops". Never claim certainty we do not have: dead-button findings (if built) say "possible".

## Source of truth

Requirements, design and tasks live in `.kiro/specs/ghosttester/`. If code and spec disagree, stop and ask which is right before changing either.
