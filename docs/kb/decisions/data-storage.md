---
summary: Decisions on how data is stored, kept and kept apart per user (history, retention, backups, the default routine), with their reasons and rejected alternatives.
last_verified: 2026-11-29
---

# Decisions: data storage

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it.

## D-050: Nothing is deleted except by the user's own delete; a partial view limits only its read (2026-11-29)
- **Why:** The owner keeps everything for future long-term features (the data storage audit, 2026-11-29). A view that shows a window (the 7-day water and steps average, at most 365 days of weight, the chart periods) reads only that window and never deletes outside it, so the water and steps prune on every save (`pruneMetrics`, from c23e0cb) goes. The 7-day average still divides by the days that have a value, not by 7: a day with nothing logged is unknown, not zero. The weekly encrypted backup keeps each copy 90 days (about 13 copies), which the architecture page states; it stays as it is.
- **Rejected:** keeping the 7-day prune (it drops history the owner wants); dividing the average by 7 (an unlogged day would count as zero); a longer backup retention now (a separate change if wanted).
- **Status:** active

## D-051: A new account starts with an empty routine; the exercise catalog stays shared (2026-11-29)
- **Why:** The Upper / Lower 5-Day split is the owner's own routine, not a default for everyone. An account with no split gets one named "My routine" with seven rest days named "Rest" and no exercises; the user turns the days they train into training days. The 26 default exercises (`exercises.user_id` NULL) stay a catalog every user picks from; a user's other exercises are custom exercises only they see. Accounts that already have the old default keep it: only the user deletes their data. The Upper / Lower split moves out of the app into the dev seed and the test fixtures, one source for both.
- **Rejected:** resetting existing accounts with a script (deletes data the user did not delete, and is not an additive migration); seven empty training days named "Day 1" to "Day 7" (each would show an empty training card and a disabled Start); making the owner's custom exercises shared (a data migration that moves the owner's rows into everyone's catalog).
- **Status:** active. Amends D-014: the Gym spec seeds the Upper / Lower split for its user itself and still picks days by name.

## D-052: Every task tick is kept per day; a carried-over task keeps its first due date; a daily tick from another day is refused (2026-11-29)
- **Why:** A daily task is one row whose `completed_at` each tick overwrites, and a carried-over one-off task loses its due date, so no history survives. A tick now also records the day it counts for (`todo_completions`, one row per task and day; a repeat tick keeps the first tick's time; an untick removes that day's row of a repeating task and every row of a one-off, since it is the user's own change); the rows that existed before are backfilled from `completed_at`. A carry-over keeps the first due date in `original_due_date`. A delete answers the task's completion days and its Undo puts them back. A daily task's tick sends the day the page shows, and the server refuses it when that day is not today ("The day has changed. Reload the page."), so a page left open past midnight never ticks today for yesterday; a one-off keeps D-036's day of slack.
- **Rejected:** adding the history later (every day until then is lost); counting a stale tick for the day the page shows (the row's `completed_at` would read as done today).
- **Status:** active

## D-053: Shopping keeps every bought item; merges and conversions as before (2026-11-29)
- **Why:** Replaces D-042, whose "only the last clear stays" lost the bought history. Kept from D-042: two rows on the list never share a name and unit; restoring, renaming or deleting a unit merges into the existing row, which takes the new category ("Merged with existing item"); a merge converts g and kg, ml and l, and refuses other unit pairs with a message; Undo of a tick puts the row back in its old place; units read in lower case; deleting every category leaves none. New: Clear bought marks its rows as history (`shopping_items.is_history`), and they stay for good; the next Clear bought still deletes only the rows taken off the list that are not history (a deleted or merged item, which Undo could bring back until then). A history row is never changed again: renames, deletes and unit moves (and their g/kg, ml/l conversions) touch only rows that are not history, which also keeps their Undo under the 5000-row cap. Undo of the last clear still brings its rows back (only the last clear's: D-069), and adds their category and unit to the user's lists if a rename took them away meanwhile. The cleared rows that existed before are backfilled as history when they were bought.
- **Rejected:** keeping only the last clear (D-042: loses history); renaming history rows with the list (rewrites what was bought, rounds converted amounts and grows every Undo past the cap over the years).
- **Status:** active

## D-054: A gym set keeps the kg it was logged with; the server sets the workout's day (2026-11-29)
- **Why:** A plate set stores a plate count, and its kg came from the exercise's current "1 plate = X kg" (D-038), so changing that value rewrote past sets. Each plate set now stores the plate's kg when it is logged (`workout_sets.plate_kg`, empty when none is set yet); the existing plate sets are backfilled with the current value, so what the owner sees today stays; a set with no stored value still uses the current one, so a plate weight set for the first time still applies to sets logged before it. Start takes today's date from the server (`APP_TZ`), not from the page; Undo of a deleted workout keeps the workout's own date (D-039's one workout per day is unchanged). Deleting a custom exercise answers its plate weight, and its Undo puts it back; Undo of one deleted set sends the set's own plate kg, so it returns at the kg it had.
- **Rejected:** keeping the retroactive plate value (the history changes with today's machine); the page's date with a day of slack (a wrong device clock files the workout on the wrong day).
- **Status:** active. Amends D-038 (plate kg) and D-039 (the day).

## D-055: Data stays with its user also where nothing leaks today (2026-11-29)
- **Why:** The audit found every action takes the user from the session and every query filters by user; two gaps stay latent while only the owner can sign in (`OWNER_ALLOWLIST`). The Claude token is encrypted with the user's id as associated data (format `v2`), so a stored or Undo copy decrypts only for that user; a `v1` row is read the old way and written back as `v2`, and Undo accepts only `v2`. A push endpoint belongs to the last user who turned reminders on in that browser: saving it is one upsert on the endpoint, which takes the row over whoever's it was, and a unique index on `push_subscriptions.endpoint` holds it. Every update and delete names the user in its own WHERE, not only in the select before it. A child row's user is also checked by the database (D-068), and the stored endpoint is limited to browser push services (D-070).
- **Rejected:** leaving both gaps until a second user is allowed (easy to forget then); keeping two users on one endpoint (the second user's browser gets the first one's task titles).
- **Status:** active

## D-068: A child row's user must be its parent's user, enforced by the database (2026-11-29)
- **Why:** `todo_completions`, `workout_sets` and `workout_split_days` keep a `user_id` next to their parent's id, and nothing but app code made the two agree (the accepted risk "todo_completions.user_id has no composite foreign key" of PR #195). Migration 0034 gives `todos`, `workout_sessions` and `workout_splits` a `UNIQUE (id, user_id)` and replaces each child's single-column parent foreign key with a composite one `(parent_id, user_id)`, `ON DELETE CASCADE`; the `user_id -> users` key stays. The owner chose all three tables for one rule. The rule for the future: every new child table that keeps a `user_id` next to a user-owned parent uses this composite key, named `<table>_<parent>_owner_fk` (conventions, Migrations).
- **Rejected:** only `todo_completions` (three tables with the same gap, and two rules for one job).
- **Status:** active. Not additive: it drops three constraints and adds stricter ones. Old code keeps working with it, because every write already names the parent's user; it fails inside its transaction, changing nothing, if a live child row's user differs from its parent's. Tracked in the status page until it has run on live.

## D-069: Undo of a Shopping clear restores only the last clear (2026-11-29)
- **Why:** `restoreShoppingItems` accepted any history id of the user, so a stale Undo could bring back an older clear (PR #195's accepted risk). History rows now come back only when their `clearedAt` is the newest among the user's history rows; any other id is skipped like a missing id ("Item not found."). Once the last clear is undone, the clear before it is the newest.
- **Rejected:** keeping any history id restorable (bypasses D-053's "a history row is never changed again").
- **Status:** active. Amends D-053.

## D-070: A push endpoint must be on a browser push service's host (2026-11-29)
- **Why:** The server sends a request to every stored endpoint, so accepting any https host let a signed-in user make the server call arbitrary addresses. The schema (`src/lib/validations/todos.ts`) accepts only https, at most 500 characters, and the host `fcm.googleapis.com` exactly or ending in `.notify.windows.com`, `.push.services.mozilla.com` or `.push.apple.com`; the refusal says "Reminders are not available in this browser". A new push service needs its host added there. The host check runs when a subscription is saved; the worker (`worker/lib.mjs`) sends to every stored endpoint, and delete takes any https endpoint (at most 500 characters), so an owner can always remove an older row whose host is off the list.
- **Rejected:** any https host (the server-side request forgery above); a blocklist of private addresses (misses DNS tricks and new ranges).
- **Status:** active. Amends D-055.
