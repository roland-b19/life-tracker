---
summary: Decisions on the Health page (meals and recent foods, the weight trend, the History card, Shopping suggestions, goals, what the food assistant may receive), from the 2026 feature review on, with their reasons and rejected alternatives.
covers:
  - app/health/
  - src/lib/food.ts
  - src/lib/food-ai-chat.ts
last_verified: 2026-11-30
---

# Decisions: health

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it.

## D-081: A meal has an optional name, recent foods fill the meal form, yesterday's meals can be copied (2026-11-29)
- **Why:** On live the assistant is off, so every meal is numbers named "Meal" and nothing can be logged again quickly; every food app keeps recent foods (MyFitnessPal, Lose It!) and MyFitnessPal copies a past day's meals. (1) "Add meal" gets an optional Name field; left empty, the meal is still "Meal", so a quick numbers-only add stays. (2) The dialog lists the 10 latest distinct foods (by name, the latest macros of each, the newest first; meals named "Meal" left out), with a search field that looks through more of them; a tap fills the form (name and macros) so the portion can be changed, and Save adds it: one way to add a meal. Adding shows no toast (D-066: the row's Delete undoes it). (3) "Copy yesterday's meals" on today's meal list, shown when yesterday has meals, adds all of them to today in one write; one Undo removes them all. The copy is safe to retry (D-040): the page lists yesterday's meal ids (the first 100, `MAX_MEAL_IDS`, the cap of a copy and of a delete), the client makes a new id for each and keeps them until a success, and the server copies only those meals of the user's yesterday under the given ids, so a retry adds nothing and answers the meals already there. The copy button stays visible after a copy: a deliberate second tap copies again (new ids, undone by its own Undo); a fast double tap is swallowed (D-043). The meal delete action takes a list `{ mealIds }` (D-047), used by a row's Delete, the Undo of a log and the Undo of a copy; its cap is the same 100.
- **Rejected:** a required name (no quick add from numbers alone); a separate Recent card on Today (more page for the same list); a tap that adds the meal at once (a second way to add, and no chance to change the portion); saved foods or recipes with macros per portion (recent foods cover it; the unused `recipes` tables stay, since migrations are additive); a barcode scanner or a food database (an outside service and its licence); adaptive calorie targets (MacroFactor: a large build that needs steady logging).
- **Status:** active; built (PR pending).

## D-082: The weight card shows a smoothed trend (2026-11-29)
- **Why:** A daily weigh-in swings with water and salt; Libra, Happy Scale and MacroFactor show a smoothed trend. The trend is the Hacker's Diet moving average Libra uses: the first weigh-in starts it, then each day's trend = the day before's + 10% × (that day's weigh-in − the day before's trend); a day with no weigh-in keeps the trend. It runs over the weigh-ins the page loads (365 days), started by the oldest of them; as that start moves, the recent trend barely changes (each step keeps 90% of the trend before, so a start a year back weighs nothing), which is accepted. The chart draws the trend as a second line, in the text color, over the weigh-in points (`.line-path-second`); under today's number, "Trend · 82.4 kg" replaces "7-day average", with the trend's change over the selected period ("−1.2 kg in 30 days", formatted by `kgDelta` in `src/lib/number-format.ts`).
- **Rejected:** a plain 7-day moving average (jumpier, and it lags a real change as much); only the line on the chart; a goal weight with a projected date (no recommendation made; the owner can add it later).
- **Status:** active; built (PR pending).

## D-083: One History card on Today for calories, protein, water and steps (2026-11-29)
- **Why:** Water and steps show only a 7-day average and nutrition only today; Pedometer++ and Waterllama chart the days against the goal. One card, "History", with a switch Calories / Protein / Water / Steps (kept per device, D-041) and the periods 7D, 30D and 90D (30D selected), draws one value per day, a dashed line at the current goal (`.line-goal`, the secondary color; none on an empty chart), the period's average, and for water and steps "Goal met on N of M days". A day with nothing logged is a gap, not zero (a water or steps day at 0 too), and the average divides by the days with a value (as D-050's 7-day average); the average keeps today, as the Today cards' 7-day average does. "Goal met" counts today only once it reaches the goal: an unfinished today is not a miss. The card's data raised the page's props byte budget to 48,000 (and its query budget to 16, `tests/query-count.test.ts`). Goals are not stored per day, so the line and "goal met" use today's goal. Yesterday's point can still change, as its meals can (domain rules).
- **Rejected:** a chart in each of the four cards (four charts make Today long); storing each day's goal (a new table for a line).
- **Status:** active; built (PR pending).

## D-084: Shopping suggests items bought before (2026-11-29)
- **Why:** Every bought item is kept as history (D-053) and no screen uses it. While the name is typed, up to 5 buttons under the field show bought items (names: the page reads the latest 200, the latest first) whose name contains the text, the latest bought first, leaving out names already on the list; a tap fills the name, unit and category (a unit or category no longer in the user's lists is left as the form's default). Buttons, not a new dropdown, so the form uses patterns it already has.
- **Rejected:** a combobox list (a new pattern for the design system and its accessibility work).
- **Status:** active; built (PR pending).

## D-085: Every goal is set in Edit goals (2026-11-29)
- **Why:** Calories and macros were set in Edit goals, the water goal in the water dialog and the steps goal in the steps dialog: three places for one row (`nutrition_targets`, golden rule 1). Edit goals now holds all six; the water and steps dialogs edit only today's value: their card buttons read "Edit water" and "Edit steps", and the two actions take no goal. Edit goals' toast reads "Saved goals".
- **Rejected:** keeping the goals where they are.
- **Status:** active; built (PR pending).

## D-086: The food assistant may get food data only (2026-11-29)
- **Why:** The rule "no health data is ever sent to an AI provider" left open what counts as health data, and the assistant already sends the food data it needs. The owner settled it: the assistant may get the user's food data (the nutrition targets, the day's meals and totals, past foods) and never weight, water, steps or gym data; it runs only through a local `claude` CLI, and its flag stays off on Vercel and Azure.
- **Rejected:** sending nothing about food (the assistant could not avoid logging a meal twice or answer what is left today).
- **Status:** active. Worded in `CLAUDE.md` (Live deploy), `domain.md` and the conventions page.
