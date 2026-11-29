# Life Tracker — knowledge base

A personal life-tracking app (wishlist, tasks, gym, food and health) built and used by one person: the owner. It started as a university Azure course project and now runs live for personal use on Vercel + Neon.

## Current state
Live and in daily use. The workflow setup (knowledge base, skills, checks, branch protection) is installed, at the version of 2026-11-29 (D-049, then the model-and-effort rule in `CLAUDE.md`); code cleanup is done; every server action answers `{ success, error }` (D-010); browser specs (`npm run e2e`: Wishlist, weight card, Tasks, Gym, Health Today and Shopping, categories card, Settings) are in. The new color palette (D-020 to D-032) is done. The owner's whole-app aesthetics run has had one round (D-033); no other is in progress. The functional audit's fixes (D-034 to D-047) are done and in `main`, the last edges included (PR #181). CI runs parallel jobs and eight end-to-end shards (D-060, D-073). Vitest runs its files on four workers (D-067). Toasts (D-066) are done: no message for what the screen shows, one Undo toast with no timer, warnings that stay. The performance pass (D-061 to D-065) is done: a lighter muscle map that starts when needed (PR #188), a compact Gym history payload and no zod in client JavaScript (PR #196; `/gym` RSC payload 361 KB to 116 KB, about 31 KB gzip less JavaScript per page). The data storage fixes (D-050 to D-055) are done, migration 0033 included. Hardening (D-068 to D-071: composite owner keys, Undo of the last clear only, push hosts, the esbuild override) is done, migration 0034 included (PR #197). Merge on green is on: GitHub merges a PR once CI passes (D-072). Nothing is in progress. Details: [status](status.md).

## Pages
- [domain](domain.md) — what the product is, who uses it, the rules and the time zone it assumes
- [architecture](architecture.md) — parts, request flow, auth, data model, flags, push, deploy variants, tests
- decisions (D-NNN), with reasons and rejected alternatives, one page per area: [general](decisions/general.md), [CI](decisions/ci.md), [performance](decisions/performance.md), [data storage](decisions/data-storage.md), [feedback](decisions/feedback.md) (toasts, Undo, errors)
- [conventions](conventions.md) — working agreement, the one way to do each job, checks, gotchas
- [status](status.md) — roadmap, tracked migrations, open questions
- [design system](../design/design-system.html) — every visual rule (tokens, components, states, spacing, opacity, motion) with light and dark examples; the latest look reference (`docs/design/OLD-*` files are history); `docs/design/design-rules-general.html` is the same rules made project-agnostic for new projects (a snapshot, not kept in sync)
