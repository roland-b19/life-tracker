---
summary: Where the project stands: roadmap, work in progress, next steps, open questions and tracked migrations.
last_verified: 2026-11-29
---

# Status

## Roadmap
| Stage or feature | State |
|---|---|
| Wishlist, Tasks, Gym, Food and health, Settings | done, live on Vercel + Neon |
| Azure course setup (infra, worker, push) | done, torn down, kept for demos |
| Weekly encrypted backup | done |
| Workflow install (KB, skills, checks, CI job, branch protection on `main`) | done (PR #133) |
| CI audit blocks on production dependencies only | done (PR #134, D-004) |
| First e2e spec (Wishlist, Playwright, D-005) | done |
| One source for the local test credentials; dead Azure host fallbacks removed (D-006) | done |
| Tasks e2e spec (`/todos`, D-012) | done |
| Gym e2e spec (`/gym`, D-014) | done |
| Health e2e spec (`/health` Today and Shopping, D-015) | done |
| Categories e2e spec (Wishlist, Tasks Daily, Health shopping, D-016) | done |
| Settings e2e spec (`/settings`, D-017) | done |
| Weight REST API → server actions (D-007) | done |
| Test database per worktree, created and migrated by a global setup; `AGENTS.md` ignored (D-018) | done |
| Axe scans wait for the refresh a write left due (second `document-title` flake, D-019) | done |
| Unused manual scripts: kept and documented (D-008) | done |
| New color palette: slate, one turquoise accent, dark and light modes with a manual switch (D-020 to D-032) | done 2026-11-27 |
| Functional audit fixes, open copies kept in sync, the midnight rollover, no swipe navigation (D-034 to D-047) | done 2026-11-27 (parts M and A to F, the owner's round and the last edges, PR #181, all in `main`) |
| Workflow update: one check command and `/code-review medium` before each PR, no hooks, session log or KB archive (D-049) | done 2026-11-28 |
| Faster CI: parallel jobs, four end-to-end shards, one `checks` gate (D-060) | done 2026-11-29 (CI wall time 6 min 47 s, was 17–24 min) |
| Vitest files run in parallel, a database per worker (D-067) | done 2026-11-29 |
| Toasts: no message for what the screen shows, one Undo toast with no timer, warnings that stay above it (D-066) | done 2026-11-29 |
| Workflow update: each session does only its own model's work; every other step, a skill's agents included, goes to a subagent with the table's model and effort (`CLAUDE.md`, Model and effort) | done 2026-11-29 |
| Data storage fixes and the empty routine for new accounts (D-050 to D-055), four PRs: #186 (water and steps kept, the Claude token bound to its user), #192 (a daily tick carries its day, a restored custom exercise keeps its plate weight, updates name the user), #189 (the empty routine, the server's workout day) and #195 (every tick, bought item and plate kg kept, one user per push endpoint; migration 0033) | done 2026-11-29 |
| Performance pass: a lighter muscle map that starts when needed, a compact Gym history payload, no zod in client JavaScript (D-061 to D-065), two PRs: #188 (the muscle map: first-visit longest task 271 → 50–54 ms, none on a second visit) and #196 (`/gym` RSC payload 360,798 B → 116,058 B, about 31 KB gzip less initial JavaScript on each data page) | done 2026-11-29 |
| Eight end-to-end shards instead of four (D-073) | done 2026-11-29 (PR #198: CI wall time 3 min 15 s, was about 5 min; slowest shard 187 s, was 299 s) |
| Merge on green: GitHub auto-merge merges a PR once `checks` passes (D-072) | done 2026-11-29 |
| Hardening: composite owner keys (migration 0034, D-068), Undo of a clear restores only the last clear (D-069), push endpoints limited to browser push hosts (D-070), the esbuild override (D-071) | done 2026-11-29 (PR #197; migration 0034 ran on live 2026-11-29) |

## In progress
- Page-by-page feature review, Gym included (its check, rework and charts): what is worth adding to each page (Wishlist, Tasks, Gym, Health, Settings), to the app as a whole, and which new pages, researched on similar apps and validated with the owner one page at a time. Validated proposals go to plan pages in `docs/kb/plans/`; building starts only when the owner approves a plan (golden rule 6). Review state (2026-11-29): Wishlist reviewed, nothing to add; Tasks validated: a History card for the Daily list, with past days closed (D-074, D-075, [plan](plans/tasks-history.md), approved 2026-11-29, not built); Gym validated: the next-set suggestion, PR marks, Heaviest / e1RM / Volume, set edit, Swap and Later for a busy machine, and the review's small fixes (D-076 to D-080, [plan](plans/gym-progression.md), approved 2026-11-29, not built); Health validated: a meal name, recent foods and copy yesterday, the weight trend, a History card on Today, Shopping suggestions, one Goals dialog, and the assistant's food-data-only rule worded (D-081 to D-086, [plan](plans/health-review.md), approved 2026-11-29, not built); Settings validated: an Export card and a Devices card (D-087 to D-089, [plan](plans/settings-review.md), approved 2026-11-29, not built); the app as a whole reviewed: no reminders or notifications, nothing added (D-090); new pages still to review. One plan page per page, so each is approved and built on its own.

## Next steps
1. Finish the feature review page by page; then the owner approves the plans one by one and building starts.

Known, not a bug: under heavy e2e load the Gym page's main thread can stall while headless Chromium's software GL (SwiftShader) reads back the muscle map's WebGL draws. It now draws 2 times on load, not 5 (longest task about 2850 → 1140 ms with 4 workers); real devices composite on the GPU and do no readback.

Known, tracked: under heavy local load (other sessions on the Mac) the e2e suite is timing-sensitive. One proven cause is fixed: a click on a button the server rendered before React hydrated it was lost, so `andSettle` now waits for hydration first (2026-11-29). The two specs that timed out once (load 17–19: the Gym start-log-finish spec and the `/health` weight spec "a weight delete refused when signed out keeps the weigh-in on screen") did not fail again in over 100 runs. A second cause, proven by a probe in `once`, is fixed: `andSettle` went on when the answer's headers arrived, before the page had taken the answer, so the next click on the same target (a task or shopping tick after an untick, Resume then Finish in Gym) was dropped by the one-write-per-target guard (D-043) and its wait timed out; `andSettle` now waits for the whole answer and one turn of the page's event loop (2026-11-29). At load 105 to 155, 90 runs of the three specs that failed had no such timeout (4 before); the wait is one event-loop turn, not a signal from the guard, so if it comes back, the guard's state shown in test mode is the next step, not a longer wait. Left: the specs that timed out once each at a load near 90 were not run again; at a load above 100, `page.goto("/gym")` can pass the 60 s test timeout (twice in 90 runs); its cause is not found, CI has not shown it. Never add retries or time waits for them.

## Later (noted by the owner, not started)
A new feature among them starts with a plan (golden rule 6) when the owner picks it up.
- Animations.
- Azure: one iteration that checks the app and the course requirements there, on the owner's word only. It needs their OK for the Azure resources (they cost money) and those requirements, which are not in the repo.

## Open questions
- The owner's intent: when the app is finished, the past data in the live database is cleared up to that day, so history starts then (the Tasks History card already starts on its ship day, D-074). What stays is one test account, kept for testing and changes whenever they are needed. When and how is not settled; it is a manual step the owner runs, never a command an agent runs against live.

## Tracked migrations
Deprecated patterns still in use (golden rule 1). New code never uses them; migrating is its own change.
None left: the last one, `FormModal`'s `busy` prop, is gone (D-047).

Data migrations the owner runs on live: none pending. 0033 and 0034 ran on live on 2026-11-29.
