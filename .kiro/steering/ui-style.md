---
inclusion: fileMatch
fileMatchPattern: "apps/web/**/*"
---

# GhostTester: UI style

Dark, haunted, readable. Mobile first, then widen.

## Tokens (define once in the Tailwind theme)

| Token | Value | Use |
|---|---|---|
| `bg` | `#0a0b0f` | Page background (near-black) |
| `surface` | `#12141b` | Cards, panels |
| `surface-2` | `#1a1d27` | Inputs, hover |
| `border` | `#272b38` | Hairlines |
| `text` | `#e8eaf0` | Body text |
| `muted` | `#9097aa` | Secondary text (meets 4.5:1 on `bg`) |
| `ghost` | `#6dffb4` | Primary accent, buttons, score, focus ring |
| `spirit` | `#a78bfa` | Secondary accent, links, highlights |
| `sev-critical` | `#ff5c7a` | Severity badges |
| `sev-high` | `#ff9a4d` | |
| `sev-medium` | `#f5d04c` | |
| `sev-low` | `#7fa8ff` | |

Verify contrast of every text/background pair against WCAG AA when adding a token.

## Type

- Body and headings: a clean sans (`next/font`, e.g. Inter or Geist).
- Logs, selectors, URLs, code, fix prompts: monospace (`next/font`, e.g. JetBrains Mono or Geist Mono).

## Rules

- Never rely on colour alone. Severity badges always include the word (Critical, High, Medium, Low). "Possible" findings carry a visible "Possible" tag.
- Glow is subtle: soft `ghost` box-shadow on the primary button and score only.
- Every interactive element has a visible focus ring.
- Respect `prefers-reduced-motion`: the floating ghost and progress shimmer stop.
- Live log uses `aria-live="polite"`. Progress bar uses `role="progressbar"` with value.
- Touch targets at least 44px high. No horizontal scroll at 360px width.
- Every screen has loading, empty and error states. Errors say what happened and what to do next.
- Render all scanned strings as plain text.
- Ghost is drawn as inline SVG (no image assets needed).
