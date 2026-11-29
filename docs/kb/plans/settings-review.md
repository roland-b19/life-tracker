---
summary: Plan for the Settings review: an Export card (all data as JSON, one CSV per area) and a Devices card with per-device sign-out and Undo.
last_verified: 2026-11-30
---

# Plan: Settings review

## Goal
The owner cannot take a readable copy of their data before clearing past data, and cannot see or end the sessions of other devices (a lost phone stays signed in for up to 180 days). This adds an Export card and a Devices card to Settings (D-087, D-088).

## Scope
- In: an "Export" card with "All data (JSON)" and one CSV per area (meals, weight, water and steps, gym sets, tasks with their ticks, shopping, wishlist), served by one signed-in route (D-087); a "Devices" card listing live sessions with a device name, sign-in date and last use, "This device" marked, Sign out per other device, "Sign out everywhere else", and Undo (D-088); a nullable `user_sessions.device` column filled at sign-in.
- Out: no ZIP, no import, no time zone, unit or data-clear setting (D-089); no reminder settings (app-wide review); the Claude token, push subscriptions and sessions never in an export; no change to how Sign out in the menu works; no change to the session lifetime.

## Done criteria
- [ ] On `/settings` an "Export" card shows under Appearance, on desktop and on a phone, with "All data (JSON)" and the seven CSV links — checked by `tests/e2e/settings.spec.ts` ("the Export card…" test) and the `@a11y` scan
- [ ] The JSON holds every table the user owns, keyed by table, and no Claude token, push subscription or session; each CSV has a header row and one row per record, with dates as `YYYY-MM-DD` and text escaped (quotes, commas, newlines, and a leading `=`, `+`, `-` or `@` neutralised) — checked by `tests/export.test.ts`
- [ ] The route answers the owner's rows only, refuses an anonymous caller with 401 and a dead session with 401, and sends `Cache-Control: no-store` and `Content-Disposition: attachment` — checked by `tests/export.test.ts` (two users) and `tests/authorization.test.ts` (the route table lists `export/route.ts`)
- [ ] A sign-in stores a device name made from the browser's user agent ("iPhone · Safari", "Mac · Chrome", and "Unknown device" when it cannot tell), at most 80 characters — checked by `tests/device-label.test.ts` and `tests/sessions.test.ts`
- [ ] The "Devices" card lists the user's live sessions, newest use first, the current one marked "This device" with no button — checked by `tests/e2e/settings.spec.ts` ("the Devices card…" test) and the `@a11y` scan
- [ ] Sign out on a row deletes that session, so its token stops working on the next request; "Sign out everywhere else" deletes every other session of the user and keeps this one; each shows the Undo toast, and Undo re-inserts exactly the deleted rows, which work again — checked by `tests/sessions.test.ts` and `tests/e2e/settings.spec.ts`
- [ ] The sign-out and restore actions allow the owner, deny another user (a row of another user is never deleted or re-inserted, a restore of an id that exists is refused, and so is a restored row whose last use is in the future, before its sign-in or past the session lifetime) and deny an anonymous caller — checked by `tests/authorization.test.ts` and `tests/actions-anonymous.test.ts`
- [ ] Migration 0037 adds the column and keeps every session row working — checked by `tests/migration-0037.test.ts`
- [ ] The checks on the KB conventions page pass

## Decisions
- D-087: export as JSON (everything) and one CSV per area, no secrets, a signed-in no-store route
- D-088: a Devices card with device names, per-device sign-out, sign out everywhere else, Undo by re-insert
- D-089: no time zone, unit, import or data-clear setting
- D-041 (a row per device, `src/server/auth.ts` alone reads the session), D-066 (Undo toast), D-010 (`{ success, error }`), D-086 (nothing to an AI provider)

## Steps
1. [x] Migration 0037 (additive; 0035 and 0036 are reserved by the Tasks and Gym plans, so take the next free number when building and rename the done criteria and tests to match): `alter table user_sessions add column device varchar(80)` (null); the Drizzle schema follows — files: `drizzle/0037_session_device.sql` (create), `drizzle/meta/*` (generated), `src/db/schema.ts` (change); tests: `tests/migration-0037.test.ts` (create: existing rows keep working, the column is null for them)
2. [x] Device name at sign-in: a pure `deviceLabel(userAgent)` in `src/lib/device-label.ts` (no dependency: iPhone, iPad, Mac, Android, Windows, Linux; Safari, Chrome, Firefox, Edge; else "Unknown device"); `startSession` takes the label and stores it; the `jwt` callback in `src/auth.ts` reads the `user-agent` header of the sign-in request through `next/headers` — if that header cannot be read there, stop and ask (the plan does not settle another source) — files: `src/lib/device-label.ts` (create), `src/server/sessions.ts`, `src/auth.ts` (change); tests: `tests/device-label.test.ts` (create), `tests/sessions.test.ts` (create; `tests/auth-guard.test.ts` keeps its session checks, with small edits for the `sid` answer; `tests/auth-github.test.ts` now mocks `next/headers`)
3. [x] Devices: `listSessions(userId)`, `endSessions(userId, ids)` (answers the deleted rows) and `restoreSessions(userId, rows)` (re-inserts under the old ids for this user only; refuses an id that exists; takes only the id, device, `createdAt` and `lastSeenAt` of each row, and refuses a row whose `lastSeenAt` is in the future, before its `createdAt`, or older than the session lifetime, so Undo brings a session back only as it was) in `src/server/sessions.ts`; `currentUser()` in `src/server/auth.ts` also answers the session id so the page can mark "This device"; actions `signOutDevicesAction(ids)` (never the current session) and `restoreDevicesAction(rows)` in a new `src/actions/sessions.ts`, answering `{ success, error }`; `app/settings/page.tsx` loads the list; a "Devices" card in `app/settings/settings-client.tsx` (or `app/settings/devices-card.tsx`) with the row's Sign out (`RowActions`-style delete), "Sign out everywhere else" in the card header, and the Undo toast — files: `src/server/sessions.ts`, `src/server/auth.ts`, `src/actions/sessions.ts` (create), `app/settings/page.tsx`, `app/settings/settings-client.tsx` (change); tests: `tests/sessions.test.ts`, `tests/authorization.test.ts` (change), `tests/actions-anonymous.test.ts` (runs; it globs the new file), `tests/pages-auth.test.ts` (change: a `sid` in its assertions and a `listSessions` mock), `tests/e2e/settings.spec.ts` (change)
4. [ ] Export: `src/lib/export.ts` builds the JSON (every user-owned table, the Claude token, push subscriptions and sessions left out) and the seven CSVs (one pure `toCsv(rows, columns)` with escaping); `app/api/export/route.ts` `GET ?file=all|meals|weight|metrics|gym|tasks|shopping|wishlist` calls `requireUser()` (401 on a refusal), answers the file with `Content-Disposition: attachment; filename="life-tracker-<file>-<today>.<ext>"` and `Cache-Control: no-store`; add the route to the table in `tests/authorization.test.ts`; an "Export" card under Appearance with plain download links — files: `src/lib/export.ts` (create), `app/api/export/route.ts` (create), `app/settings/settings-client.tsx` (change), `tests/authorization.test.ts` (change); tests: `tests/export.test.ts` (create: two users, the tables left out, CSV escaping, 401 when signed out), `tests/e2e/settings.spec.ts` (change: a download starts and its file name)

## Cleanup and docs
- Nothing is made unused; `startSession`'s callers are only `src/auth.ts` and the tests: search `startSession(`.
- `docs/kb/domain.md`: the Settings line gains Export and Devices.
- `docs/kb/architecture.md`: the auth section (the device name, the sign-out of other devices and its Undo), the Data model line for `user_sessions.device`, and the guards line (the authorization test lists the export route, which is not public).
- `docs/kb/conventions.md`: only if the CSV escaping becomes the one way to write a CSV.
- `docs/design/design-system.html`: only if a download link needs a look it does not show.
- `docs/kb/status.md`: the roadmap line for this plan, the review's state.
- Delete this plan page when done (maintain-kb rule 4).

## Data migration
- Step 1 adds a nullable column: the deployed code ignores it, so it keeps working before the merge. The owner runs `npm run db:migrate` on live from their Mac before merging (CLAUDE.md, Live deploy).
- Tested on a copy by `tests/migration-0037.test.ts` on the per-worktree test database (D-018).
- To go back: the old code ignores the column; `alter table user_sessions drop column device;` is a manual step only if the feature is abandoned.

## Risks and spikes
- The NextAuth v4 `jwt` callback may not see the sign-in request's headers — settled by step 2 (stop and ask if not).

## Approval
Status: approved 2026-11-29
