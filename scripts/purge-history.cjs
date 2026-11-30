/* eslint-disable @typescript-eslint/no-require-imports */
// Clears the history out of a database so it starts on a chosen day (D-091): every account but the ones you keep goes with
// all its data, and the kept accounts lose only dated history before the day. Their living lists stay (wishlist, open
// and daily tasks, the live shopping list, categories, units, recipes, routines, custom exercises, plate weights, targets),
// and so do their sessions, push subscriptions and Claude connection. The shared exercises (no owner) are never touched.
// An unfinished (open) workout dated before the day goes like any history; one dated on or after the day stays.
// Reads only DATABASE_URL_MIGRATE (the owner URL), never the app's DATABASE_URL.
// Run it by hand, never from code or CI. It CANNOT BE UNDONE except from a backup: run scripts/backup-now.sh first,
// then this with --dry-run, then again with --yes instead of --dry-run (a real run without --yes is refused).
// Usage (the first run, without --keep, only lists the accounts so you can pick the ids; nothing changes):
//   read -rs "DATABASE_URL_MIGRATE?Neon owner URL (direct): " && export DATABASE_URL_MIGRATE && node scripts/purge-history.cjs --before 2026-11-30; unset DATABASE_URL_MIGRATE
//   read -rs "DATABASE_URL_MIGRATE?Neon owner URL (direct): " && export DATABASE_URL_MIGRATE && node scripts/purge-history.cjs --before 2026-11-30 --keep <id>,<id> --dry-run; unset DATABASE_URL_MIGRATE
//   read -rs "DATABASE_URL_MIGRATE?Neon owner URL (direct): " && export DATABASE_URL_MIGRATE && node scripts/purge-history.cjs --before 2026-11-30 --keep <id>,<id> --yes; unset DATABASE_URL_MIGRATE
// --before YYYY-MM-DD  the first day to keep (required; not after today in the app's time zone). A `date` column goes when it
//                      is before that day, a timestamp column when it is before 00:00 Europe/Bucharest of that day.
// --keep <id>,<id>     the user ids to keep (see the list the first run prints).
// --dry-run            does all the work, prints the counts, then rolls back.
// --yes                needed for the real run (no --dry-run): commits.
// Everything runs in one transaction. A table the script does not know (a new one) fails tests/purge-history.test.ts until it
// is listed below as purged or kept on purpose.
const { Client } = require("pg");

// The app's time zone, as APP_TZ in src/lib/format-date.ts.
const APP_TZ = "Europe/Bucharest";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Tables that lose rows. workout_sets and workout_session_changes go with their session (composite foreign key, never by created_at).
const PURGED_TABLES = [
  "workout_sessions",
  "workout_sets",
  "workout_session_changes",
  "todo_completions",
  "todo_day_stats",
  "todos",
  "weight_entries",
  "daily_metrics",
  "meals",
  "deload_weeks",
  "shopping_items",
];
// Kept on purpose for the accounts that stay. They lose rows only with an account that goes (cascade). Never delete from
// `exercises`: it cascades to sets, routine rows and plate weights, and its shared rows (no owner) belong to every account.
const KEPT_TABLES = [
  "user_sessions",
  "push_subscriptions",
  "claude_connections",
  "nutrition_targets",
  "wishlist_items",
  "shopping_categories",
  "shopping_units",
  "item_categories",
  "recipes",
  "recipe_ingredients",
  "exercises",
  "exercise_plate_weights",
  "workout_splits",
  "workout_split_days",
  "workout_split_day_exercises",
];
const ALL_TABLES = ["users", ...PURGED_TABLES, ...KEPT_TABLES];

/** The app's calendar day now, as YYYY-MM-DD. */
function todayInAppZone() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: APP_TZ }).format(new Date());
}

function checkBefore(before) {
  if (typeof before !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(before) || new Date(`${before}T00:00:00Z`).toISOString().slice(0, 10) !== before) {
    throw new Error("--before needs a real date as YYYY-MM-DD.");
  }
  const today = todayInAppZone();
  if (before > today) throw new Error(`--before ${before} is after today (${today}, ${APP_TZ}): refusing to delete today's data.`);
}

/** The accounts, oldest first, each with the number of dated history rows the purge looks at. */
async function listUsers(client) {
  const { rows } = await client.query(
    `SELECT u.id, u.issuer, u.subject, u.created_at,
       (SELECT count(*) FROM weight_entries WHERE user_id = u.id)
       + (SELECT count(*) FROM daily_metrics WHERE user_id = u.id)
       + (SELECT count(*) FROM meals WHERE user_id = u.id)
       + (SELECT count(*) FROM workout_sessions WHERE user_id = u.id)
       + (SELECT count(*) FROM todo_completions WHERE user_id = u.id)
       + (SELECT count(*) FROM todo_day_stats WHERE user_id = u.id)
       + (SELECT count(*) FROM deload_weeks WHERE user_id = u.id)
       + (SELECT count(*) FROM shopping_items WHERE user_id = u.id AND is_history) AS dated_rows
     FROM users u ORDER BY u.created_at, u.id`,
  );
  return rows.map((row) => ({ ...row, dated_rows: Number(row.dated_rows) }));
}

async function countAll(client) {
  const counts = {};
  for (const table of ALL_TABLES) counts[table] = (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  return counts;
}

/**
 * Deletes, in one transaction, every user not in `keep` and, for the kept users, the dated history before `before`
 * (YYYY-MM-DD). With `dryRun` it does the same work and rolls back. Returns the rows removed per table (cascades included,
 * counted as the table's count before minus after) and the rows left.
 */
async function purgeHistory(client, { before, keep, dryRun = false }) {
  checkBefore(before);
  const ids = [...new Set((Array.isArray(keep) ? keep : []).map((id) => String(id).trim().toLowerCase()))];
  if (ids.length === 0) throw new Error("--keep needs at least one user id: refusing to delete every account.");
  const bad = ids.filter((id) => !UUID.test(id));
  if (bad.length > 0) throw new Error(`Not a user id: ${bad.join(", ")}`);

  await client.query("BEGIN");
  try {
    const { rows: found } = await client.query("SELECT id FROM users WHERE id = ANY($1::uuid[])", [ids]);
    const missing = ids.filter((id) => !found.some((row) => row.id === id));
    if (missing.length > 0) throw new Error(`No such user in this database: ${missing.join(", ")}`);

    const countsBefore = await countAll(client);
    // 1. Every other account, with everything of theirs (every table reaches users through ON DELETE CASCADE).
    await client.query("DELETE FROM users WHERE id <> ALL($1::uuid[])", [ids]);

    // 2. Only the kept accounts are left. Dated history before the day; a timestamp is compared at 00:00 in the app's time zone.
    const cutoff = "(($1::date)::timestamp AT TIME ZONE '" + APP_TZ + "')";
    // Sessions by their day; their sets and changes follow by the composite foreign key. An unfinished (open) workout dated
    // before the day goes like any history; one dated on or after the day stays.
    await client.query("DELETE FROM workout_sessions WHERE date < $1::date", [before]);
    // Ticks and frozen day counts before the day. This runs BEFORE any todo is deleted, because deleting a todo cascades
    // all its ticks, today's included.
    await client.query("DELETE FROM todo_completions WHERE day < $1::date", [before]);
    await client.query("DELETE FROM todo_day_stats WHERE day < $1::date", [before]);
    // Tasks: a one-off task finished before the day, or a daily task deleted before the day (D-075). Open one-offs and
    // live daily tasks stay, whenever they were created.
    await client.query(
      `DELETE FROM todos
       WHERE (NOT is_recurring AND is_completed AND (completed_at < ${cutoff} OR (completed_at IS NULL AND due_date < $1::date)))
          OR (deleted_on IS NOT NULL AND deleted_on < $1::date)`,
      [before],
    );
    await client.query("DELETE FROM weight_entries WHERE date < $1::date", [before]);
    await client.query("DELETE FROM daily_metrics WHERE date < $1::date", [before]);
    await client.query("DELETE FROM meals WHERE date < $1::date", [before]);
    // A deload week (its Sunday) only when the whole week ended before the day; the running week stays.
    await client.query("DELETE FROM deload_weeks WHERE week_start + 7 <= $1::date", [before]);
    // Shopping history only: the live list is never touched. A history row with no clear time falls back to its tick time, then its creation.
    await client.query(`DELETE FROM shopping_items WHERE is_history AND coalesce(cleared_at, checked_at, created_at) < ${cutoff}`, [before]);

    const countsAfter = await countAll(client);
    const removed = {};
    for (const table of ALL_TABLES) removed[table] = countsBefore[table] - countsAfter[table];
    await client.query(dryRun ? "ROLLBACK" : "COMMIT");
    return { before, dryRun, keep: ids, removed, remaining: countsAfter };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

function parseArgs(argv) {
  const out = { before: undefined, keep: undefined, dryRun: false, yes: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--yes") out.yes = true;
    else if (arg === "--before" || arg === "--keep") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
      if (arg === "--before") out.before = value;
      else out.keep = value.split(",").filter((id) => id.trim() !== "");
    } else throw new Error(`Unknown argument: ${arg}`); // a mistyped --dry-run must never turn into a real run
  }
  if (out.before === undefined) throw new Error("--before YYYY-MM-DD is required (the first day to keep).");
  checkBefore(out.before);
  if (out.keep !== undefined && !out.dryRun && !out.yes) {
    throw new Error("A real run needs --yes. Run it with --dry-run first, read the counts, then run it again with --yes instead of --dry-run.");
  }
  return out;
}

async function main(argv) {
  const options = parseArgs(argv);
  // Only the owner URL: a shell that exports the app's runtime DATABASE_URL must never be used by accident.
  const url = process.env.DATABASE_URL_MIGRATE || "";
  if (!url) throw new Error("Set DATABASE_URL_MIGRATE to the owner connection string.");
  // The host goes on screen before anything connects, so a wrong URL is seen before it is used.
  console.log(`target: ${new URL(url).hostname}`);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (options.keep === undefined) {
      console.log("accounts (pick the ids to keep, then run again with --keep <id>,<id>; nothing was changed):");
      for (const user of await listUsers(client)) {
        console.log(`  ${user.id}  ${user.issuer}  ${user.subject}  created ${new Date(user.created_at).toISOString()}  dated rows: ${user.dated_rows}`);
      }
      return;
    }
    console.log(
      options.dryRun
        ? `dry run: everything below is done and then rolled back (history before ${options.before} goes; keeping ${options.keep.length} account(s))`
        : `PURGE: history before ${options.before} goes for ${options.keep.length} kept account(s), every other account goes. This cannot be undone except from a backup (scripts/backup-now.sh first).`,
    );
    const result = await purgeHistory(client, { before: options.before, keep: options.keep, dryRun: options.dryRun });
    console.log(`rows ${options.dryRun ? "that would go" : "removed"} per table (cascades included), and what is left:`);
    for (const table of ALL_TABLES) {
      console.log(`  ${table.padEnd(28)} ${String(result.removed[table]).padStart(8)} ${options.dryRun ? "would go" : "removed"}  ${String(result.remaining[table]).padStart(8)} left`);
    }
    console.log(
      options.dryRun
        ? "dry run done: rolled back, nothing changed."
        : "committed. This cannot be undone except from a backup (scripts/backup-now.sh).",
    );
  } finally {
    await client.end();
  }
}

module.exports = { purgeHistory, listUsers, parseArgs, APP_TZ,PURGED_TABLES, KEPT_TABLES, ALL_TABLES };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
