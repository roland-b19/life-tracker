---
summary: What Life Tracker is, who uses it, its feature areas, domain rules, glossary and configuration values.
last_verified: 2026-11-30
---

# Product and domain

## Product
- A personal app for one user, the owner: wishlist, tasks, gym, food and health tracking. Not a public product; there is no sign-up flow for others.
- It started as a university Azure course project. Now it is live for personal use on Vercel + Neon ([D-001](decisions/general.md)). The Azure setup (`infra/`, `scripts/azure-*.sh`) is kept for course demos and deployed only on request.
- Feature areas (code map in [architecture](architecture.md)):
  - **Wishlist:** items with a price; the price range (low, medium, high) is derived from the price, never picked by hand.
  - **Tasks:** spaces personal and business, one-off or daily (D-036), optional reminder time, overdue tasks carry over; on the Daily tab a History card charts the percent of the Daily list done per day (7D, 30D, 90D, with the period's average), from the day it shipped (D-074).
  - **Gym:** training split with days and exercises (a new account starts with an empty routine: seven rest days), sessions, sets (a suggested next set, PR marks, edit), Swap or Later of an exercise in an open workout, deload weeks, progress (Heaviest, e1RM, Volume), custom exercises, a 3D muscle map.
  - **Food and health** (route `/health`; `/food` redirects there): Today (meals with an optional name, recent foods that fill the meal form, Copy yesterday's meals with one Undo; water and steps with an Edit button for today's value; a History card for calories, protein, water and steps against the goal, D-081, D-083), Weight (a smoothed trend over the weigh-in points, D-082), Shopping (suggests items bought before, D-084), and an Assistant tab that turns free text into logged meals. Every goal (calories, protein, carbs, fat, water, steps) is set in one place, Edit goals (D-085).
  - **Settings:** always shown. Appearance picks Auto (follow the system), Light or Dark for this device; with the Claude flag on, the Claude card connects a Claude token; the Devices card lists the signed-in devices (name, sign-in and last use, "This device" marked), signs one out or every other one, with Undo; the Export card downloads all data as JSON or one CSV per area (meals, weight, water and steps, gym sets, tasks, shopping, wishlist; D-087). Push reminders are set on Tasks.
- The UI has a dark and a light mode: it follows the system, or the Appearance switch in Settings (Auto, Light, Dark) kept per device. The Wishlist page is the visual reference; every page matches it. Every change can be undone: on the screen (the same control, the row's Delete, its form) or with the Undo toast (D-066). A change the screen shows in place (an add, a tick, a toggle, an in-place edit) gets no message; one toast with Undo shows at a time, with no timer; errors stay until dismissed.
- Out of scope: other users' data, sending health data (weight, water, steps, gym) to an AI provider.

## Domain rules
- Price range from price: under 250 low, under 750 medium, otherwise high (`src/lib/rules.ts`).
- Water, steps and weight are saved only for today (a past weigh-in can still be deleted, and its delete undone); meals for today and yesterday; tasks only for today, with a day of slack backwards (a page left open past midnight) and none forwards (D-036); a daily task's tick has no slack: a tick sent for another day than the server's today is refused with "The day has changed. Reload the page." ([D-052](decisions/data-storage.md)). Past days are read-only.
- Weight is one entry per day, 20 to 500 kg.
- Nothing is soft-deleted, except Shopping and a daily task that has a past: deleting it only marks it (`todos.deleted_on`), so its past ticks stay, and each day's percent in `todo_day_stats` is frozen once the day is past ([D-075](decisions/tasks.md)); a daily task created today and a one-off task are deleted for good. Shopping: a deleted or merged item stays off the list until the next Clear bought, which deletes it for good; a bought item that Clear bought took off the list stays for good, as history ([D-053](decisions/data-storage.md)), and only the last clear's rows can be brought back by Undo ([D-069](decisions/data-storage.md)); a task's ticks are kept per day, and a carried-over task keeps its first due date ([D-052](decisions/data-storage.md)); a gym plate set keeps the kg per plate it was logged with ([D-054](decisions/data-storage.md)); an add that merges replaces the row it merges into, under the add's id (D-040), and its Undo re-inserts the old row. Elsewhere Undo re-inserts the row under its old id.
- No health data is ever sent to an AI provider: the food assistant may get the user's food data (nutrition targets, the day's meals and totals, past foods), never weight, water, steps or gym data ([D-086](decisions/health.md)). The Claude chat runs only through a local `claude` CLI, with the flag off on Vercel and Azure ([architecture](architecture.md), Flags).

## Glossary
- **Space:** a task group, `personal` or `business`.
- **Deload week:** a lighter gym week, stored per user and week start.
- **Split:** the weekly training plan; its days map to weekdays (0 is Sunday).
- **APP_TZ:** `Europe/Bucharest`, the calendar the user lives in.

## Configuration
- `APP_TZ = "Europe/Bucharest"`, a constant in `src/lib/format-date.ts`. Servers run in UTC, so "today" is computed in this zone. The week starts on Sunday. Reminder times such as 09:00 are Bucharest time.
- Query budgets per page with two years of data (gym 14 queries, health 16, todos 13, wishlist 4, each with the session row check, D-041) protect the Neon and Vercel free-tier limits; they are enforced by `tests/query-count.test.ts`.
