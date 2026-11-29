import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/export/route";
import * as schema from "@/db/schema";
import { db } from "@/server/db";
import { CSV_FILES, EXPORTED_TABLES, LEFT_OUT_TABLES, toCsv } from "@/lib/export";
import { toISODate } from "@/lib/format-date";
import { authState, seedUser } from "./auth";
import { resetDb } from "./db";

vi.mock("@/server/auth", async () => (await import("./auth")).authModule);

const admin = new Pool({ connectionString: process.env.DATABASE_URL_MIGRATE });

const download = (file: string | null) => GET(new Request(`http://localhost/api/export${file === null ? "" : `?file=${file}`}`));
const json = async () => JSON.parse(await (await download("all")).text()) as { exportedAt: string; tables: Record<string, Record<string, unknown>[]> };
const csv = async (file: string) => (await (await download(file)).text()).replace(/^\uFEFF/, "");

/** One row in most tables for a user; the `tag` shows in every text so a leak of the other user's row is visible. */
async function seedData(userId: string, tag: string) {
  await db.insert(schema.weightEntries).values({ userId, date: "2026-03-01", kilograms: "80.50" });
  await db.insert(schema.dailyMetrics).values({ userId, date: "2026-03-01", waterMl: 2000, steps: 9000, notes: `${tag} note` });
  await db.insert(schema.nutritionTargets).values({ userId });
  await db.insert(schema.meals).values({ userId, date: "2026-03-01", name: `${tag} meal`, calories: 500 });
  const [recipe] = await db.insert(schema.recipes).values({ userId, name: `${tag} recipe` }).returning();
  await db.insert(schema.recipeIngredients).values({ recipeId: recipe.id, name: `${tag} ingredient` });
  await db.insert(schema.shoppingItems).values({ userId, name: `${tag} milk` });
  await db.insert(schema.shoppingCategories).values({ userId, name: `${tag} aisle` });
  await db.insert(schema.shoppingUnits).values({ userId, name: `${tag} unit` });
  await db.insert(schema.itemCategories).values({ userId, scope: "wishlist", name: `${tag} cat` });
  await db.insert(schema.wishlistItems).values({ userId, name: `${tag} wish`, estimatedPrice: "10.00" });
  const [todo] = await db.insert(schema.todos).values({ userId, title: `${tag} task`, dueDate: "2026-03-01", isRecurring: true }).returning();
  await db.insert(schema.todoCompletions).values({ todoId: todo.id, userId, day: "2026-03-01", completedAt: new Date() });
  await db.insert(schema.todoDayStats).values({ userId, space: "personal", day: "2026-03-01", done: 1, total: 1 });
  const [exercise] = await db.insert(schema.exercises).values({ userId, name: `${tag} curl`, muscleGroup: "biceps", equipmentType: "dumbbell" }).returning();
  const [split] = await db.insert(schema.workoutSplits).values({ userId, name: `${tag} split` }).returning();
  const [splitDay] = await db.insert(schema.workoutSplitDays).values({ splitId: split.id, userId, dayOfWeek: 1, name: `${tag} day` }).returning();
  await db.insert(schema.workoutSplitDayExercises).values({ splitDayId: splitDay.id, exerciseId: exercise.id, orderIndex: 0 });
  const [session] = await db.insert(schema.workoutSessions).values({ userId, splitDayId: splitDay.id, date: "2026-03-01", durationMinutes: 50 }).returning();
  await db.insert(schema.workoutSets).values({ sessionId: session.id, userId, exerciseId: exercise.id, setOrder: 1, reps: 8, loadType: "kg", loadValue: "20" });
  await db.insert(schema.deloadWeeks).values({ userId, weekStart: "2026-03-01" });
  await db.insert(schema.exercisePlateWeights).values({ userId, exerciseId: exercise.id, kg: "10" });
  await db.insert(schema.workoutSessionChanges).values({ sessionId: session.id, userId, exerciseId: exercise.id });
  // The tables that never leave the app.
  await db.insert(schema.userSessions).values({ userId });
  await db.insert(schema.pushSubscriptions).values({ userId, endpoint: `https://push.example/${randomUUID()}`, p256dhKey: "p256dh-secret", authKey: "auth-secret" });
  await db.insert(schema.claudeConnections).values({ userId, tokenEncrypted: "claude-token-secret" });
}

describe("export", () => {
  let ownerId: string;
  let otherId: string;

  beforeEach(async () => {
    await resetDb(admin);
    ownerId = await seedUser(`a-${randomUUID()}`);
    otherId = await seedUser(`b-${randomUUID()}`);
    await seedData(ownerId, "OWNER");
    await seedData(otherId, "OTHER");
    authState.id = ownerId;
  });

  afterAll(async () => {
    await admin.end();
  });

  it("accounts for every table of the schema: exported or left out on purpose", () => {
    const all = (Object.values(schema) as unknown[]).filter((value) => is(value, PgTable)).map((table) => getTableName(table as PgTable));
    expect(new Set([...EXPORTED_TABLES, ...LEFT_OUT_TABLES])).toEqual(new Set(all));
    expect(EXPORTED_TABLES.filter((name) => (LEFT_OUT_TABLES as readonly string[]).includes(name))).toEqual([]);
  });

  it("answers the owner's rows of every table, and nothing of another user", async () => {
    const { exportedAt, tables } = await json();
    expect(Number.isNaN(Date.parse(exportedAt))).toBe(false);
    expect(Object.keys(tables)).toEqual(EXPORTED_TABLES);
    for (const name of EXPORTED_TABLES) {
      // The default exercises (no owner) are shared; every other table holds the owner's row.
      const rows = name === "exercises" ? tables[name].filter((row) => row.userId !== null) : tables[name];
      expect(rows.length, name).toBeGreaterThan(0);
    }
    const text = JSON.stringify(tables);
    expect(text).toContain("OWNER");
    expect(text).not.toContain("OTHER");
    expect(tables.weight_entries[0]).toMatchObject({ userId: ownerId, date: "2026-03-01", kilograms: "80.50" });
  });

  it("leaves out the Claude token, the push subscriptions and the sessions", async () => {
    const response = await download("all");
    const { tables } = JSON.parse(await response.text());
    for (const name of LEFT_OUT_TABLES) expect(tables[name], name).toBeUndefined();
    const text = JSON.stringify(tables);
    for (const secret of ["claude-token-secret", "p256dh-secret", "auth-secret", "push.example", "token_encrypted", "tokenEncrypted"]) {
      expect(text).not.toContain(secret);
    }
    for (const file of CSV_FILES) {
      const body = await csv(file);
      for (const secret of ["claude-token-secret", "p256dh-secret", "auth-secret"]) expect(body).not.toContain(secret);
    }
  });

  it("sends each download as an attachment named for the file and today, never cached", async () => {
    const today = toISODate();
    const all = await download("all");
    expect(all.status).toBe(200);
    expect(all.headers.get("cache-control")).toBe("no-store");
    expect(all.headers.get("content-disposition")).toBe(`attachment; filename="life-tracker-all-${today}.json"`);
    expect(all.headers.get("content-type")).toContain("application/json");
    for (const file of CSV_FILES) {
      const response = await download(file);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename="life-tracker-${file}-${today}.csv"`);
      expect(response.headers.get("content-type")).toContain("text/csv");
    }
  });

  it("writes one CSV per area with a header row, the owner's records and dates as YYYY-MM-DD", async () => {
    expect(await csv("weight")).toBe("date,kilograms\r\n2026-03-01,80.50\r\n");
    expect(await csv("metrics")).toBe("date,water_ml,steps,notes\r\n2026-03-01,2000,9000,OWNER note\r\n");
    expect(await csv("meals")).toBe("date,name,calories,protein_g,carbs_g,fat_g,estimated\r\n2026-03-01,OWNER meal,500,0.0,0.0,0.0,false\r\n");
    expect(await csv("gym")).toBe(
      "date,workout,deload,exercise,muscle_group,set,reps,load_type,load,plate_kg,extra_kg,to_failure,partial,good_form\r\n" +
        "2026-03-01,OWNER day,false,OWNER curl,biceps,1,8,kg,20.00,,0.00,true,false,true\r\n",
    );
    expect(await csv("tasks")).toBe(
      "space,title,category,repeats_daily,due_date,original_due_date,deleted_on,reminder_time,done,ticked_days\r\n" +
        "personal,OWNER task,other,true,2026-03-01,,,,false,2026-03-01\r\n",
    );
    const shopping = (await csv("shopping")).split("\r\n");
    expect(shopping[0]).toBe("name,amount,unit,category,bought,history,added,cleared");
    expect(shopping[1]).toMatch(/^OWNER milk,1\.00,pcs,other,false,false,\d{4}-\d{2}-\d{2},$/);
    const wishlist = (await csv("wishlist")).split("\r\n");
    expect(wishlist[0]).toBe("name,url,estimated_price,priority,category,added");
    expect(wishlist[1]).toMatch(/^OWNER wish,,10\.00,medium,other,\d{4}-\d{2}-\d{2}$/);
    for (const file of CSV_FILES) expect(await csv(file), file).not.toContain("OTHER");
  });

  it("starts a CSV with a byte order mark so a spreadsheet reads it as UTF-8", async () => {
    // `Response.text()` drops the mark, so the bytes are read.
    const bytes = new Uint8Array(await (await download("weight")).arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it("refuses a missing or unknown file", async () => {
    for (const file of [null, "", "everything", "ALL", "../all", "users"]) {
      const response = await download(file);
      expect(response.status, String(file)).toBe(400);
      expect(response.headers.get("content-disposition")).toBeNull();
    }
  });

  it("answers 401 when signed out, with no data, also for a dead session", async () => {
    authState.id = "";
    for (const file of ["all", "weight", "everything"]) {
      const response = await download(file);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(await response.text()).not.toContain("OWNER");
    }
  });

  it("answers 401 for a token whose session row is gone (the real session check)", async () => {
    vi.resetModules();
    vi.doMock("@/server/auth", () => vi.importActual("@/server/auth"));
    vi.doMock("next-auth", () => ({ getServerSession: async () => ({ user: { id: ownerId, name: "x" }, sid: randomUUID() }) }));
    vi.doMock("@/auth", () => ({ authOptions: {} }));
    try {
      const { GET: realGet } = await import("../app/api/export/route");
      const response = await realGet(new Request("http://localhost/api/export?file=all"));
      expect(response.status).toBe(401);
    } finally {
      vi.doUnmock("@/server/auth");
      vi.doUnmock("next-auth");
      vi.doUnmock("@/auth");
    }
  });
});

describe("toCsv", () => {
  const cols = [
    { header: "a", get: (r: { a: string | number | boolean | null }) => r.a },
    { header: "b", get: () => "x" },
  ];

  it("writes a header row and one CRLF-ended row per record, empty for null", () => {
    expect(toCsv([{ a: 1 }, { a: null }, { a: true }], cols)).toBe("a,b\r\n1,x\r\n,x\r\ntrue,x\r\n");
    expect(toCsv([], cols)).toBe("a,b\r\n");
  });

  it("quotes text with a comma, a quote or a line break, and doubles the quotes", () => {
    expect(toCsv([{ a: 'say "hi", ok' }], cols)).toBe('a,b\r\n"say ""hi"", ok",x\r\n');
    expect(toCsv([{ a: "one\ntwo" }, { a: "one\r\ntwo" }], cols)).toBe('a,b\r\n"one\ntwo",x\r\n"one\r\ntwo",x\r\n');
  });

  it("leaves numeric text such as -3.2 alone and still guards other text that starts with - or +", () => {
    expect(toCsv([{ a: "-3.2" }, { a: "+1" }, { a: "12.50" }, { a: "-5% yogurt" }, { a: "-3.2.1" }, { a: "-" }], cols)).toBe(
      "a,b\r\n-3.2,x\r\n'+1,x\r\n12.50,x\r\n'-5% yogurt,x\r\n'-3.2.1,x\r\n'-,x\r\n",
    );
  });

  it("neutralises a leading =, +, - or @ so a spreadsheet never runs it as a formula", () => {
    expect(toCsv([{ a: "=SUM(A1)" }, { a: "+1" }, { a: "-1+2" }, { a: "@cmd" }, { a: "a=b" }], cols)).toBe(
      "a,b\r\n'=SUM(A1),x\r\n'+1,x\r\n'-1+2,x\r\n'@cmd,x\r\na=b,x\r\n",
    );
    // A neutralised cell that also needs quoting is both.
    expect(toCsv([{ a: '=HYPERLINK("x","y")' }], cols)).toBe('a,b\r\n"\'=HYPERLINK(""x"",""y"")",x\r\n');
  });

  it("leaves a number as it is, a negative one included", () => {
    expect(toCsv([{ a: -5 }], cols)).toBe("a,b\r\n-5,x\r\n");
  });
});
