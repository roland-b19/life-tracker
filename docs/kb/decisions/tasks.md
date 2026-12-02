---
summary: Decisions on the Tasks page (/todos) and what it shows, from the 2026 feature review on, with their reasons and rejected alternatives.
last_verified: 2026-11-29
---

# Decisions: tasks

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it. Earlier Tasks decisions (D-012, D-036) are on the [general](general.md) page, the tick history (D-052) on [data storage](data-storage.md).

## D-074: A History card charts the Daily list's percent done per day (2026-11-29)
- **Why:** The owner's own proposal in the feature review: see the progress of the last days, like the charts on the other pages. One card "History" on the Daily tab only (Personal and Business, for the space on screen; not on Today), placed between the tasks card and the categories card (on a phone and on desktop, the same order). It draws the existing `TrendChart` / `LineChart` with the periods 7D, 30D and 90D (30D first) and the period's average under it ("Average over 30 days: 78%"). Each day's value is the percent of that day's Daily tasks ticked: the Progress ring of that day. Past days come from a frozen per-day row (D-075); today's point is the ring on screen. A day with no row after the first row is 0% when the last row before it had tasks, a gap when it had none; days before the first row are gaps; the average counts the days with a value. History starts on the day it ships: nothing is rebuilt from older ticks (the owner will clear all past data once the app is finished).
- **Rejected:** a streak and a 5-week calendar per task (the owner wants one chart for the list, not per task); weekday repeats and planning for tomorrow (the owner keeps D-036); the count of tasks done instead of a percent (3 of 3 and 3 of 10 would look alike); Daily and Today added together (one-off tasks stay on the list until done, which skews the percent); 180D and 365D (no data yet for a year); a chart on Today; rebuilding past days in the migration.
- **Status:** active. Built 2026-11-29 (the shared `TrendChart` is in `app/components/trend-chart.tsx`; its optional `line` shows the average; its `gaps` leaves a day with no value empty and draws a lone day as a dot, instead of joining across empty days or drawing one value across the plot).
