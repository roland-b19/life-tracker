---
summary: Decisions on the Settings page (data export, signed-in devices, the settings left out), from the 2026 feature review on, with their reasons and rejected alternatives.
covers:
  - app/settings/
  - src/server/sessions.ts
last_verified: 2026-11-30
---

# Decisions: settings

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it.

## D-087: Settings exports the user's data (2026-11-29)
- **Why:** Strong, Hevy, MyFitnessPal and Daylio export to CSV, and the owner plans to clear past data when the app is finished (status, Open questions), so a copy they can read matters; the weekly backup is encrypted and made for a restore, not for reading. An "Export" card on Settings downloads "All data (JSON)" (23 tables, `{ exportedAt, tables }`, the shared default exercises included because sets, routines and plate weights point at them) or one CSV per area: meals, weight, water and steps, gym sets, tasks with their ticks, shopping, wishlist. Secrets and device data stay out: `users`, `user_sessions`, `push_subscriptions` and `claude_connections`; a test fails when a new schema table is neither exported nor on that list. The CSVs start with a UTF-8 byte order mark (added by the route) so Excel reads diacritics, use CRLF lines, quote text with commas, quotes or newlines, and prefix `'` to text starting with `=`, `+`, `-`, `@`, tab or CR so a spreadsheet never runs it as a formula (numbers and numeric text such as "-3.2" untouched); the guard changes the exported text ("-5%" becomes "'-5%" in the CSV, the header row included), while the JSON keeps exact values. An unknown or missing file is a 400. The download is a signed-in `GET` route with the same session check as every action, `Cache-Control: no-store`, and only the caller's rows. A download changes nothing, so there is nothing to undo. The file goes to the user's device, never to an AI provider (D-086).
- **Rejected:** one ZIP with every file (a new dependency); JSON only (not readable in a spreadsheet); CSV only (loses the links between rows, such as a set's workout); an import (no other app's format to match).
- **Status:** active; built 2026-11-30.

## D-088: Settings lists the signed-in devices (2026-11-29)
- **Why:** A session on live lasts 180 days and each device has its own row (D-041), but nothing shows them, so a lost phone stays signed in. A "Devices" card lists each live session: a device name ("iPhone · Safari") read from the browser at sign-in, when it was signed in and when last used; the current one is marked "This device" and has no button (Sign out in the menu ends it). Each other row has Sign out, and the card has "Sign out everywhere else" (GitHub and Google show the same). Like every change (D-066), a sign-out has Undo: the toast re-inserts the deleted rows under their old ids for the same user, so those devices work again. A session from before this ships has no name and shows "Unknown device". The server keeps no copy of what it deleted: Undo sends the rows back, and the server takes them only for the caller, under free ids, with dates a real session could have (last use not in the future, not before the sign-in, within the lifetime), all or nothing. A signed-in user could so revive one of their own old tokens, which gains them nothing they do not already have. A sign-out takes at most 100 devices at once. The name is a best guess from the user agent: an iPad from iPadOS 13 on reads as a Mac, and Opera or Brave as Chrome.
- **Rejected:** rows without a device name (they differ only by date, so the owner cannot tell which phone is which); no card (the lost-phone case stays open); a sign-out with no Undo (breaks the one-Undo rule; the restore re-inserts only rows the same user just deleted).
- **Status:** active; built 2026-11-30 (PR #204; migration 0037 ran on live).

## D-089: Settings has no time zone, unit, import or data-clear setting (2026-11-29)
- **Why:** The owner chose the recommendation: the app keeps one calendar (`APP_TZ`, Europe/Bucharest) and kilograms, because a time zone choice would change "today" on every page and the only user lives there; there is no other app's data to import; clearing past data is a manual step the owner runs (status, Open questions), not a button, because it cannot be undone. Reminder settings are left to the app-wide review.
- **Rejected:** a time zone setting; kg or lb; an import; a "clear data before" button.
- **Status:** active.
