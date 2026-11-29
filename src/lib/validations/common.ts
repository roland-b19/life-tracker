import { z } from "zod";

/** A real calendar day, "YYYY-MM-DD" (rejects 2026-13-45 and 2026-02-30, which a plain regex lets through). */
export const isoDate = z.iso.date("Invalid date format (YYYY-MM-DD)");

/** Any 8-4-4-4-12 hex id Postgres accepts for a uuid column; stops a malformed id from reaching the driver as a 500. */
export const uuid = z.guid("Invalid id");

/**
 * An add's own id, made on the device (`crypto.randomUUID()`) and optional (D-040). The insert uses it with
 * `on conflict do nothing` and answers success either way, so an add sent twice (a double tap, a retry after a lost
 * reply) is one row. Without it the database makes the id.
 */
export const newId = uuid.optional();


/** What a date or time after now answers (a weigh-in, a logged set, a task's or wish's time). */
export const FUTURE_DATE = "Date cannot be in the future";

/** What an edit that changes nothing answers (it sends only what changed, D-040). */
export const NOTHING_TO_SAVE = "Nothing to save";
