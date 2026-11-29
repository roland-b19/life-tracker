import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { userSessions } from "@/db/schema";
import { endSessions, listSessions, restoreSessions, sessionMaxAge, startSession } from "@/server/sessions";
import { seedUser } from "./auth";

const HOUR = 60 * 60 * 1000;
const rowsOf = (userId: string) => db.select().from(userSessions).where(eq(userSessions.userId, userId));
const setDates = (id: string, created: string, seen: string) =>
  db.execute(sql`update user_sessions set created_at = now() - ${created}::interval, last_seen_at = now() - ${seen}::interval where id = ${id}`);

let userId = "";
beforeAll(async () => {
  userId = await seedUser();
});

describe("startSession stores the device", () => {
  it("keeps the device name, and null when none is given", async () => {
    const named = await startSession(userId, sessionMaxAge, "iPhone · Safari");
    const unnamed = await startSession(userId, sessionMaxAge);
    const rows = await rowsOf(userId);
    expect(rows.find((r) => r.id === named)?.device).toBe("iPhone · Safari");
    expect(rows.find((r) => r.id === unnamed)?.device).toBeNull();
  });

  it("refuses a name past 80 characters at the database", async () => {
    await expect(startSession(userId, sessionMaxAge, "x".repeat(81))).rejects.toThrow();
  });
});

describe("listSessions, endSessions and restoreSessions", () => {
  it("lists the user's own sessions, the one used last first", async () => {
    const user = await seedUser();
    const old = await startSession(user, sessionMaxAge, "Mac · Chrome");
    const recent = await startSession(user, sessionMaxAge, "iPhone · Safari");
    await startSession(await seedUser(), sessionMaxAge, "Someone else's");
    await setDates(old, "3 days", "2 hours"); // after the sign-ins above: each one prunes rows unseen for over a day
    expect((await listSessions(user)).map((r) => [r.id, r.device])).toEqual([
      [recent, "iPhone · Safari"],
      [old, "Mac · Chrome"],
    ]);
  });

  it("ends only the named sessions of that user and answers the deleted rows", async () => {
    const user = await seedUser();
    const other = await seedUser();
    const a = await startSession(user, sessionMaxAge, "A");
    const b = await startSession(user, sessionMaxAge, "B");
    const theirs = await startSession(other, sessionMaxAge, "Theirs");
    const ended = await endSessions(user, [a, theirs, "not-a-uuid"]);
    expect(ended.map((r) => r.id)).toEqual([a]);
    expect((await rowsOf(user)).map((r) => r.id)).toEqual([b]);
    expect((await rowsOf(other)).map((r) => r.id)).toEqual([theirs]);
    expect(await endSessions(user, [])).toEqual([]);
  });

  it("restores exactly the deleted rows under their old ids", async () => {
    const user = await seedUser();
    const a = await startSession(user, sessionMaxAge, "A");
    const b = await startSession(user, sessionMaxAge, null);
    await setDates(a, "40 days", "3 hours");
    const before = (await rowsOf(user)).sort((x, y) => x.id.localeCompare(y.id));
    const ended = await endSessions(user, [a, b]);
    expect(await rowsOf(user)).toEqual([]);
    expect(await restoreSessions(user, ended)).toBe(true);
    expect((await rowsOf(user)).sort((x, y) => x.id.localeCompare(y.id))).toEqual(before);
  });

  it("refuses a restore of an id that exists, and stores none of the rows when one fails", async () => {
    const user = await seedUser();
    const live = await startSession(user, sessionMaxAge, "Live");
    const gone = await startSession(user, sessionMaxAge, "Gone");
    const [goneRow] = await endSessions(user, [gone]);
    const [liveRow] = await listSessions(user);
    expect(liveRow.id).toBe(live);
    expect(await restoreSessions(user, [goneRow, liveRow])).toBe(false);
    expect((await rowsOf(user)).map((r) => r.id)).toEqual([live]);
  });

  it("refuses another user's restore of an id that exists, and a restore under another user's id for itself", async () => {
    const user = await seedUser();
    const other = await seedUser();
    const sid = await startSession(user, sessionMaxAge, "Mine");
    const [row] = await listSessions(user);
    expect(await restoreSessions(other, [row])).toBe(false); // the id exists
    await endSessions(user, [sid]);
    expect(await restoreSessions(other, [row])).toBe(true); // a row is only ever stored under the caller
    expect((await rowsOf(user))).toEqual([]);
    expect((await rowsOf(other)).map((r) => r.id)).toEqual([sid]);
  });

  it("refuses a row from the future, one that was used before it was signed in, and one older than the lifetime", async () => {
    const user = await seedUser();
    const now = Date.now();
    const base = { id: randomUUID(), device: "X", createdAt: new Date(now - 2 * HOUR), lastSeenAt: new Date(now - HOUR) };
    expect(await restoreSessions(user, [{ ...base, lastSeenAt: new Date(now + 60_000) }])).toBe(false);
    expect(await restoreSessions(user, [{ ...base, lastSeenAt: new Date(now - 3 * HOUR) }])).toBe(false);
    const stale = new Date(now - sessionMaxAge * 1000 - 25 * HOUR);
    expect(await restoreSessions(user, [{ ...base, createdAt: new Date(stale.getTime() - HOUR), lastSeenAt: stale }])).toBe(false);
    expect(await restoreSessions(user, [{ ...base, id: "not-a-uuid" }])).toBe(false);
    expect(await restoreSessions(user, [])).toBe(false);
    expect(await rowsOf(user)).toEqual([]);
    expect(await restoreSessions(user, [base])).toBe(true);
  });
});
