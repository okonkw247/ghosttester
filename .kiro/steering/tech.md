---
inclusion: always
---

# GhostTester: tech and conventions

## Stack

| Part | Choice | Host |
|---|---|---|
| Web | Next.js (App Router), TypeScript strict, Tailwind CSS | Vercel |
| Scanner | Node.js 22, Express, TypeScript, Playwright (Chromium) | Docker on Render (or similar) |
| Live progress | Polling `GET /api/scans/{id}` every 2 s (full snapshot per response, no streaming) | Browser to scanner, direct |
| Demo site | Static HTML in `apps/demo`, no build | Second Vercel project |
| Tests | Vitest | Both apps |
| Package manager | npm workspaces | Repo root |

Use the latest stable versions at scaffold time and pin them through `package-lock.json`. The Playwright npm version and the Docker base image tag (`mcr.microsoft.com/playwright:v<version>-<distro>`) must match exactly.

## Environment variables

Scanner (`apps/scanner/.env.example`):

| Name | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `ALLOWED_ORIGINS` | empty (no browser origin allowed) | Comma-separated exact origins, no wildcards, e.g. the Vercel URL |
| `TRUST_PROXY_HOPS` | `1` | Reverse proxies in front of the scanner. **Render needs `3`** (Cloudflare, then its load balancer). Verify with `smoke.mjs --spoof` |
| `SCAN_RATE_LIMIT_PER_HOUR` | `6` | Scans per IP per hour |
| `READ_RATE_LIMIT_PER_MINUTE` | `240` | Status and screenshot reads per IP per minute |
| `SCAN_TIMEOUT_MS` | `90000` | Hard scan limit |
| `MAX_PAGES` | `2` | Pages per scan, 1 to 5. 2 suits the 512 MB free Render instance. Raise it on a bigger one |
| `RESULT_TTL_MS` | `1800000` | How long reports and screenshots stay in memory |

Optional task 10 adds `MAX_CLICKS` (default `10`). The proof URL is a constant in source and has no env var.

Web (`apps/web/.env.example`):

| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_SCANNER_URL` | Public base URL of the scanner |

There is no secret in v1. Anything added later that is secret goes in the host's env settings and never in `NEXT_PUBLIC_*`.

## Code conventions

- TypeScript `strict: true`. No `any` without a comment explaining why.
- Small modules with one job. Pure functions for anything testable: URL validation, IP classification, scoring, prompt building, finding dedupe.
- Validate all input at the HTTP boundary with a schema (zod).
- Errors returned to clients use `{ "error": { "code": "snake_case", "message": "human text" } }`.
- Log with a small structured logger. Log scan ID, phase and counts. Never log page bodies, cookies or headers.
- Tailwind utilities with theme tokens from `tailwind` config. No inline hex values in components.
- All code is new. Do not copy code from other projects. Use well-known libraries for solved problems (`ipaddr.js` for IP ranges, `express-rate-limit`, `zod`, `undici`).

## Commands (fill in as scripts are added)

```
npm run dev:web        # Next.js dev server
npm run dev:scanner    # scanner with tsx watch
npm test               # vitest in all workspaces
npm run typecheck      # tsc --noEmit in all workspaces
npm run lint
```

Do not run watchers or dev servers in the foreground of an agent shell. Use `vitest --run`.
