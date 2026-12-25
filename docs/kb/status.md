---
summary: Where the project stands: roadmap, work in progress, next steps, open questions and tracked migrations.
last_verified: 2026-12-25
---

# Status

## Roadmap
| Stage or feature | State |
|---|---|
| Wishlist, Tasks, Gym, Food and health, Settings | done, live on Vercel + Neon |
| Azure course setup (infra, worker, push) | done, torn down, kept for demos |
| Azure iteration: course requirements checked live (D-092) | done 2026-11-30: env `demo` in polandcentral, every check passed, torn down |
| Azure open questions: owner-only sign-in, Postgres 17, resumable deploy (D-093) | done 2026-11-30; checked live 2026-12-23 (env `demo` in belgiumcentral, sign-in, refused account and a reminder through the queue included), torn down |
| Live history cleared before 2026-11-30 with `scripts/purge-history.cjs` (D-091) | done 2026-11-30 by the owner, after a backup and a `--dry-run`: only the owner's account existed and was kept (no test account on live); history on live starts on 2026-11-30 |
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
| Tasks History card and closed past days (D-074, D-075) | done 2026-11-30 (PR #201; migration 0035 ran on live 2026-11-29) |
| Gym: next-set suggestion, PR marks, Progress chart measures, set edit, Swap and Later, the review's small fixes (D-076 to D-080) | done 2026-11-30 (PR #202; migration 0036 ran on live 2026-11-30) |
| Health: meal name, recent foods, copy yesterday, weight trend, History card, Shopping suggestions, one Edit goals, food-data-only assistant (D-081 to D-086) | done 2026-11-30 (PR #203; no migration) |
| Settings: Devices card (D-088), Export card (D-087) | done 2026-11-30 (PR #204; migration 0037 ran on live 2026-11-30) |
| Full-app audit: food assistant reads only meals, categories written in the item's transaction, gym and script fixes; the CSP trade-off recorded (D-094) | done 2026-12-09 (PR #223; no migration) |
| Gym, Health, More menu and Settings audit: equipment and muscle lists in one place, the suggested load capped, sign-out before push removal, shopping reorder locked, phone layout fixes | done 2026-12-09 (PR #225, no migration) |
| The Tasks progress ring keeps a dot at the top at 0%, with no fade (the owner's choice) | done 2026-12-09 (PR #226, no migration) |
| Small leftovers: "Copy yesterday's meals" under the title on a phone, the open dependency alerts closed (lockfiles only), no pg warnings in tests (swap checks run in order, one pool error listener) | done 2026-12-10 (PR #227; no migration) |
| Workflow update to 0fd52f7: shorter golden rules, the 20-file migration rule moved to the conventions page, `/security-review` on auth, secrets or user data diffs, no `/code-review` for docs-only changes, the main session runs the one check command and its own KB update, deny rules for `.env` reads and git commands that discard work | done 2026-12-21 (PR #229) |
| Workflow update to 3625319: golden rules 7 (stay on the task) and 8 (test what another agent says), when to run which check (rule 4), reviews in their own subagents with findings reproduced first and a second `/code-review` round only after a real bug, the session says when its own effort should change | done 2026-12-23 (PR #230) |
| Workflow update to d0791fd: review and fixes run in rounds on the whole branch until a round finds no problem, a change after the last round is reviewed too, and a plan review repeats until it has nothing to fix | done 2026-12-25 (PR #232) |
| Second performance pass (D-095, D-096): a page's queries leave together on one connection, a cheaper Gym history read, the static-rules tests 8.6 to 1.9 s | done (PR #235); on live since 2026-12-25, where the owner checked that every page loads through Neon's pooler |

## In progress
- Nothing. The page-by-page review's four plans (Tasks, Gym, Health, Settings) are done and merged; no approved plan is left to build. The app as a whole: no reminders, notifications or new pages (D-090).

## Next steps
None planned; a new feature starts with a plan (golden rule 6).

Known, not a bug: under heavy e2e load the Gym page's main thread can stall while headless Chromium's software GL (SwiftShader) reads back the muscle map's WebGL draws. It now draws 2 times on load, not 5 (longest task about 2850 → 1140 ms with 4 workers); real devices composite on the GPU and do no readback.

Known, tracked: under heavy local load (other sessions on the Mac) the e2e suite is timing-sensitive. One proven cause is fixed: a click on a button the server rendered before React hydrated it was lost, so `andSettle` now waits for hydration first (2026-11-29). The two specs that timed out once (load 17–19: the Gym start-log-finish spec and the `/health` weight spec "a weight delete refused when signed out keeps the weigh-in on screen") did not fail again in over 100 runs. A second cause, proven by a probe in `once`, is fixed: `andSettle` went on when the answer's headers arrived, before the page had taken the answer, so the next click on the same target (a task or shopping tick after an untick, Resume then Finish in Gym) was dropped by the one-write-per-target guard (D-043) and its wait timed out; `andSettle` now waits for the whole answer and one turn of the page's event loop (2026-11-29). At load 105 to 155, 90 runs of the three specs that failed had no such timeout (4 before); the wait is one event-loop turn, not a signal from the guard, so if it comes back, the guard's state shown in test mode is the next step, not a longer wait. Left: the specs that timed out once each at a load near 90 were not run again; at a load above 100, `page.goto("/gym")` can pass the 60 s test timeout (twice in 90 runs); its cause is not found, CI has not shown it. Never add retries or time waits for them.

## Later (noted by the owner, not started)
A new feature among them starts with a plan (golden rule 6) when the owner picks it up.
- Animations (the owner's call on 2026-12-10: not now, maybe later).

## Open questions
None. The last one is closed (2026-12-10): migration 0036 renamed two shared default exercises before #202's code was deployed, so the old seed could have inserted the old names ("Seated/lying hamstring curl", "Barbell squat / Leg press") again as extra shared rows. The owner wants to be able to add exercises like these, so they stay and no data migration is written unless the owner asks.

## Tracked migrations
Deprecated patterns still in use (the conventions page). New code never uses them; migrating is its own change.
None left: the last one, `FormModal`'s `busy` prop, is gone (D-047).

No migration is pending; 0033 to 0037 ran on live (0033 and 0034 on 2026-11-29, 0035 by 2026-11-30, 0036 and 0037 on 2026-11-30).
