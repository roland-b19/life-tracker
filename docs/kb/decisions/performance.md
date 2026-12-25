---
summary: Decisions on performance (the muscle map's model and loading, the Gym history payload, the refresh cadence, zod out of client JavaScript, one shared database connection, the history query), with their reasons and rejected alternatives.
last_verified: 2026-12-25
---

# Decisions: performance

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it.

## D-061: The muscle map gets a lighter model and starts only when it is needed (2026-11-29)
- **Why:** Measured on a production build with a real GPU and CPU throttled 4x (a mid-range phone): the map blocked the main thread 271 ms on the first Gym visit and 211 ms on every later visit; the model is 5.6 MB (4.4 MB gzip), 177 meshes with 177 materials, ~300K triangles, float32. Chosen by the owner: simplify the geometry to about 50K triangles and quantize it (`KHR_mesh_quantization`, which three's `GLTFLoader` reads with no decoder), one material per muscle group instead of one per mesh, start the setup only when the card nears the viewport, and keep the renderer and scene alive between visits in the tab. The mesh names stay (`MESH_GROUP` keys on them). A changed model takes a new file name, since `/models/*` is served `immutable` for a year (`next.config.ts`).
- **Rejected:** lazy start only (the 200+ ms task stays on every visit); Draco or Meshopt compression (their decoders are WebAssembly, so the CSP would need `wasm-unsafe-eval`).
- **Status:** active

## D-062: The model is reworked with the glTF-Transform CLI through npx, not a dependency (2026-11-29)
- **Why:** The owner's pick. One run at dev time on the Mac, with the CLI version pinned in the command; the command is written down next to the model's attribution (`docs/licenses/muscles-model.md`), so the next change to the model can repeat it. Nothing lands in `package.json`.
- **Rejected:** Blender through its MCP server (manual steps no one can repeat from the repo, and a heavier tool for a mesh-level job).
- **Status:** active

## D-063: The Gym page sends its workout history in a compact form (2026-11-29)
- **Why:** The Gym page carried a year of history as nested objects (2984 sets, 1492 exercise entries, 233 sessions with two years of data): 314 KB of RSC payload on each load and on each minute refresh, against 6–31 KB on the other pages. The server now sends each exercise once (`{ id, name }`), sessions that point at them by index, and each set as a short array; the client rebuilds the same `HistoryEntry[]` once per payload, so every reader, the Progress charts (D-038) and every behaviour stay as they are, with no new loading state.
- **Rejected:** loading the history on demand (a loading state on screen, a new action with its authorization tests); sending less than a year (changes the Progress charts, D-038).
- **Status:** active

## D-064: The refresh and tab prefetch stay as D-034 has them (2026-11-29)
- **Why:** The owner's pick. Every refresh re-fetches the page on screen and the three prefetched tabs; the cost was mostly the Gym payload, which D-063 shrinks. The 60 s refresh is what keeps a second device current.
- **Rejected:** refreshing every 5 minutes (another device's change would take up to 5 minutes to show).
- **Status:** active

## D-065: Client code imports no value from the zod validation modules (2026-11-29)
- **Why:** Plain constants, messages and helpers that client components need (`visible`, `twoDecimals`, `GYM_LIMITS`, the `*_GONE` refusals and the gym form messages) sat in `src/lib/validations/*` next to the zod schemas, so every page shipped zod: 33.7 KB gzip of about 235 KB gzip initial JavaScript. They move to `src/lib/rules.ts`, the one zod-free home that already existed for this; the validation modules import them from there, with no re-exports. Two forms checked with a zod schema on the device (`sessionNote` in the workout notes, `mealAmounts` in the meal form) get a plain function in `rules.ts` that the schema calls too (`sessionNoteValue`; `mealAmountsProblem` for the form, with `mealAmountProblem` per field for the meal schema, so `mealAmounts` itself is gone), so the device and the server keep one rule, one set of words and one order. A client file may still `import type` from a validation module. `tests/static-rules.test.ts` fails on a value import from `@/lib/validations/` in a `"use client"` file.
- **Rejected:** leaving zod in the client bundle.
- **Status:** active

## D-095: Queries that run at the same time share one database connection and leave together (2026-12-25)
- **Why:** Live runs with `DB_POOL_MAX` 1-2, so a page's parallel loads queued behind one or two connections and paid a round trip each. `PipelinePool` (`src/server/db.ts`) sends them all at once on one connection with `pg`'s pipeline mode; each stays its own statement, and a transaction still takes a connection of its own. Measured on a production build with one connection and 20 ms of added network delay, together with D-096 and the split's three reads going out in one wave: `/gym` 293 to 93 ms, `/health` 415 to 115 ms, `/todos` 207 to 90 ms. With a database next door (1-2 ms) the gain is a few ms.
- **Limits:** queries on the shared connection run one after another in the database, so a slow one holds back those behind it. With one connection a transaction waits until the queries already on it are done (later ones line up behind it), and a plain `db` query awaited inside `db.transaction` would hang (it did before too): use `tx` there. Neon's pooler is PgBouncer in transaction mode, whose changelog and tests cover pipelined queries; on live the owner checked every page on 2026-12-25 and all loaded. If they ever fail, go back to a plain `new Pool` (only taking `pipeline: true` out would run a page's queries one by one). A connection the server closes fails every query on it at that moment, not just one. A connection lost while a transaction holds it fails that transaction only: the pool drops it at once, even when Drizzle never gives it back (a failed `begin`).
- **Rejected:** a larger pool on Vercel (every instance holds its own connections, and each new one costs several round trips to open); switching to `postgres.js` (a new driver for what `pg` already does).
- **Status:** active

## D-096: The workout history is read as one row per workout (2026-12-25)
- **Why:** A flame graph of `/gym` (468 workouts, 5,990 sets) put most of the server's time in parsing a row per set, each repeating its workout, and in working out the week of every set. The sets now arrive as one JSON array per workout, and `weekStart` remembers each date it worked out. `/gym` server CPU per view: 43 to 25 ms; what the page sends is unchanged (D-063).
- **Rejected:** caching the history between requests (per-instance memory that another device's change would make stale); rewriting the past-foods query (3.6 to 5 ms; two other forms measured the same, and a real gain needs an index and a migration).
- **Status:** active
