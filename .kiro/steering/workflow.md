---
inclusion: always
---

# GhostTester: working agreement

1. Work from `.kiro/specs/ghosttester/tasks.md`. One task at a time, in order. Every task is MUST-HAVE or OPTIONAL. Finish all must-haves (tasks 1 to 9) before starting any optional task, and start optional tasks only when the user says so.
2. Each task ends with its own verification (tests plus a manual or scripted check described in the task). Report the actual result, not "should work".
3. When a task is verified, say "Task N is ready to commit" with the suggested commit message. Do not commit until the user says so.
4. Commits go on a feature branch, never directly on `main`. Open a PR when the user asks.
5. Mark the task done in `tasks.md` in the same commit as the code.
6. Do not start the next task until the user confirms.
7. Keep `.kiro/` committed. Never add it to `.gitignore`.
8. Never put secrets in code, logs or committed files. Update `.env.example` whenever a variable is added.
9. All code is original. No copied snippets from other projects.
10. If time runs short, cut polish (animations, extra states, copy), never safety (see `safety.md`).
11. Do not add features outside the spec. Propose them instead.
