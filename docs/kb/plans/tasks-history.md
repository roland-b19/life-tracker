---
summary: Plan for the Tasks History card: a chart of the Daily list's percent done per day, with past days frozen and a delete that keeps past ticks.
last_verified: 2026-11-29
---

# Plan: Tasks history

## Goal
The owner wants to see how the Daily list went over the last days, like the charts on the other pages. Today the Progress ring shows only today, and a delete erases a daily task's past ticks, so past days are not even fixed. This adds a History chart on the Daily tab and closes past days: nothing on Tasks changes a day before today.

## Scope
- In: a "History" card on the Daily tab (Personal and Business, the space on screen), between the tasks card and the categories card, with the percent of Daily tasks done per day for 7D, 30D and 90D and the period's average (D-074); a frozen row per user, space and day in `todo_day_stats`, written only for today (D-075); a delete of a daily task that has a past day marks it (`todos.deleted_on`) instead of deleting it, so its past ticks stay (D-075).
- Out: no chart on the Today tab; no streak or calendar per task; no weekday repeats and no planning for tomorrow (D-036 stands); no rebuild of past days from older ticks (history starts on the day this ships); no 180D or 365D; no change to how one-off tasks are deleted; no new server action (the history is read by the page).

## Done criteria
- [ ] On `/todos`, Daily tab, a "History" card shows between the tasks card and the categories card, on desktop and on a phone, with the periods 7D, 30D and 90D (30D selected) and "Average over 30 days: N%" under the chart; on the Today tab there is no History card — checked by `tests/e2e/tasks.spec.ts` ("the History card…" test) and the `@a11y` scan of the Tasks page
- [ ] Ticking a daily task moves today's point and the average at once, with no toast — checked by the same e2e test
- [ ] Deleting a daily task created on an earlier day leaves its ticks on earlier days in `todo_completions` and leaves every earlier `todo_day_stats` row unchanged; its Undo brings the task and today's tick back — checked by `tests/todos.test.ts`
- [ ] Deleting a daily task created today, or a one-off task, still deletes the row — checked by `tests/todos.test.ts`
- [ ] A marked task is not listed, not counted in today's Progress or stats, not reminded by the worker, and not refiled by a category change — checked by `tests/todos.test.ts` and `tests/worker.test.ts`
- [ ] Every write that changes today's Daily list (add, tick, untick, delete, the delete's Undo) upserts only today's `todo_day_stats` row of that space, in the same transaction — checked by `tests/todos.test.ts`
- [ ] A day with no row after the first row reads as 0% when the last row before it had tasks and as a gap when it had none — checked by `tests/todo-history.test.ts`
- [ ] Another user's stats never reach the page — checked by `tests/todos.test.ts` (two users, one reads only its own rows) and `tests/pages-auth.test.ts` (anonymous `/todos` goes to sign-in, unchanged)
- [ ] `/todos` stays within its query budget, raised from 12 to 13 for the one history query — checked by `tests/query-count.test.ts`
- [ ] The checks on the KB conventions page pass

## Decisions
- D-074: a History card for the Daily list only, percent per day, 7D/30D/90D, the average, between the tasks and categories cards, history from the day it ships
- D-075: past days are closed on Tasks: frozen per-day rows, written for today only; a daily task with a past is marked deleted, not deleted
- D-052 (amended by D-075), D-036 (unchanged), D-068 (composite owner keys), D-041 (query budgets)

## Steps
1. [ ] Migration 0035 (additive): add `todos.deleted_on date` (null) and the table `todo_day_stats` (`user_id` uuid references `users` on delete cascade, `space` varchar like `todos.space`, `day` date, `done` integer, `total` integer, primary key `(user_id, space, day)`, a check `done >= 0 and total >= done`); the Drizzle schema follows — files: `drizzle/0035_tasks_history.sql` (create), `drizzle/meta/*` (generated), `src/db/schema.ts` (change); tests: `tests/migration-0035.test.ts` (create: the migration runs on a copy with existing todos and keeps every row; the check refuses `done > total`)
2. [ ] Today's stats row: one function in `src/lib/todos.ts` that, inside a given transaction, counts today's Daily list of a space (repeating tasks with `due_date <= today` and `deleted_on is null`, and their ticks for today in `todo_completions`) and upserts that row of `todo_day_stats`; call it from `addTodo` (daily only), `toggleTodo` (daily only), `deleteTodo` and `restoreTodo` (daily only), in their existing transactions — files: `src/lib/todos.ts` (change); tests: `tests/todos.test.ts` (change: each write upserts today's row only; a row of an earlier day is never changed)
3. [ ] The delete that keeps the past: `deleteTodo` marks a daily task whose `due_date` is before today (`deleted_on = today`) and removes only today's tick; a daily task created today and a one-off task are deleted as now; its Undo (`restoreTodo` through the existing restore action) clears the mark and puts today's tick back, and still re-inserts a hard-deleted task; every reader skips marked tasks: `getDailyTodos`, `findTodo`, `src/lib/categories.ts` (refile and the ids in a category), and the worker's due-task query in `worker/lib.mjs` — files: `src/lib/todos.ts`, `src/lib/categories.ts`, `src/actions/todos.ts` (only if the restore input changes), `worker/lib.mjs` (change); tests: `tests/todos.test.ts`, `tests/categories.test.ts`, `tests/worker.test.ts`, `tests/authorization.test.ts` (change: delete and its Undo still allow the owner and deny another user and anonymous)
4. [ ] Read the history: `getTodoHistory(userId, today)` in `src/lib/todos.ts`, one query for both spaces over the 89 days before today; `app/todos/page.tsx` passes it to the client; raise the `/todos` budget in `tests/query-count.test.ts` from 12 to 13 — files: `src/lib/todos.ts`, `app/todos/page.tsx`, `tests/query-count.test.ts` (change); tests: `tests/query-count.test.ts`, `tests/todos.test.ts` (each user reads only its own rows)
5. [ ] The day values: a pure function in `src/lib/todo-history.ts` that turns the rows, today's live done/total and the window into one value per day (percent, 0% for a day with no row after a row with tasks, a gap otherwise) and the average of the days with a value — files: `src/lib/todo-history.ts` (create); tests: `tests/todo-history.test.ts` (create)
6. [ ] The card: move `app/health/trend-chart.tsx` to `app/components/trend-chart.tsx` (one shared chart, golden rule 1) and give it an optional line under the chart that gets the selected period, so the Weight card is unchanged and History shows "Average over N days: M%"; in `app/todos/todos-client.tsx` render a "History" card on the Daily tab only, between the tasks card and the categories card, with `days` 30, 7 and 90 shown as 7D, 30D, 90D with 30D selected, today's point from the list on screen — files: `app/components/trend-chart.tsx` (create, moved), `app/health/trend-chart.tsx` (delete), `app/health/weight-card.tsx` (change the import), `app/todos/todos-client.tsx` (change), `app/globals.css` (change only if the card needs spacing the design system does not give); tests: `tests/e2e/tasks.spec.ts` (change: add "the History card…" test; the `@a11y` scan covers the card), `tests/e2e/weight.spec.ts` (run, unchanged)

## Cleanup and docs
- `app/health/trend-chart.tsx` is deleted after the move; search `trend-chart` for every import.
- `docs/kb/domain.md`: the Tasks line and "Nothing is soft-deleted, except Shopping" gain the daily-task mark and the frozen percent per day (D-075); the History card goes in the Tasks feature line.
- `docs/kb/architecture.md`, Data model: `todos.deleted_on`, `todo_day_stats`, and the "Hard deletes only" and history-rows lines (a daily task's past ticks no longer go with it).
- `docs/kb/status.md`: the roadmap line for this feature, the review's state.
- `docs/design/design-system.html`: only if the card adds a pattern it does not show (it should not: the Weight card's chart is the pattern).
- Delete this plan page when done (maintain-kb rule 4).

## Data migration
- Step 1 adds a nullable column and a new table: nothing existing changes, so the deployed code keeps working before the merge. The owner runs `npm run db:migrate` on live from their Mac before merging (CLAUDE.md, Live deploy).
- Tested on a copy by `tests/migration-0035.test.ts` on the per-worktree test database (D-018).
- To go back: the old code ignores both; dropping them (`drop table todo_day_stats; alter table todos drop column deleted_on;`) is a manual step only if the feature is abandoned, and it loses the marked tasks' past ticks only if those rows are also deleted.

## Approval
Status: approved 2026-11-29
