---
inclusion: always
---

# GhostTester: repository layout

```
ghosttester/
  .kiro/                     committed, never in .gitignore
    steering/
    specs/ghosttester/       requirements.md, design.md, tasks.md
  apps/
    web/                     Next.js app (Vercel, root directory apps/web)
      src/app/               routes: / and /scan/[id]
      src/components/
      src/lib/               api client, usePollScan hook, clipboard, types.ts
    scanner/                 Express + Playwright (Docker)
      src/
        server.ts            app factory createApp(deps)
        main.ts              wires real dependencies, starts listening
        config.ts            env parsing
        http/                routes, schemas, rate limits, status snapshot
        safety/              url-validate, ip-policy, egress-proxy, click-policy
        scan/                runner, session, page-load, scan-site, link-checker, detectors, urls, progress, browser
        report/              score, fix-prompt, dedupe
        store/               in-memory scan store with TTL
        types.ts             API contract (mirrored in apps/web/src/lib/types.ts)
      test/
        fixtures/            deliberately broken local site
      Dockerfile
    demo/                    static demo site with deliberate bugs (Vercel project 2)
      index.html, about.html, contact.html, features.html, css/, js/
      README.md              planted bugs and the expected report
  README.md
  LICENSE                    MIT
  package.json               workspaces: apps/*
```

## Rules

- `apps/scanner/src/types.ts` owns the API contract. `apps/web/src/lib/types.ts` is a copy. Change both in the same commit.
- `safety/` has no dependency on `scan/`. Detection code depends on safety, never the reverse.
- Tests sit next to the code (`*.test.ts`) except the fixture site and end-to-end tests, which live in `test/`.
- Generated files, `node_modules`, `.next`, `dist`, `.env*` (except `.env.example`) stay out of git. `.kiro/` is always tracked.
