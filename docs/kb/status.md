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
| Toasts: no message for what the screen shows, one Undo toast with no timer, warnings that stay above it (D-066) | done 2026-11-29 |
| Data storage fixes and the empty routine for new accounts (D-050 to D-055), four PRs: #186 (water and steps kept, the Claude token bound to its user), #192 (a daily tick carries its day, a restored custom exercise keeps its plate weight, updates name the user), #189 (the empty routine, the server's workout day) and #195 (every tick, bought item and plate kg kept, one user per push endpoint; migration 0033) | done 2026-11-29 |

## In progress
- Performance pass: a lighter muscle map that starts when needed, a compact Gym history payload, no zod in client JavaScript (D-061 to D-065) — approved; PR 1 (the muscle map) merged (PR #188), PR 2 can start once the data-storage PR #195 merges (toast-feedback is in); the Gym history sets now carry `plateKg` ([plan](plans/performance-pass.md)).

## Next steps
1. The owner picks the next item from Later; a new feature starts with a plan (golden rule 6).

Known, not a bug: under heavy e2e load the Gym page's main thread can stall while headless Chromium's software GL (SwiftShader) reads back the muscle map's WebGL draws. It now draws 2 times on load, not 5 (longest task about 2850 → 1140 ms with 4 workers); real devices composite on the GPU and do no readback.

Known, tracked: two specs each timed out once in local four-worker runs while other sessions loaded the Mac (load 17–19, 2026-11-29): `gym.spec.ts:131` (start a workout, log a set, finish; `andSettle`'s wait for an answer) and the `/health` weight spec "a weight delete refused when signed out keeps the weigh-in on screen" (the signed-out toast). The owner chose to track them, not fix them with the CI change (D-060); never add retries or time waits for them.

Known, waiting on upstream: `npm audit` and Dependabot report a moderate `esbuild` advisory (GHSA-67mh-4wv8-2f99) in a dev-only package that comes through `drizzle-kit` and is never in the published app. The only fix npm offers is a breaking downgrade of `drizzle-kit`, so the owner chose to wait (2026-11-28).

## Later (noted by the owner, not started)
A new feature among them starts with a plan (golden rule 6) when the owner picks it up.
- Gym: a check, a rework and its charts.
- Units of measure (Gym, Shopping).
- Animations.
- New features.
- Vitest files in parallel, one test database per worker (about 20 s off each `npm run check`; rejected for now in D-060).
- Azure: one iteration that checks the app and the course requirements there, on the owner's word only. It needs their OK for the Azure resources (they cost money) and those requirements, which are not in the repo.
- Workflow update (install-workflow) to bring in the workflow repo's new model-and-effort rule (its PR #23, D-077): each session does only the work its own model's row covers and hands every other step, a skill's agents included, to a subagent with the table's model and effort. Until then `CLAUDE.md` has the older text.

## Open questions
None.

## Tracked migrations
Deprecated patterns still in use (golden rule 1). New code never uses them; migrating is its own change.
None left: the last one, `FormModal`'s `busy` prop, is gone (D-047).

Data migrations the owner runs on live:
- `0033_keep_history` (data storage PR #195, D-052 to D-055): additive. Adds table `todo_completions`, columns `todos.original_due_date`, `shopping_items.is_history` and `workout_sets.plate_kg`, backfills them (one completion per ticked task, bought cleared rows marked history, plate kg from the exercise's plate weight), and puts a unique index on `push_subscriptions.endpoint` after deleting the older row of any shared endpoint (push is off on Vercel, so the table is expected to be empty). The app role gets SELECT, INSERT and DELETE on `todo_completions` (no UPDATE). Not yet run on live: the owner runs it from their Mac right before merging PR #195, and avoids Tasks ticks and Clear bought between the migration and the merge (the old code would delete the backfilled history and write no completion), `scripts/backup-now.sh` first (D-008), then `npm run db:migrate` with the owner URL typed into the hidden prompt. Tested on a scratch copy by `tests/migration-0033.test.ts`. Going back: revert the code; the new table and columns stay, unused and harmless, and no down migration is needed.
