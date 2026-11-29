---
summary: Plan for the Health review: a meal name and recent foods, copy yesterday's meals, the weight trend, a History card on Today, Shopping suggestions and one Goals dialog.
last_verified: 2026-11-29
---

# Plan: Health review

## Goal
On live the food assistant is off, so a meal is typed as numbers every time, named "Meal", and nothing can be logged again quickly; the weight card shows a jumpy 7-day average; calories, protein, water and steps have no history past 7 days; Shopping ignores the items bought before; and the goals are set in three dialogs. This plan, for the owner's daily use, fixes each from the feature review (D-081 to D-085).

## Scope
- In: an optional Name field and a recent-foods list in "Add meal"; "Copy yesterday's meals" with one Undo (D-081); the smoothed weight trend on the Weight card (D-082); a History card at the bottom of the Today tab for Calories / Protein / Water / Steps, 7D/30D/90D (D-083); buttons with items bought before under the Shopping name field (D-084); every goal in "Edit goals", today's value only in the water and steps dialogs (D-085).
- Out: no saved foods or recipes, no barcode or food database, no adaptive targets, no goal weight or projection, no body measurements, no custom water sizes, no water reminders (the app-wide review covers reminders); no change to what the assistant sends (D-086); the 7-day average lines on the water and steps cards stay; no stored goal per day; no migration; the unused `recipes` tables, `daily_metrics.notes` and `meals.forgotten` stay in the schema.

## Done criteria
- [ ] "Add meal" has an optional Name field; Save with it empty logs "Meal"; Save with a name logs that name — checked by `tests/e2e/health.spec.ts` ("a meal with a name…" test) and `tests/food.test.ts`
- [ ] "Add meal" lists up to 10 recent foods (newest first, one per name with its latest macros, none named "Meal"), and the search field finds an older one of the 40 loaded; a tap fills name and macros without saving; Save adds with the Undo toast — checked by `tests/e2e/health.spec.ts` ("recent foods…" test) and `tests/food.test.ts` (getPastFoods leaves out "Meal" when asked)
- [ ] "Copy yesterday's meals" shows on today's meal list only when yesterday has meals and today is shown; it adds every one of yesterday's meals to today in one transaction (new ids, same name, macros and estimate mark); its Undo removes exactly those meals — checked by `tests/food.test.ts` and `tests/e2e/health.spec.ts` ("copy yesterday…" test)
- [ ] The copy and the list delete allow the owner and deny another user and an anonymous caller — checked by `tests/authorization.test.ts` and `tests/actions-anonymous.test.ts`
- [ ] The weight trend follows D-082 (first weigh-in starts it, 10% of each day's gap, a day with no weigh-in keeps it) — checked by `tests/weight-stats.test.ts`
- [ ] The Weight card shows "Trend · N kg" in place of "7-day average", the trend line over the points, and the trend's change over the selected period — checked by `tests/e2e/weight.spec.ts` and the `@a11y` scan
- [ ] The History card shows on Today (not on Weight or Shopping), switches Calories / Protein / Water / Steps (kept on the device after a reload), periods 7D, 30D, 90D with 30D selected, a goal line, "Average over N days" over the days with a value, and "Goal met on N of M days" for water and steps — checked by `tests/e2e/health.spec.ts` ("the History card…" test) and the `@a11y` scan
- [ ] A day with nothing logged is a gap, not zero, and is left out of the average and of M — checked by `tests/health-history.test.ts`
- [ ] Typing in the Shopping name field shows up to 5 items bought before whose name contains the text, newest first, none already on the list; a tap fills name, unit and category, and a unit or category no longer in the lists is left at the form's default — checked by `tests/e2e/health.spec.ts` ("shopping suggestions…" test) and `tests/food.test.ts`
- [ ] "Edit goals" sets all six goals with the Undo toast; the water and steps dialogs have no goal field — checked by `tests/e2e/health.spec.ts` and `tests/food.test.ts`
- [ ] Another user's meals, metrics and shopping history never reach the page — checked by `tests/food.test.ts` (two users; each read returns only its own rows) and `tests/pages-auth.test.ts` (anonymous `/health` goes to sign-in, unchanged)
- [ ] `/health` stays within its query budget, raised from 13 to 16 for the three new reads — checked by `tests/query-count.test.ts`
- [ ] The checks on the KB conventions page pass

## Decisions
- D-081: an optional meal name, recent foods fill the form, copy yesterday's meals with one Undo
- D-082: the Hacker's Diet weight trend replaces the 7-day average
- D-083: one History card on Today, per-device switch, 7D/30D/90D, goal line from today's goal, gaps for empty days
- D-084: Shopping suggests bought items as buttons, not a combobox
- D-085: every goal in Edit goals
- D-086 (the assistant is unchanged), D-066 (Undo toast), D-041 (`useDeviceState`, query budgets), D-050 (a day with nothing logged is unknown), D-053 (shopping history), D-010 (`{ success, error }`)

## Steps
The shared `TrendChart` is in `app/components/trend-chart.tsx`, with the optional props `line` (a line under the chart that gets the selected period), `initial` (the period selected first) and `bounds` (a fixed value axis); this plan builds on it.

1. [x] Meal name and recent foods: `addMealSchema` keeps its `"Meal"` default and the form sends the name; `getPastFoods` gets an option to leave out meals named "Meal" (case-insensitive), the assistant's call unchanged; `app/health/page.tsx` loads 40 with that option; the "Add meal" dialog in `app/health/food-client.tsx` gets a Name field and, above the fields, the 10 newest as buttons and a search field over all 40 (shown when there are more than 10); a tap fills the form; raise the `/health` budget in `tests/query-count.test.ts` from 13 to 14 — files: `src/lib/food.ts`, `src/lib/validations/food.ts` (only if the name field needs it), `app/health/page.tsx`, `app/health/food-client.tsx`, `tests/query-count.test.ts` (change); tests: `tests/food.test.ts`, `tests/query-count.test.ts`, `tests/e2e/health.spec.ts` (change)
2. [x] Copy yesterday and the list delete: `copyMeals(userId, fromDate, toDate)` in `src/lib/food.ts` inserts the day's meals under new ids in one transaction and answers them; `copyYesterdayMealsAction` in `src/actions/food.ts` (today and yesterday from the server, never the page); `deleteMeal` and `deleteMealAction` take a list of ids (the row's Delete sends one), keep `assertDay` for each, and answer the deleted rows; the button on today's meal list shows when yesterday has a calories value in the history (step 4's read; until then, from yesterday's meals the page loads) and its Undo toast deletes the copies — files: `src/lib/food.ts`, `src/actions/food.ts`, `src/lib/validations/food.ts`, `app/health/food-client.tsx` (change); tests: `tests/food.test.ts`, `tests/authorization.test.ts` (change: owner allowed, other user denied, anonymous denied for both actions), `tests/actions-anonymous.test.ts` (runs unchanged), `tests/e2e/health.spec.ts` (change)
3. [x] Weight trend: a pure `weightTrend(entries)` in `src/lib/weight-stats.ts` answers the trend per day (D-082) and replaces `sevenDayAverage`; `app/health/weight-card.tsx` shows "Trend · N kg" and the change over the selected period, and passes the trend to `TrendChart` as a second series drawn as a line (an optional prop; the Tasks History chart unchanged) — files: `src/lib/weight-stats.ts`, `app/health/weight-card.tsx`, `app/components/trend-chart.tsx` (change); tests: `tests/weight-stats.test.ts` (change), `tests/e2e/weight.spec.ts` (change)
4. [x] The History card: `getDailyNutritionHistory(userId, today)` in `src/lib/food.ts` sums calories and protein per day over today and the 89 days before (one query); `getDailyMetricsHistory` widens to the same 90 days (its 7-day average reads the last 7); a pure function in `src/lib/health-history.ts` turns the rows and the goals into one value per day (a gap for a day with no value), the period's average and "goal met" counts; `TrendChart` gets an optional goal line; the card renders at the bottom of the Today tab with the switch kept by `useDeviceState`; the history read replaces step 2's `countMeals` (yesterday's calories value shows the copy button), so the `/health` budget stays 15 — files: `src/lib/food.ts`, `src/lib/health-history.ts` (create), `app/health/page.tsx`, `app/health/food-client.tsx` (or a new `app/health/history-card.tsx`), `app/components/trend-chart.tsx`, `tests/query-count.test.ts` (change); tests: `tests/health-history.test.ts` (create), `tests/food.test.ts` (each user reads only its own rows), `tests/query-count.test.ts`, `tests/e2e/health.spec.ts` (change)
5. [x] Shopping suggestions: `getShoppingHistoryNames(userId)` in `src/lib/food.ts` reads bought items (history rows and bought rows on the list), one per lower(name) and unit with its latest category, newest first, at most 200; the page passes them; the Shopping add form shows up to 5 buttons under the name field as the text is typed, leaving out names on the list, and a tap fills name, unit and category (unknown ones left at the default); raise the `/health` budget from 15 to 16 — files: `src/lib/food.ts`, `app/health/page.tsx`, the Shopping client in `app/health/` (change), `tests/query-count.test.ts` (change); tests: `tests/food.test.ts` (two users; the read's order and limit), `tests/e2e/health.spec.ts` (change)
6. [ ] One Goals dialog: "Edit goals" gets the water and steps goal fields and `updateTargetsAction` takes all six (each still checked against the value the screen showed); `setWaterAction` and `updateStepsAction`, `updateDailyWater` and `updateDailySteps` take today's value only and drop the goal part of `saveDayMetric`; the water and steps dialogs lose the goal field — files: `src/lib/food.ts`, `src/actions/food.ts`, `src/lib/validations/food.ts`, `app/health/food-client.tsx` (change); tests: `tests/food.test.ts`, `tests/authorization.test.ts` (runs; change only if the inputs it sends change), `tests/e2e/health.spec.ts` (change)

## Cleanup and docs
- `sevenDayAverage` goes when the trend replaces it: search `sevenDayAverage` and "7-day average" in `src/`, `app/`, `tests/` and the KB.
- The goal part of `saveDayMetric` and its schema fields go with step 6: search `goal` in `src/lib/validations/food.ts` and the water and steps callers.
- `docs/kb/domain.md`: the Food and health line gains the recent foods, copy yesterday, the History card and Shopping suggestions; the goals sentence follows D-085.
- `docs/kb/architecture.md`: the `getDailyMetricsHistory` window if the page names it, and the new reads if a section lists the page's reads.
- `docs/design/design-system.html`: only if the suggestion buttons or the goal line add a pattern it does not show.
- `docs/kb/status.md`: the roadmap line for this plan, the review's state.
- Delete this plan page when done (maintain-kb rule 4).

## Approval
Status: approved 2026-11-29
