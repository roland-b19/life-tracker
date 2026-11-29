import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { userSessions } from "@/db/schema";

/*
 * One row per signed-in device (D-041): the JWT carries the row's id (`sid`), so signing out deletes only this device's
 * row, and a token whose row is gone stops working. The session check moves `last_seen_at` at most once a day, so a row
 * in use is never more than a day behind; sign-in prunes rows unseen for longer than the token's max age plus that day.
 */

// Azure: 4 hours. Free variant (GitHub): 180 days for one personal user. The one place the token's lifetime is set.
export const sessionMaxAge = process.env.AUTH_PROVIDER === "github" ? 180 * 24 * 60 * 60 : 4 * 60 * 60;

// A token's ids reach SQL only as uuids: anything else cannot name a row (and would make Postgres throw).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Starts this device's session at sign-in, after pruning rows no live token can still name; returns the row's id. */
export async function startSession(userId: string, maxAgeSeconds: number, device: string | null = null): Promise<string> {
  await db
    .delete(userSessions)
    .where(lt(userSessions.lastSeenAt, sql`now() - make_interval(secs => ${maxAgeSeconds}) - interval '1 day'`));
  const [row] = await db.insert(userSessions).values({ userId, device }).returning({ id: userSessions.id });
  return row.id;
}

/** Ends one device's session: the row must be this user's too. */
export async function endSession(sid: string, userId: string) {
  if (!UUID.test(sid) || !UUID.test(userId)) return;
  await db.delete(userSessions).where(and(eq(userSessions.id, sid), eq(userSessions.userId, userId)));
}

/**
 * Whether the token's session row still exists for its user, in one query. A row last seen more than a day ago moves
 * `last_seen_at` to now in the same statement, so a token in daily use outlives its row's `created_at`.
 */
export async function isSessionLive(sid: string, userId: string): Promise<boolean> {
  if (!UUID.test(sid) || !UUID.test(userId)) return false;
  const { rows } = await db.execute(sql`
    with touched as (
      update user_sessions set last_seen_at = now()
      where id = ${sid} and user_id = ${userId} and last_seen_at < now() - interval '1 day'
      returning id
    )
    select 1 as live from user_sessions where id = ${sid} and user_id = ${userId}`);
  return rows.length > 0;
}

/** The user's live sessions, the one used last first. */
export async function listSessions(userId: string) {
  if (!UUID.test(userId)) return [];
  return db
    .select({ id: userSessions.id, device: userSessions.device, createdAt: userSessions.createdAt, lastSeenAt: userSessions.lastSeenAt })
    .from(userSessions)
    .where(eq(userSessions.userId, userId))
    .orderBy(desc(userSessions.lastSeenAt));
}

export type EndedSession = Awaited<ReturnType<typeof listSessions>>[number];

/** Ends these sessions of this user (never another user's) and answers the rows it deleted. */
export async function endSessions(userId: string, ids: string[]): Promise<EndedSession[]> {
  const named = ids.filter((id) => UUID.test(id));
  if (!UUID.test(userId) || named.length === 0) return [];
  return db
    .delete(userSessions)
    .where(and(eq(userSessions.userId, userId), inArray(userSessions.id, named)))
    .returning({ id: userSessions.id, device: userSessions.device, createdAt: userSessions.createdAt, lastSeenAt: userSessions.lastSeenAt });
}

/**
 * Undo of a sign-out: puts rows back under their old ids for this user, as they were. A row comes back only when its
 * id is free and its dates are plausible: last use not in the future, not before the sign-in, and no older than the
 * token's max age plus the day the check may lag behind (the same line sign-in prunes at). Answers false, storing
 * nothing, when any row fails.
 */
export async function restoreSessions(userId: string, rows: EndedSession[]): Promise<boolean> {
  if (!UUID.test(userId) || rows.length === 0 || rows.some((r) => !UUID.test(r.id))) return false;
  const now = Date.now();
  const oldest = now - (sessionMaxAge + 24 * 60 * 60) * 1000;
  if (rows.some((r) => r.lastSeenAt.getTime() > now || r.lastSeenAt < r.createdAt || r.lastSeenAt.getTime() < oldest)) return false;
  return db.transaction(async (tx) => {
    const back = await tx
      .insert(userSessions)
      .values(rows.map((r) => ({ id: r.id, userId, device: r.device, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt })))
      .onConflictDoNothing()
      .returning({ id: userSessions.id });
    if (back.length === rows.length) return true;
    tx.rollback();
    return false;
  }).catch(() => false);
}
