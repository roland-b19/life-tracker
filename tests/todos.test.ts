import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/auth", async () => (await import("./auth")).authModule);
import { authState, seedUser } from "./auth";
import { remindersState } from "../app/todos/reminders";

import { eq } from "drizzle-orm";
import { refused, succeeded } from "./succeeded";
import { db } from "@/server/db";
import { pushSubscriptions, todoCompletions } from "@/db/schema";
import {
  addTodo,
  deleteTodo,
  findTodo,
  getDailyTodos,
  getTodoHistory,
  restoreTodo,
  savePushSubscription,
  toggleTodo,
  updateTodo,
} from "@/lib/todos";
import {
  addTodoAction,
  deletePushSubscriptionAction,
  deleteTodoAction,
  restoreTodoAction,
  savePushSubscriptionAction,
  toggleTodoAction,
  updateTodoAction,
} from "@/actions/todos";
import { addDays, toISODate } from "@/lib/format-date";
import { SIGNED_OUT } from "@/lib/validations/result";
import { FUTURE_DATE } from "@/lib/validations/common";
import { restoreTodoSchema } from "@/lib/validations/todos";
import { TODO_GONE } from "@/lib/rules";
import { resetDb } from "./db";

// The task an add made (tests that look at a repeated add call addTodo itself).
const add = async (userId: string, input: Parameters<typeof addTodo>[1]) => (await addTodo(userId, input)).todo!;

const admin = new Pool({ connectionString: process.env.DATABASE_URL_MIGRATE });

describe("To-Do & Habits module: Data Access, Rollover & Authorization", () => {
  let userA: string;
  let userB: string;

  beforeAll(async () => {
    await resetDb(admin);
  });

  beforeEach(async () => {
    await resetDb(admin);
    userA = await seedUser(`user-a-${randomUUID()}`);
    userB = await seedUser(`user-b-${randomUUID()}`);
    authState.id = userA;
  });

  afterAll(async () => {
    await admin.end();
  });

  it("enforces multi-user isolation on todos", async () => {
    await add(userA, {
      space: "personal",
      title: "Clean desk",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    await add(userB, {
      space: "personal",
      title: "Buy groceries",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    const resA = await getDailyTodos(userA, "personal", "2026-11-04");
    expect(resA.todos).toHaveLength(1);
    expect(resA.todos[0].title).toBe("Clean desk");

    const resB = await getDailyTodos(userB, "personal", "2026-11-04");
    expect(resB.todos).toHaveLength(1);
    expect(resB.todos[0].title).toBe("Buy groceries");
  });

  it("enforces space segregation between personal and business", async () => {
    await add(userA, {
      space: "personal",
      title: "Dentist appointment",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    await add(userA, {
      space: "business",
      title: "Review quarterly tax report",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    const personal = await getDailyTodos(userA, "personal", "2026-11-04");
    expect(personal.todos).toHaveLength(1);
    expect(personal.todos[0].title).toBe("Dentist appointment");
    expect(personal.todos[0].space).toBe("personal");

    const business = await getDailyTodos(userA, "business", "2026-11-04");
    expect(business.todos).toHaveLength(1);
    expect(business.todos[0].title).toBe("Review quarterly tax report");
    expect(business.todos[0].space).toBe("business");
  });

  it("automatically carries over unfinished one-off tasks from past dates", async () => {
    // Created on Nov 1, never completed
    const pastTask = await add(userA, {
      space: "personal",
      title: "Pay electricity bill",
      dueDate: "2026-11-01",
      isRecurring: false,
      recurrencePattern: "none",
    });

    expect(pastTask.isCarriedOver).toBe(false);
    // It was made on its own day; a task added to a day already over is never carried over.
    await admin.query("UPDATE todos SET created_at = '2026-11-01T12:00:00Z' WHERE id = $1", [pastTask.id]);

    // Reading a past day (Nov 3, today = Nov 4) is read-only: nothing moves.
    const pastRead = await getDailyTodos(userA, "personal", "2026-11-03", "2026-11-04");
    expect(pastRead.todos).toHaveLength(0);
    expect(pastRead.stats.percentage).toBe(100);

    // Query on Nov 4
    const todayResult = await getDailyTodos(userA, "personal", "2026-11-04", "2026-11-04");
    expect(todayResult.todos).toHaveLength(1);
    expect(todayResult.todos[0].title).toBe("Pay electricity bill");
    expect(todayResult.todos[0].dueDate).toBe("2026-11-04");
    expect(todayResult.todos[0].isCarriedOver).toBe(true);
  });

  it("does not carry over completed tasks from past dates", async () => {
    const task = await add(userA, {
      space: "personal",
      title: "Completed past task",
      dueDate: "2026-11-01",
      isRecurring: false,
      recurrencePattern: "none",
    });

    await toggleTodo(userA, {
      id: task.id,
      isCompleted: true,
    });

    const todayResult = await getDailyTodos(userA, "personal", "2026-11-04", "2026-11-04");
    expect(todayResult.todos).toHaveLength(0);
  });

  it("moves a ticked task to the top of the done ones and a just-unticked one to the bottom of the open ones", async () => {
    const ids: string[] = [];
    for (const title of ["A", "B", "C"]) {
      ids.push((await add(userA, { space: "personal", title, dueDate: "2026-11-04", isRecurring: false, recurrencePattern: "none" })).id);
    }
    const [ia, ib] = ids;
    const titles = async () => (await getDailyTodos(userA, "personal", "2026-11-04", "2026-11-04")).todos.map((t) => t.title);
    await toggleTodo(userA, { id: ia, isCompleted: true});
    await toggleTodo(userA, { id: ib, isCompleted: true});
    expect(await titles()).toEqual(["C", "B", "A"]);
    await toggleTodo(userA, { id: ia, isCompleted: false});
    expect(await titles()).toEqual(["C", "A", "B"]);
  });

  it("a daily task is done only on the day it was ticked", async () => {
    const today = toISODate();
    const habit = await add(userA, {
      space: "personal",
      title: "Daily Creatine 5g",
      dueDate: addDays(today, -3),
      isRecurring: true,
      recurrencePattern: "daily",
    });
    const view = async (day: string) => (await getDailyTodos(userA, "personal", day, today)).todos[0];

    expect((await view(today)).isCompleted).toBe(false);
    await toggleTodo(userA, { id: habit.id, isCompleted: true });
    expect((await view(today)).isCompleted).toBe(true);
    expect((await view(addDays(today, 1))).isCompleted).toBe(false); // tomorrow starts open

    // The tick was made yesterday (the stored flag is still true): today reads open again.
    await admin.query("UPDATE todos SET completed_at = now() - interval '1 day' WHERE id = $1", [habit.id]);
    expect((await view(today)).isCompleted).toBe(false);

    // Ticking and unticking again is plain.
    await toggleTodo(userA, { id: habit.id, isCompleted: true });
    await toggleTodo(userA, { id: habit.id, isCompleted: false });
    expect((await view(today)).isCompleted).toBe(false);
  });

  it("never carries overdue tasks into a future day being planned", async () => {
    const overdue = await add(userA, { space: "personal", title: "Overdue", dueDate: "2026-11-01", isRecurring: false, recurrencePattern: "none" });
    await admin.query("UPDATE todos SET created_at = '2026-11-01T12:00:00Z' WHERE id = $1", [overdue.id]);
    await add(userA, { space: "personal", title: "Planned", dueDate: "2026-11-07", isRecurring: false, recurrencePattern: "none" });

    const future = await getDailyTodos(userA, "personal", "2026-11-07", "2026-11-04");
    expect(future.todos.map((t) => t.title)).toEqual(["Planned"]);
    const today = await getDailyTodos(userA, "personal", "2026-11-04", "2026-11-04");
    expect(today.todos.map((t) => [t.title, t.dueDate, t.isCarriedOver])).toEqual([["Overdue", "2026-11-04", true]]);
  });

  it("prevents cross-user task modification or deletion", async () => {
    const task = await add(userA, {
      space: "personal",
      title: "Sensitive User A Task",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    // User B tries to toggle
    const toggleByB = await toggleTodo(userB, {
      id: task.id,
      isCompleted: true,
    });
    expect(toggleByB).toBe(false);

    // User B tries to edit
    expect(await updateTodo(userB, { id: task.id, title: "Hijacked", reminderTime: null })).toBeNull();
    expect(await updateTodo(userA, { id: task.id, title: "Renamed", reminderTime: "08:30" })).toMatchObject({ title: "Renamed" });

    // User B tries to delete
    const deleteByB = await deleteTodo(userB, task.id);
    expect(deleteByB).toBeNull();

    // User A can successfully delete
    const deleteByA = await deleteTodo(userA, task.id);
    expect(deleteByA).toEqual({ completions: [] });
  });

  it("calculates daily completion stats accurately", async () => {
    const t1 = await add(userA, {
      space: "personal",
      title: "Task 1",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });
    const t2 = await add(userA, {
      space: "personal",
      title: "Task 2",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });
    await add(userA, {
      space: "personal",
      title: "Task 3",
      dueDate: "2026-11-04",
      isRecurring: false,
      recurrencePattern: "none",
    });

    await toggleTodo(userA, { id: t1.id, isCompleted: true});
    await toggleTodo(userA, { id: t2.id, isCompleted: true});

    const res = await getDailyTodos(userA, "personal", "2026-11-04");
    expect(res.stats.total).toBe(3);
    expect(res.stats.completed).toBe(2);
    expect(res.stats.percentage).toBe(67);
  });

  describe("Server Actions authorization & validation guards", () => {
    it("rejects unauthenticated requests", async () => {
      authState.id = "";

      await expect(
        addTodoAction({
          space: "personal",
          title: "Test",
          dueDate: "2026-11-04",
        }),
      ).resolves.toEqual(refused(SIGNED_OUT));

      await expect(
        toggleTodoAction({
          id: randomUUID(),
          isCompleted: true,
          day: toISODate(),
        }),
      ).resolves.toEqual(refused(SIGNED_OUT));

      await expect(
        deleteTodoAction(randomUUID()),
      ).resolves.toEqual(refused(SIGNED_OUT));
    });

    it("executes server actions successfully for authenticated owner", async () => {
      authState.id = userA;

      const today = toISODate();
      const addRes = succeeded(await addTodoAction({
        space: "personal",
        title: "Action Test Task",
        dueDate: today,
        reminderTime: "14:30",
        isRecurring: false,
      }));
      expect(addRes.todo.title).toBe("Action Test Task");
      expect(addRes.todo.reminderTime).toBe("14:30");

      succeeded(await toggleTodoAction({
        id: addRes.todo.id,
        isCompleted: true,
        day: today,
      }));

      const listRes = await getDailyTodos(userA, "personal", today);
      expect(listRes.todos).toHaveLength(1);
      expect(listRes.todos[0].isCompleted).toBe(true);

      const deleteRes = succeeded(await deleteTodoAction(addRes.todo.id));
      expect(deleteRes.deleted).toBe(true);

      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      const subRes = succeeded(await savePushSubscriptionAction({
        endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
        p256dhKey: "sample-p256dh-val",
        authKey: "sample-auth-val",
      }));
      expect(subRes.subscription.endpoint).toContain("googleapis.com");
    });

    it("removes a push subscription for its owner only", async () => {
      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      const endpoint = "https://fcm.googleapis.com/fcm/send/undo-endpoint";
      await savePushSubscriptionAction({ endpoint, p256dhKey: "sample-p256dh-val", authKey: "sample-auth-val" });
      authState.id = userB;
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(false);
      authState.id = "";
      expect(await deletePushSubscriptionAction(endpoint)).toEqual(refused(SIGNED_OUT));
      authState.id = userA;
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(true);
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(false);
    });

    it("gives an endpoint to the last user who saves it: only their row is left, and the first user's removal takes nothing of it [D-055]", async () => {
      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      const endpoint = "https://fcm.googleapis.com/fcm/send/owner-endpoint";
      const rowsOf = async () =>
        (await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint))).map((r) => [r.userId, r.p256dhKey]).sort();
      succeeded(await savePushSubscriptionAction({ endpoint, p256dhKey: "owner-p256dh", authKey: "owner-auth" }));
      authState.id = "";
      expect(await savePushSubscriptionAction({ endpoint, p256dhKey: "anon-p256dh", authKey: "anon-auth" })).toEqual(refused(SIGNED_OUT));
      expect(await rowsOf()).toEqual([[userA, "owner-p256dh"]]);
      authState.id = userB;
      succeeded(await savePushSubscriptionAction({ endpoint, p256dhKey: "other-p256dh", authKey: "other-auth" }));
      expect(await rowsOf()).toEqual([[userB, "other-p256dh"]]);
      authState.id = userA;
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(false);
      expect(await rowsOf()).toEqual([[userB, "other-p256dh"]]);
    });

    it("keeps one row per endpoint when the same browser subscribes twice", async () => {
      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      const endpoint = "https://fcm.googleapis.com/fcm/send/twice-endpoint";
      await savePushSubscriptionAction({ endpoint, p256dhKey: "old-p256dh", authKey: "old-auth" });
      await savePushSubscriptionAction({ endpoint, p256dhKey: "new-p256dh", authKey: "new-auth" });
      const rows = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
      expect(rows).toHaveLength(1);
      expect(rows[0].p256dhKey).toBe("new-p256dh");
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(true);
    });

    it("two concurrent saves of one endpoint both succeed and leave one row", async () => {
      const endpoint = "https://fcm.googleapis.com/fcm/send/race-endpoint";
      const [a, b] = await Promise.all([
        savePushSubscription(userA, { endpoint, p256dhKey: "a-p256dh", authKey: "a-auth" }),
        savePushSubscription(userB, { endpoint, p256dhKey: "b-p256dh", authKey: "b-auth" }),
      ]);
      expect(a.endpoint).toBe(endpoint);
      expect(b.endpoint).toBe(endpoint);
      expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint))).toHaveLength(1);
    });

    it("refuses a push endpoint that is not https", async () => {
      const keys = { p256dhKey: "sample-p256dh-val", authKey: "sample-auth-val" };
      expect(await savePushSubscriptionAction({ endpoint: "http://fcm.googleapis.com/x", ...keys })).toEqual(refused("Must be a web link"));
      expect(await savePushSubscriptionAction({ endpoint: "ftp://example.com/x", ...keys })).toEqual(refused("Must be a web link"));
    });

    it.each([
      ["Chrome", "https://fcm.googleapis.com/fcm/send/abc"],
      ["Edge", "https://wns2-par02p.notify.windows.com/w/?token=abc"],
      ["Firefox", "https://updates.push.services.mozilla.com/wpush/v2/abc"],
      ["Safari", "https://web.push.apple.com/abc"],
    ])("accepts the %s push service", async (_browser, endpoint) => {
      const keys = { p256dhKey: "sample-p256dh-val", authKey: "sample-auth-val" };
      expect(succeeded(await savePushSubscriptionAction({ endpoint, ...keys })).subscription.endpoint).toBe(endpoint);
    });

    it.each([
      "https://example.com/push",
      "https://evilfcm.googleapis.com/x",
      "https://fcm.googleapis.com.attacker.com/x",
      "https://attacker.com/fcm.googleapis.com",
      "https://fcm.googleapis.com@attacker.com/x",
      "https://attacker.com/?h=fcm.googleapis.com",
      "https://evilnotify.windows.com/x",
      "https://notify.windows.com.attacker.com/x",
      "https://x.push.services.mozilla.com.attacker.com/x",
      "https://evilpush.apple.com/x",
      "https://push.example/1",
    ])("refuses %s as a push endpoint", async (endpoint) => {
      const keys = { p256dhKey: "sample-p256dh-val", authKey: "sample-auth-val" };
      expect(await savePushSubscriptionAction({ endpoint, ...keys })).toEqual(refused("Reminders are not available in this browser"));
    });

    it.each(["x", ""])("refuses the malformed push endpoint %j without throwing", async (endpoint) => {
      const keys = { p256dhKey: "sample-p256dh-val", authKey: "sample-auth-val" };
      expect((await savePushSubscriptionAction({ endpoint, ...keys })).success).toBe(false);
    });

    it("lets an owner remove a stored push subscription whose host is off the list", async () => {
      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      const endpoint = "https://old-push.example.com/send/older-row";
      await db.insert(pushSubscriptions).values({ userId: userA, endpoint, p256dhKey: "old-p256dh", authKey: "old-auth" });
      expect(succeeded(await deletePushSubscriptionAction(endpoint)).deleted).toBe(true);
      expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint))).toHaveLength(0);
    });

    it.each(["x", ""])("refuses to delete the malformed push endpoint %j without throwing", async (endpoint) => {
      vi.stubEnv("NEXT_PUBLIC_PUSH_ENABLED", "true");
      expect((await deletePushSubscriptionAction(endpoint)).success).toBe(false);
    });

    it("adds one-off tasks for today only, with a day of slack backwards and none forwards [TASK-04]", async () => {
      const today = toISODate();
      const task = (dueDate: string) => ({ space: "personal", title: "Plan", dueDate, isRecurring: false });
      succeeded(await addTodoAction(task(today)));
      await expect(addTodoAction(task(addDays(today, 1)))).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(addTodoAction(task(addDays(today, 2)))).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(addTodoAction(task(addDays(today, -5)))).resolves.toEqual(refused("Tasks can only be added or changed for today."));
    });

    it("starts a repeating task today only, but Undo may bring an old one back", async () => {
      authState.id = userA;
      const today = toISODate();
      const habit = (dueDate: string) => ({ space: "personal", title: "Stretch", dueDate, isRecurring: true, recurrencePattern: "daily" });
      await expect(addTodoAction(habit(addDays(today, -400)))).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(addTodoAction(habit(addDays(today, 400)))).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      const made = succeeded(await addTodoAction(habit(addDays(today, -1))));
      // Undo of deleting a long-running habit keeps its real first day.
      const old = { ...made.todo, dueDate: addDays(today, -400), id: randomUUID(), title: "Old habit", createdAt: new Date() };
      succeeded(await restoreTodoAction(old));
    });

    it("puts a one-off task added for a day already over on today, so it shows and carries over", async () => {
      const today = toISODate();
      const made = succeeded(await addTodoAction({ space: "personal", title: "Late", dueDate: addDays(today, -1), isRecurring: false }));
      expect(made.todo.dueDate).toBe(today);
      expect((await getDailyTodos(userA, "personal", today)).todos.map((t) => t.title)).toEqual(["Late"]);
      // A repeating task keeps its first day.
      const habit = succeeded(await addTodoAction({ space: "personal", title: "Habit", dueDate: addDays(today, -1), isRecurring: true, recurrencePattern: "daily" }));
      expect(habit.todo.dueDate).toBe(addDays(today, -1));
    });

    it("refuses an Undo that dates a task in the future", async () => {
      const today = toISODate();
      const base = { space: "personal", title: "Back", dueDate: today, isRecurring: false, isCompleted: true, isCarriedOver: false, createdAt: new Date() };
      const year2099 = new Date("2099-01-01T00:00:00Z");
      expect(await restoreTodoAction({ ...base, id: randomUUID(), completedAt: year2099 })).toEqual(refused(FUTURE_DATE));
      expect(await restoreTodoAction({ ...base, id: randomUUID(), placedAt: year2099 })).toEqual(refused(FUTURE_DATE));
      await expect(restoreTodoAction({ ...base, id: randomUUID(), isRecurring: true, recurrencePattern: "daily", dueDate: "2099-01-01" })).resolves.toEqual(refused("Tasks can only be added or changed for today."));
    });

    it("a tick orders the done tasks by when the box changed, owner only", async () => {
      const today = toISODate();
      const a = await add(userA, { space: "personal", title: "A", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      const b = await add(userA, { space: "personal", title: "B", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      await toggleTodoAction({ id: a.id, isCompleted: true, day: toISODate() });
      await new Promise((r) => setTimeout(r, 10));
      await toggleTodoAction({ id: b.id, isCompleted: true, day: toISODate() });
      const titles = async () => (await getDailyTodos(userA, "personal", today)).todos.map((t) => t.title);
      expect(await titles()).toEqual(["B", "A"]); // done, the latest on top
      // Another user's call changes nothing.
      authState.id = userB;
      await toggleTodoAction({ id: a.id, isCompleted: false, day: toISODate() });
      authState.id = userA;
      expect(await titles()).toEqual(["B", "A"]);
      // Unticked and ticked again, A is the latest: on top.
      await toggleTodoAction({ id: a.id, isCompleted: false, day: toISODate() });
      await new Promise((r) => setTimeout(r, 10));
      await toggleTodoAction({ id: a.id, isCompleted: true, day: toISODate() });
      expect(await titles()).toEqual(["A", "B"]);
    });

    it("rejects task titles that are only spaces", async () => {
      authState.id = userA;
      const today = toISODate();
      expect(await addTodoAction({ space: "personal", title: "   ", dueDate: today, isRecurring: false })).toEqual(refused("Title is required"));
      const ok = succeeded(await addTodoAction({ space: "personal", title: "  Pay rent  ", dueDate: today, isRecurring: false }));
      expect(ok.todo.title).toBe("Pay rent");
      expect(await updateTodoAction({ id: ok.todo.id, title: "\n\t " })).toEqual(refused("Title is required"));
      expect(await addTodoAction({ space: "personal", title: "x".repeat(151), dueDate: today, isRecurring: false })).toEqual(refused("Too long (max 150)"));
    });

    it("refuses bad input and changes on days a task cannot change", async () => {
      authState.id = userA;
      const today = toISODate();

      const habit = succeeded(await addTodoAction({
        space: "personal", title: "Walk", dueDate: today, isRecurring: true, recurrencePattern: "daily",
      }));
      succeeded(await toggleTodoAction({ id: habit.todo.id, isCompleted: true, day: toISODate() }));
      expect((await getDailyTodos(userA, "personal", today)).todos.find((t) => t.id === habit.todo.id)?.isCompleted).toBe(true);
      const later = await add(userA, { space: "personal", title: "Later", dueDate: addDays(today, 3), isRecurring: true, recurrencePattern: "daily" });
      await expect(toggleTodoAction({ id: later.id, isCompleted: true, day: toISODate() })).resolves.toEqual(refused("This task is not due today.")); // before it starts

      // A one-off from before yesterday is frozen: not edited, deleted or ticked.
      const old = await add(userA, {
        space: "personal", title: "Old", dueDate: addDays(today, -5), isRecurring: false, recurrencePattern: "none",
      });
      await expect(updateTodoAction({ id: old.id, title: "New" })).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(deleteTodoAction(old.id)).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(toggleTodoAction({ id: old.id, isCompleted: true, day: toISODate() })).resolves.toEqual(refused("Tasks can only be added or changed for today."));
    });

    it("refuses to tick a daily task from another day and changes nothing", async () => {
      authState.id = userA;
      const today = toISODate();
      const habit = await add(userA, { space: "personal", title: "Stale page", dueDate: today, isRecurring: true, recurrencePattern: "daily" });
      const stale = refused("The day has changed. Reload the page.");
      await expect(toggleTodoAction({ id: habit.id, isCompleted: true, day: addDays(today, -1) })).resolves.toEqual(stale);
      await expect(toggleTodoAction({ id: habit.id, isCompleted: true, day: addDays(today, 1) })).resolves.toEqual(stale);
      const row = (await getDailyTodos(userA, "personal", today)).todos.find((t) => t.id === habit.id);
      expect(row?.isCompleted).toBe(false);
      expect(row?.completedAt).toBeNull();
      // A one-off keeps the day of slack: the page's day does not matter to it.
      const once = await add(userA, { space: "personal", title: "One-off", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      succeeded(await toggleTodoAction({ id: once.id, isCompleted: true, day: addDays(today, -1) }));
    });

    it("keeps two tasks with one title, on any list [TASK-11]", async () => {
      const today = toISODate();
      const task = { space: "personal", title: "Buy milk", dueDate: today, isRecurring: false };
      succeeded(await addTodoAction(task));
      succeeded(await addTodoAction({ ...task, title: "  buy MILK " }));
      const habit = { ...task, title: "Stretch", isRecurring: true, recurrencePattern: "daily" };
      succeeded(await addTodoAction(habit));
      succeeded(await addTodoAction(habit));
      const titles = (await getDailyTodos(userA, "personal", today, today)).todos.map((t) => t.title).sort();
      expect(titles).toEqual(["Buy milk", "Stretch", "Stretch", "buy MILK"]);
    });

    it("answers a repeated add with the task already there, once, and never another user's [D-040]", async () => {
      const today = toISODate();
      const id = randomUUID();
      const task = { id, space: "personal", title: "Call", dueDate: today, isRecurring: false };
      const first = succeeded(await addTodoAction(task));
      expect(first).toMatchObject({ repeated: false, todo: { id, title: "Call" } });
      const again = succeeded(await addTodoAction({ ...task, title: "Changed meanwhile" }));
      expect(again).toMatchObject({ repeated: true, todo: { id, title: "Call" } });
      expect((await admin.query("SELECT count(*)::int AS n FROM todos WHERE id = $1", [id])).rows[0].n).toBe(1);
      // Another user sending that id writes nothing, changes nothing and learns nothing of the row.
      authState.id = userB;
      expect(await addTodoAction({ ...task, title: "Hijacked" })).toEqual(refused("This task could not be saved."));
      expect((await getDailyTodos(userB, "personal", today, today)).todos).toEqual([]);
      authState.id = userA;
      expect((await getDailyTodos(userA, "personal", today, today)).todos.map((t) => [t.id, t.title])).toEqual([[id, "Call"]]);
      expect(await addTodoAction({ ...task, id: randomUUID() })).toMatchObject({ success: true, repeated: false }); // a new form, a new task
    });

    it("files a one-off task under \"other\" whatever is sent, a daily one under its category [TASK-05]", async () => {
      const today = toISODate();
      const oneOff = succeeded(await addTodoAction({ space: "personal", title: "Post", dueDate: today, isRecurring: false, category: "gym" }));
      expect(oneOff.todo.category).toBe("other");
      expect(succeeded(await updateTodoAction({ id: oneOff.todo.id, category: "gym" })).todo.category).toBe("other");
      const habit = succeeded(await addTodoAction({ space: "personal", title: "Lift", dueDate: today, isRecurring: true, recurrencePattern: "daily", category: "gym" }));
      expect(habit.todo.category).toBe("gym");
      // Undo of a one-off delete cannot file it either.
      await deleteTodoAction(oneOff.todo.id);
      expect(succeeded(await restoreTodoAction({ ...oneOff.todo, category: "gym", reminderTime: null })).todo.category).toBe("other");
    });

    it("changes only the fields an edit sends, so another tab's change stays [D-040]", async () => {
      const today = toISODate();
      const habit = await add(userA, { space: "personal", title: "Walk", dueDate: today, isRecurring: true, recurrencePattern: "daily", reminderTime: "07:00", category: "health" });
      // Two tabs opened the same task: one renames it, the other moves its reminder.
      expect(succeeded(await updateTodoAction({ id: habit.id, title: "Run" })).todo).toMatchObject({ title: "Run", reminderTime: "07:00", category: "health" });
      expect(succeeded(await updateTodoAction({ id: habit.id, reminderTime: "08:15" })).todo).toMatchObject({ title: "Run", reminderTime: "08:15", category: "health" });
      expect(succeeded(await updateTodoAction({ id: habit.id, reminderTime: null })).todo).toMatchObject({ title: "Run", reminderTime: null });
      expect(succeeded(await updateTodoAction({ id: habit.id })).todo).toMatchObject({ title: "Run", category: "health" }); // nothing changed
    });

    it("tells a too-long title in people's words [TASK-07]", async () => {
      const today = toISODate();
      expect(await addTodoAction({ space: "personal", title: "x".repeat(151), dueDate: today, isRecurring: false })).toEqual(refused("Too long (max 150)"));
      expect(await addTodoAction({ space: "personal", title: "  ", dueDate: today, isRecurring: false })).toEqual(refused("Title is required"));
      succeeded(await addTodoAction({ space: "personal", title: "x".repeat(150), dueDate: today, isRecurring: false }));
    });

    it("restores a deleted task as it was, owner only", async () => {
      const today = toISODate();
      const habit = await add(userA, {
        space: "personal",
        title: "Stretch",
        dueDate: addDays(today, -2),
        isRecurring: true,
        recurrencePattern: "daily",
      });
      await toggleTodo(userA, { id: habit.id, isCompleted: true });
      const [before] = (await getDailyTodos(userA, "personal", today)).todos;
      const rowBefore = (await admin.query("SELECT * FROM todos WHERE id = $1", [habit.id])).rows[0];
      const input = { ...before, reminderTime: null };

      authState.id = "";
      expect(await restoreTodoAction(input)).toEqual(refused(SIGNED_OUT));

      // While the row exists, another user cannot take its id.
      authState.id = userB;
      expect(await restoreTodoAction(input)).toEqual(refused("This task could not be restored."));
      expect((await getDailyTodos(userB, "personal", today)).todos).toHaveLength(0);

      authState.id = userA;
      const { completions } = succeeded(await deleteTodoAction(habit.id));
      succeeded(await restoreTodoAction({ ...input, completions }));
      const [back] = (await getDailyTodos(userA, "personal", today)).todos;
      expect(back).toMatchObject({ id: habit.id, isCompleted: true });
      expect((await admin.query("SELECT * FROM todos WHERE id = $1", [habit.id])).rows[0]).toEqual(rowBefore);
    });

    // The action parses its input, and the lib takes what it parsed, as every other action does.
    it("parses a restore once, in the action", async () => {
      const today = toISODate();
      const task = await add(userA, { space: "personal", title: "Water plants", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      const [before] = (await getDailyTodos(userA, "personal", today)).todos;
      await deleteTodoAction(task.id);
      const parse = vi.spyOn(restoreTodoSchema, "parse");
      succeeded(await restoreTodoAction({ ...before, reminderTime: null }));
      const parses = parse.mock.calls.length;
      parse.mockRestore();
      expect(parses).toBe(1);
    });

    it("restores a ticked task with the time it was ticked, not the time of the Undo", async () => {
      const today = toISODate();
      const task = await add(userA, { space: "personal", title: "Call", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      await toggleTodo(userA, { id: task.id, isCompleted: true});
      const [before] = (await getDailyTodos(userA, "personal", today)).todos;
      expect(before.completedAt).toBeTruthy();
      await new Promise((r) => setTimeout(r, 10));
      await deleteTodoAction(task.id);
      succeeded(await restoreTodoAction({ ...before, reminderTime: null }));
      const [back] = (await getDailyTodos(userA, "personal", today)).todos;
      expect(new Date(back.completedAt as unknown as string).getTime()).toBe(new Date(before.completedAt as unknown as string).getTime());
    });

    describe("Every tick is kept per day [D-052]", () => {
      const daysOf = async (id: string) =>
        (await admin.query("SELECT day::text AS day FROM todo_completions WHERE todo_id = $1 ORDER BY day", [id])).rows.map((r) => r.day as string);
      const oneOff = (title: string, dueDate = toISODate()) =>
        add(userA, { space: "personal", title, dueDate, isRecurring: false, recurrencePattern: "none" });

      it("adds the day on a tick and removes it on an untick", async () => {
        const today = toISODate();
        const task = await oneOff("Call");
        await toggleTodo(userA, { id: task.id, isCompleted: true });
        expect(await daysOf(task.id)).toEqual([today]);
        await toggleTodo(userA, { id: task.id, isCompleted: true }); // a repeat tick keeps one row
        expect(await daysOf(task.id)).toEqual([today]);
        await toggleTodo(userA, { id: task.id, isCompleted: false });
        expect(await daysOf(task.id)).toEqual([]);
      });

      it("keeps two days of one daily task, and an untick removes only the day it is for", async () => {
        const today = toISODate();
        const yesterday = addDays(today, -1);
        const habit = await add(userA, { space: "personal", title: "Stretch", dueDate: addDays(today, -3), isRecurring: true, recurrencePattern: "daily" });
        await toggleTodo(userA, { id: habit.id, isCompleted: true }, yesterday);
        await toggleTodo(userA, { id: habit.id, isCompleted: true }, today);
        expect(await daysOf(habit.id)).toEqual([yesterday, today]);
        await toggleTodo(userA, { id: habit.id, isCompleted: false }, today);
        expect(await daysOf(habit.id)).toEqual([yesterday]);
      });

      it("a repeat tick keeps the first tick's time", async () => {
        const task = await oneOff("Call");
        await toggleTodo(userA, { id: task.id, isCompleted: true });
        const first = (await admin.query("SELECT completed_at FROM todo_completions WHERE todo_id = $1", [task.id])).rows[0].completed_at;
        await new Promise((r) => setTimeout(r, 10));
        await toggleTodo(userA, { id: task.id, isCompleted: true });
        const again = (await admin.query("SELECT completed_at FROM todo_completions WHERE todo_id = $1", [task.id])).rows[0].completed_at;
        expect(again).toEqual(first);
      });

      it("an untick of a one-off task removes its tick whatever day it was made, a daily task only that day", async () => {
        const today = toISODate();
        const yesterday = addDays(today, -1);
        const task = await oneOff("Late tick");
        await toggleTodo(userA, { id: task.id, isCompleted: true }, yesterday); // ticked at 23:59
        await toggleTodo(userA, { id: task.id, isCompleted: false }, today); // unticked at 00:05
        expect(await daysOf(task.id)).toEqual([]);
        const habit = await add(userA, { space: "personal", title: "Stretch", dueDate: addDays(today, -3), isRecurring: true, recurrencePattern: "daily" });
        await toggleTodo(userA, { id: habit.id, isCompleted: true }, yesterday);
        await toggleTodo(userA, { id: habit.id, isCompleted: false }, today);
        expect(await daysOf(habit.id)).toEqual([yesterday]);
      });

      describe("restore schema bounds", () => {
        const base = { id: randomUUID(), title: "T", dueDate: "2026-11-10", isCompleted: false, isCarriedOver: false, createdAt: new Date().toISOString() };
        const tick = (day: string, completedAt: string) => ({ ...base, completions: [{ day, completedAt }] });
        it("refuses a tick day after tomorrow", () => {
          expect(restoreTodoSchema.safeParse(tick(addDays(toISODate(), 2), new Date().toISOString())).success).toBe(false);
          expect(restoreTodoSchema.safeParse(tick(addDays(toISODate(), 1), new Date().toISOString())).success).toBe(true);
        });
        it("refuses a tick time before 2000", () => {
          expect(restoreTodoSchema.safeParse(tick("2026-11-10", "1999-12-31T23:59:59Z")).success).toBe(false);
          expect(restoreTodoSchema.safeParse(tick("2026-11-10", "2000-01-01T00:00:00Z")).success).toBe(true);
        });
        it("refuses a first due date after the due date", () => {
          expect(restoreTodoSchema.safeParse({ ...base, originalDueDate: "2026-11-11" }).success).toBe(false);
          expect(restoreTodoSchema.safeParse({ ...base, originalDueDate: "2026-11-10" }).success).toBe(true);
        });
      });

      it("ticks through the action for the server's today, owner only", async () => {
        const task = await oneOff("Pay rent");
        authState.id = userB;
        expect(await toggleTodoAction({ id: task.id, isCompleted: true, day: toISODate() })).toEqual(refused(TODO_GONE));
        authState.id = "";
        expect(await toggleTodoAction({ id: task.id, isCompleted: true, day: toISODate() })).toEqual(refused(SIGNED_OUT));
        expect(await daysOf(task.id)).toEqual([]);
        authState.id = userA;
        succeeded(await toggleTodoAction({ id: task.id, isCompleted: true, day: toISODate() }));
        expect(await daysOf(task.id)).toEqual([toISODate()]);
      });

      it("keeps the first due date through every carry-over", async () => {
        const today = toISODate();
        const task = await oneOff("Old", addDays(today, -5));
        await admin.query("UPDATE todos SET created_at = now() - interval '6 days' WHERE id = $1", [task.id]);
        const original = async () => (await admin.query("SELECT original_due_date::text AS d, due_date::text AS due FROM todos WHERE id = $1", [task.id])).rows[0];
        expect(await original()).toEqual({ d: null, due: addDays(today, -5) });
        await getDailyTodos(userA, "personal", today, today);
        expect(await original()).toEqual({ d: addDays(today, -5), due: today });
        // Carried again from a later "today": the first date stays.
        await getDailyTodos(userA, "personal", addDays(today, 2), addDays(today, 2));
        expect(await original()).toEqual({ d: addDays(today, -5), due: addDays(today, 2) });
      });

      it("answers the days on a delete and puts them back with the Undo, owner only", async () => {
        const today = toISODate();
        const yesterday = addDays(today, -1);
        const habit = await add(userA, { space: "personal", title: "Stretch", dueDate: addDays(today, -3), isRecurring: true, recurrencePattern: "daily" });
        await toggleTodo(userA, { id: habit.id, isCompleted: true }, yesterday);
        await toggleTodo(userA, { id: habit.id, isCompleted: true }, today);
        const [before] = (await getDailyTodos(userA, "personal", today)).todos;
        const input = { ...before, reminderTime: null };

        authState.id = userB;
        expect(succeeded(await deleteTodoAction(habit.id))).toMatchObject({ deleted: false, completions: [] });
        expect(await daysOf(habit.id)).toEqual([yesterday, today]);

        authState.id = userA;
        const { completions } = succeeded(await deleteTodoAction(habit.id));
        expect(completions.map((c) => c.day)).toEqual([today]); // a task with a past keeps its earlier days (D-075): only today's goes
        expect(await daysOf(habit.id)).toEqual([yesterday]);

        authState.id = "";
        expect(await restoreTodoAction({ ...input, completions })).toEqual(refused(SIGNED_OUT));
        authState.id = userA;
        succeeded(await restoreTodoAction({ ...input, completions }));
        expect(await daysOf(habit.id)).toEqual([yesterday, today]);
        const rows = await db.select().from(todoCompletions).where(eq(todoCompletions.todoId, habit.id));
        expect(rows.every((r) => r.userId === userA)).toBe(true);
      });

      it("refuses another user's restore and stores no day for them", async () => {
        const today = toISODate();
        const task = await oneOff("Call");
        await toggleTodo(userA, { id: task.id, isCompleted: true });
        const [before] = (await getDailyTodos(userA, "personal", today)).todos;
        const input = { ...before, reminderTime: null, completions: [{ day: today, completedAt: new Date() }, { day: addDays(today, -1), completedAt: new Date() }] };
        authState.id = userB; // the id is A's: nothing is inserted, so no day follows it
        expect(await restoreTodoAction(input)).toEqual(refused("This task could not be restored."));
        expect(await daysOf(task.id)).toEqual([today]); // A's own day only
        expect((await db.select().from(todoCompletions).where(eq(todoCompletions.userId, userB)))).toEqual([]);
        // After A deletes it, B could take the free id, but days never leak to a task of another user.
        authState.id = userA;
        succeeded(await deleteTodoAction(task.id));
        authState.id = userB;
        succeeded(await restoreTodoAction(input));
        expect((await db.select().from(todoCompletions).where(eq(todoCompletions.userId, userA)))).toEqual([]);
      });

      it("refuses an Undo with too many days", async () => {
        const today = toISODate();
        const task = await oneOff("Call");
        const [before] = (await getDailyTodos(userA, "personal", today)).todos;
        succeeded(await deleteTodoAction(task.id));
        const completions = Array.from({ length: 5001 }, (_, i) => ({ day: addDays("2000-01-01", i), completedAt: new Date() }));
        expect((await restoreTodoAction({ ...before, reminderTime: null, completions })).success).toBe(false);
      });
    });

    it("deletes a task, keeps its past, owner only", async () => {
      const today = toISODate();
      const habit = await add(userA, { space: "personal", title: "Stretch", dueDate: addDays(today, -3), isRecurring: true, recurrencePattern: "daily" });
      await toggleTodo(userA, { id: habit.id, isCompleted: true });
      const other = await add(userA, { space: "personal", title: "Floss", dueDate: addDays(today, -3), isRecurring: true, recurrencePattern: "daily" });
      const [before] = (await getDailyTodos(userA, "personal", today)).todos.filter((t) => t.id === habit.id);
      const input = { ...before, reminderTime: null };
      const rows = async (id: string) => (await admin.query("SELECT id FROM todos WHERE id = $1", [id])).rows.length;

      authState.id = userB;
      expect(succeeded(await deleteTodoAction(habit.id)).deleted).toBe(false);
      expect(await rows(habit.id)).toBe(1);
      authState.id = "";
      expect(await deleteTodoAction(habit.id)).toEqual(refused(SIGNED_OUT));

      authState.id = userA;
      const { completions } = succeeded(await deleteTodoAction(habit.id));
      expect((await getDailyTodos(userA, "personal", today)).todos.map((t) => t.id)).toEqual([other.id]); // marked: gone from the list
      expect((await admin.query("SELECT deleted_on::text AS d FROM todos WHERE id = $1", [habit.id])).rows[0].d).toBe(today);
      expect((await admin.query("SELECT count(*)::int AS n FROM todos WHERE user_id = $1", [userA])).rows[0].n).toBe(2);

      // Undo clears the mark, even while another task has its title (D-036).
      succeeded(await addTodoAction({ space: "personal", title: "stretch", dueDate: today, isRecurring: true, recurrencePattern: "daily" }));
      succeeded(await restoreTodoAction({ ...input, completions }));
      expect((await admin.query("SELECT deleted_on FROM todos WHERE id = $1", [habit.id])).rows[0].deleted_on).toBeNull();
      authState.id = userB; // the id is taken now: another user cannot overwrite or take the row
      expect(await restoreTodoAction(input)).toEqual(refused("This task could not be restored."));
      authState.id = userA;
      expect(await rows(other.id)).toBe(1);
    });

  });
  describe("Duplicate titles", () => {
    it("allows a rename onto a title the list already has, owner only [TASK-11]", async () => {
      const today = toISODate();
      const make = (title: string) => add(userA, { space: "personal", title, dueDate: today, isRecurring: false, recurrencePattern: "none" });
      await make("Call mom");
      const b = await make("Pay rent");
      authState.id = "";
      expect(await updateTodoAction({ id: b.id, title: "x" })).toEqual(refused(SIGNED_OUT));
      authState.id = userB;
      expect(await updateTodoAction({ id: b.id, title: "Hijacked" })).toEqual(refused("This task no longer exists."));
      authState.id = userA;
      succeeded(await updateTodoAction({ id: b.id, title: "call MOM" }));
      expect((await getDailyTodos(userA, "personal", today, today)).todos.map((t) => t.title).sort()).toEqual(["Call mom", "call MOM"]);
    });
  });
  describe("List order", () => {
    it("rejects a malformed repeat pattern", async () => {
      const task = { space: "personal", title: "Bad", dueDate: toISODate(), isRecurring: true };
      expect(await addTodoAction({ ...task, recurrencePattern: "weekly" })).toEqual(refused("Pick one of the options"));
      expect(await addTodoAction({ ...task, recurrencePattern: "weekly; drop" })).toEqual(refused("Pick one of the options"));
    });

    it("puts new tasks first and done tasks last, the most recently done first", async () => {
      const day = toISODate();
      const make = (title: string) => add(userA, { space: "personal", title, dueDate: day, isRecurring: false, recurrencePattern: "none" });
      const a = await make("A");
      const b = await make("B");
      await make("C");
      await new Promise((r) => setTimeout(r, 5));
      await make("D");
      await toggleTodo(userA, { id: a.id, isCompleted: true});
      await new Promise((r) => setTimeout(r, 5));
      await toggleTodo(userA, { id: b.id, isCompleted: true});
      const order = (await getDailyTodos(userA, "personal", day, day)).todos.map((t) => t.title);
      expect(order).toEqual(["D", "C", "B", "A"]);
    });

    it("carries an overdue task onto a today that has one with that name, and keeps both [TASK-11]", async () => {
      const today = toISODate();
      const yesterday = addDays(today, -1);
      const make = (title: string, dueDate: string) =>
        add(userA, { space: "personal", title, dueDate, isRecurring: false, recurrencePattern: "none" });
      const old = await make("Water plants", yesterday);
      await admin.query("UPDATE todos SET created_at = now() - interval '1 day' WHERE id = $1", [old.id]);
      const fresh = await make("water plants", today);
      const ids = (await getDailyTodos(userA, "personal", today, today)).todos.map((t) => t.id).sort();
      expect(ids).toEqual([old.id, fresh.id].sort());
      expect((await getDailyTodos(userA, "personal", yesterday, today)).todos).toEqual([]);
    });

    it("carries overdue tasks over 1 ms apart, the oldest due date first [TASK-12]", async () => {
      const today = toISODate();
      const make = async (title: string, days: number) => {
        const task = await add(userA, { space: "personal", title, dueDate: addDays(today, -days), isRecurring: false, recurrencePattern: "none" });
        await admin.query("UPDATE todos SET created_at = now() - make_interval(days => $2::int) WHERE id = $1", [task.id, days]);
        return task;
      };
      await make("Two days late", 2);
      await make("Five days late", 5);
      await make("One day late", 1);
      const { todos } = await getDailyTodos(userA, "personal", today, today);
      expect(todos.map((t) => t.title)).toEqual(["Five days late", "Two days late", "One day late"]);
      const placed = (await admin.query("SELECT title, placed_at FROM todos WHERE user_id = $1 ORDER BY placed_at DESC", [userA])).rows;
      const times = placed.map((r: { placed_at: Date }) => r.placed_at.getTime());
      expect(times[0] - times[1]).toBe(1);
      expect(times[1] - times[2]).toBe(1);
    });

    it("leaves alone a task another device ticks or carries over while the carry-over waits for its lock [TASK-12]", async () => {
      const today = toISODate();
      const yesterday = addDays(today, -1);
      const make = async (title: string) => {
        const task = await add(userA, { space: "personal", title, dueDate: yesterday, isRecurring: false, recurrencePattern: "none" });
        await admin.query("UPDATE todos SET created_at = now() - interval '1 day' WHERE id = $1", [task.id]);
        return task;
      };
      const ticked = await make("Ticked elsewhere");
      const carried = await make("Carried elsewhere");
      const placedThere = new Date("2026-01-01T00:00:00Z");
      // Another device ticks one task and carries the other over, and commits only once this page load's carry-over,
      // which picked both as overdue, waits on their row locks.
      const other = await admin.connect();
      // The page load ended, either way; it is caught when it starts, so a load that fails while the poll still runs is
      // never an unhandled rejection.
      let loaded: Promise<unknown> = Promise.resolve();
      try {
        await other.query("BEGIN");
        await other.query("UPDATE todos SET is_completed = true, completed_at = now() WHERE id = $1", [ticked.id]);
        await other.query("UPDATE todos SET due_date = $2, is_carried_over = true, placed_at = $3 WHERE id = $1", [
          carried.id,
          today,
          placedThere,
        ]);
        const load = getDailyTodos(userA, "personal", today, today);
        loaded = load.catch(() => {});
        await expect
          .poll(
            async () => {
              const { rows } = await admin.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
              );
              return rows[0].n;
            },
            { timeout: 10_000 },
          )
          .toBeGreaterThan(0);
        await other.query("COMMIT");
        await load;
      } finally {
        // A poll that timed out leaves the transaction open with both rows locked: it is rolled back (nothing after a
        // COMMIT), so the connection goes back to the pool clean and the waiting page load ends before the next test. A
        // connection that cannot roll back is closed instead (`release(err)`), which ends its transaction too.
        const failed = await other.query("ROLLBACK").then(
          () => undefined,
          (err: Error) => err,
        );
        other.release(failed);
        await loaded;
      }
      const row = async (id: string) =>
        (
          await admin.query("SELECT is_completed, is_carried_over, due_date::text AS due, placed_at FROM todos WHERE id = $1", [id])
        ).rows[0];
      // The ticked task stays done on its own day, not carried.
      expect(await row(ticked.id)).toMatchObject({ is_completed: true, is_carried_over: false, due: yesterday });
      // The task the other device carried keeps the place it gave it: it is not carried a second time.
      expect((await row(carried.id)).placed_at.getTime()).toBe(placedThere.getTime());
    });

    it("shows a daily task from its first day on, and keeps a task added to a past day there", async () => {
      const today = toISODate();
      const yesterday = addDays(today, -1);
      const habit = await add(userA, { space: "personal", title: "Floss", dueDate: today, isRecurring: true, recurrencePattern: "daily" });
      const late = await add(userA, { space: "personal", title: "Late", dueDate: yesterday, isRecurring: false, recurrencePattern: "none" });
      const titles = async (day: string) => (await getDailyTodos(userA, "personal", day, today)).todos.map((t) => t.title).sort();
      expect(await titles(yesterday)).toEqual(["Late"]);
      expect(await titles(today)).toEqual(["Floss"]);
      expect(await titles(addDays(today, 3))).toEqual(["Floss"]);
      expect(await titles(yesterday)).toEqual(["Late"]); // reading today did not carry it over
      expect(habit.id && late.id).toBeTruthy();
    });

    it("keeps all four lists apart: personal and business, Today and Daily", async () => {
      const today = toISODate();
      const spaces = ["personal", "business"] as const;
      for (const space of spaces) {
        for (const isRecurring of [false, true]) {
          succeeded(await addTodoAction({ space, title: "Plan", dueDate: today, isRecurring, recurrencePattern: isRecurring ? "daily" : "none" }));
        }
      }
      for (const space of spaces) {
        const { todos } = await getDailyTodos(userA, space, today, today);
        expect(todos.map((t) => t.isRecurring).sort()).toEqual([false, true]);
      }
      // Deleting the business one-off leaves the other three exactly as they were.
      const business = (await getDailyTodos(userA, "business", today, today)).todos.find((t) => !t.isRecurring)!;
      expect(succeeded(await deleteTodoAction(business.id)).deleted).toBe(true);
      expect((await getDailyTodos(userA, "business", today, today)).todos.map((t) => t.isRecurring)).toEqual([true]);
      expect((await getDailyTodos(userA, "personal", today, today)).todos).toHaveLength(2);
    });

    it("carries an overdue task onto a today whose Daily list has the same name", async () => {
      const today = toISODate();
      const yesterday = addDays(today, -1);
      const old = await add(userA, { space: "personal", title: "Water plants", dueDate: yesterday, isRecurring: false, recurrencePattern: "none" });
      await admin.query("UPDATE todos SET created_at = now() - interval '1 day' WHERE id = $1", [old.id]);
      await add(userA, { space: "personal", title: "water plants", dueDate: today, isRecurring: true, recurrencePattern: "daily" });
      const rows = (await getDailyTodos(userA, "personal", today, today)).todos;
      expect(rows.map((t) => t.isRecurring).sort()).toEqual([false, true]);
      expect(rows.some((t) => t.id === old.id)).toBe(true);
    });

  });

  describe("Daily tasks are one list, today's", () => {
    const today = toISODate();
    const yesterday = addDays(today, -1);
    const daily = (title: string, dueDate = today) =>
      add(userA, { space: "personal", title, dueDate, isRecurring: true, recurrencePattern: "daily" });
    const titlesOn = async (day: string) => (await getDailyTodos(userA, "personal", day, today)).todos.map((t) => t.title);
    const snapOf = async (id: string) => ({ ...(await getDailyTodos(userA, "personal", today, today)).todos.find((t) => t.id === id)!, reminderTime: null });

    it("edits in place: same id, same tick", async () => {
      const task = await daily("Walk", addDays(today, -5));
      await toggleTodo(userA, { id: task.id, isCompleted: true });
      const saved = await updateTodo(userA, { id: task.id, title: "Run", reminderTime: null });
      expect(saved).toMatchObject({ id: task.id, title: "Run" });
      expect(await titlesOn(today)).toEqual(["Run"]);
      expect((await getDailyTodos(userA, "personal", today, today)).todos[0].isCompleted).toBe(true);
    });

    it("ticks today, and the tick orders today's list only", async () => {
      const a = await daily("A");
      await daily("B");
      succeeded(await toggleTodoAction({ id: a.id, isCompleted: true, day: toISODate() }));
      expect((await getDailyTodos(userA, "personal", today, today)).todos.find((t) => t.id === a.id)?.isCompleted).toBe(true);
      expect(await titlesOn(today)).toEqual(["B", "A"]);
      await expect(toggleTodoAction({ id: (await daily("C", addDays(today, 3))).id, isCompleted: true, day: toISODate() })).resolves.toEqual(refused("This task is not due today."));
    });

    it("edit and delete actions: owner allowed, other user and anonymous denied", async () => {
      const task = await daily("Floss", addDays(today, -3));
      authState.id = userB;
      expect(await updateTodoAction({ id: task.id, title: "Hacked" })).toEqual(refused(TODO_GONE));
      expect(await deleteTodoAction(task.id)).toMatchObject({ deleted: false });
      expect(await restoreTodoAction({ ...(await snapOf(task.id)) })).toEqual(refused("This task could not be restored."));
      authState.id = "";
      expect(await updateTodoAction({ id: task.id, title: "x" })).toEqual(refused(SIGNED_OUT));
      expect(await deleteTodoAction(task.id)).toEqual(refused(SIGNED_OUT));
      authState.id = userA;
      expect(await titlesOn(today)).toEqual(["Floss"]); // nothing of A's changed
      succeeded(await updateTodoAction({ id: task.id, title: "Floss well" }));
      expect(await titlesOn(today)).toEqual(["Floss well"]);
    });

    it("deleting a task that ran before today marks it, and Undo gives back the same row", async () => {
      const task = await daily("Stretch", addDays(today, -4));
      await toggleTodo(userA, { id: task.id, isCompleted: true });
      const before = await snapOf(task.id);
      const rowBefore = (await admin.query("SELECT * FROM todos WHERE id = $1", [task.id])).rows[0];
      const answer = await deleteTodoAction(task.id);
      expect(answer).toMatchObject({ success: true, deleted: true });
      expect(await titlesOn(today)).toEqual([]);
      expect(await titlesOn(yesterday)).toEqual([]); // a marked task is on no day's list
      expect((await admin.query("SELECT count(*)::int AS n FROM todos WHERE id = $1 AND deleted_on IS NOT NULL", [task.id])).rows[0].n).toBe(1);

      succeeded(await restoreTodoAction({ ...before, completions: succeeded(answer).completions }));
      expect(await titlesOn(today)).toEqual(["Stretch"]);
      expect((await admin.query("SELECT * FROM todos WHERE id = $1", [task.id])).rows[0]).toEqual(rowBefore);
      expect((await admin.query("SELECT count(*)::int AS n FROM todos WHERE user_id = $1 AND title = 'Stretch'", [userA])).rows[0].n).toBe(1);
    });

    it("deleting a task that started today removes it, and Undo gives it back", async () => {
      const task = await daily("Read");
      await toggleTodo(userA, { id: task.id, isCompleted: true});
      const before = await snapOf(task.id);
      expect(await deleteTodo(userA, task.id)).not.toBeNull();
      expect(await deleteTodo(userB, task.id)).toBeNull();
      expect(await titlesOn(today)).toEqual([]);
      succeeded(await restoreTodoAction(before));
      expect(await snapOf(task.id)).toMatchObject({ isCompleted: true, completedAt: before.completedAt });
    });

    it("a tick counts for the order only on the day it was made", async () => {
      const a = await daily("A", addDays(today, -2));
      const b = await daily("B", addDays(today, -2));
      await admin.query("UPDATE todos SET created_at = now() - interval '1 hour', placed_at = now() - interval '1 hour' WHERE id = $1", [a.id]);
      await toggleTodo(userA, { id: b.id, isCompleted: true});
      expect(await titlesOn(today)).toEqual(["A", "B"]); // ticked goes down
      expect(await titlesOn(addDays(today, 1))).toEqual(["B", "A"]); // the tick does not order another day
      // A mark left by an earlier day is ignored today.
      await admin.query("UPDATE todos SET completed_at = now() - interval '2 days' WHERE id = $1", [a.id]);
      expect((await getDailyTodos(userA, "personal", today, today)).todos.find((t) => t.id === a.id)?.completedAt).toBeNull();
    });

    it("still refuses a change to a one-off task from before yesterday", async () => {
      const old = await add(userA, { space: "personal", title: "Old", dueDate: addDays(today, -3), isRecurring: false, recurrencePattern: "none" });
      await expect(updateTodoAction({ id: old.id, title: "New" })).resolves.toEqual(refused("Tasks can only be added or changed for today."));
      await expect(deleteTodoAction(old.id)).resolves.toEqual(refused("Tasks can only be added or changed for today."));
    });
  });
  describe("getTodoHistory [D-074]", () => {
    const today = toISODate();
    const stat = (user: string, space: string, day: string, done: number, total: number) =>
      admin.query("INSERT INTO todo_day_stats (user_id, space, day, done, total) VALUES ($1, $2, $3, $4, $5)", [user, space, day, done, total]);

    it("reads only the caller's rows, for both spaces, oldest first", async () => {
      await stat(userA, "personal", addDays(today, -2), 1, 2);
      await stat(userA, "business", addDays(today, -1), 3, 3);
      await stat(userA, "personal", addDays(today, -1), 2, 2);
      await stat(userB, "personal", addDays(today, -1), 0, 9);
      expect(await getTodoHistory(userA, today)).toEqual({
        personal: [
          { day: addDays(today, -2), done: 1, total: 2 },
          { day: addDays(today, -1), done: 2, total: 2 },
        ],
        business: [{ day: addDays(today, -1), done: 3, total: 3 }],
      });
      expect(await getTodoHistory(userB, today)).toEqual({
        personal: [{ day: addDays(today, -1), done: 0, total: 9 }],
        business: [],
      });
    });

    it("includes day 89 before today, excludes today and later, and carries in the last older row of each space", async () => {
      await stat(userA, "personal", addDays(today, -91), 1, 1);
      await stat(userA, "personal", addDays(today, -90), 2, 4);
      await stat(userA, "personal", addDays(today, -89), 3, 4);
      await stat(userA, "personal", today, 4, 4);
      await stat(userA, "personal", addDays(today, 1), 4, 4);
      await stat(userA, "business", addDays(today, -95), 1, 5);
      const h = await getTodoHistory(userA, today);
      expect(h.personal).toEqual([
        { day: addDays(today, -90), done: 2, total: 4 },
        { day: addDays(today, -89), done: 3, total: 4 },
      ]);
      expect(h.business).toEqual([{ day: addDays(today, -95), done: 1, total: 5 }]);
    });
  });
  describe("Today's frozen count of the Daily list [D-075]", () => {
    const today = toISODate();
    const yesterday = addDays(today, -1);
    const daily = (title: string, space: "personal" | "business" = "personal") =>
      add(userA, { space, title, dueDate: today, isRecurring: true, recurrencePattern: "daily", category: "other" });
    const rows = async () =>
      (await admin.query("SELECT user_id, space, day::text AS day, done, total FROM todo_day_stats ORDER BY space, day")).rows.map(
        (r) => [r.space, r.day, r.done, r.total],
      );

    it("upserts today's row of that space on add, tick, untick, delete and restore", async () => {
      const a = await daily("A");
      expect(await rows()).toEqual([["personal", today, 0, 1]]);
      const b = await daily("B");
      expect(await rows()).toEqual([["personal", today, 0, 2]]);
      await toggleTodo(userA, { id: a.id, isCompleted: true });
      expect(await rows()).toEqual([["personal", today, 1, 2]]);
      await toggleTodo(userA, { id: a.id, isCompleted: false });
      expect(await rows()).toEqual([["personal", today, 0, 2]]);
      await toggleTodo(userA, { id: b.id, isCompleted: true });
      const deleted = await deleteTodo(userA, b.id);
      expect(await rows()).toEqual([["personal", today, 0, 1]]);
      const input = restoreTodoSchema.parse({ ...b, isCompleted: true, completedAt: new Date(), completions: deleted!.completions });
      expect(await restoreTodo(userA, input)).not.toBeNull();
      expect(await rows()).toEqual([["personal", today, 1, 2]]);
      // The other space is untouched.
      await daily("Biz", "business");
      expect(await rows()).toEqual([
        ["business", today, 0, 1],
        ["personal", today, 1, 2],
      ]);
    });

    it("takes the per-user stats lock, so two ticks at once end with the right count", async () => {
      const [a, b] = [await daily("A"), await daily("B")];
      const holder = await admin.connect();
      const holderPid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`todo-stats:${userA}`]);
        let settled = false;
        // Awaited below; the empty catch only keeps a rejection meanwhile from going unhandled.
        const tick = toggleTodo(userA, { id: a.id, isCompleted: true }).then(() => (settled = true));
        tick.catch(() => undefined);
        // Wait until the tick is blocked on the lock held here (only this test's own backend, not another test's waits).
        await vi.waitFor(
          async () => {
            const { rows } = await admin.query(
              `WITH RECURSIVE blocked(pid) AS (
                 SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
                 UNION
                 SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
               )
               SELECT count(*) AS n FROM blocked`,
              [holderPid],
            );
            expect(Number(rows[0].n)).toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
        expect(settled).toBe(false); // waits for the lock before it counts
        await holder.query("COMMIT");
        await tick;
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        holder.release();
      }
      await Promise.all([toggleTodo(userA, { id: b.id, isCompleted: true }), toggleTodo(userA, { id: a.id, isCompleted: false })]);
      expect(await rows()).toEqual([["personal", today, 1, 2]]);
    });

    it("never changes a row of an earlier day", async () => {
      await admin.query("INSERT INTO todo_day_stats (user_id, space, day, done, total) VALUES ($1, 'personal', $2, 2, 5)", [userA, yesterday]);
      const a = await daily("A");
      await toggleTodo(userA, { id: a.id, isCompleted: true });
      await deleteTodo(userA, a.id);
      expect(await rows()).toEqual([
        ["personal", yesterday, 2, 5],
        ["personal", today, 0, 0],
      ]);
    });

    it("does not touch the stats for a one-off task", async () => {
      const t = await add(userA, { space: "personal", title: "Once", dueDate: today, isRecurring: false, recurrencePattern: "none" });
      await toggleTodo(userA, { id: t.id, isCompleted: true });
      await deleteTodo(userA, t.id);
      const input = restoreTodoSchema.parse({ ...t, isCompleted: false, completions: [] });
      await restoreTodo(userA, input);
      expect(await rows()).toEqual([]);
    });

    describe("a delete that keeps the past", () => {
      const habit = async (title = "Habit", dueDate = addDays(today, -5)) =>
        add(userA, { space: "personal", title, dueDate, isRecurring: true, recurrencePattern: "daily", category: "other" });
      const tickOn = (id: string, day: string) =>
        admin.query("INSERT INTO todo_completions (todo_id, user_id, day, completed_at) VALUES ($1, $2, $3, now())", [id, userA, day]);
      const tickDays = async (id: string) => (await admin.query("SELECT day::text AS day FROM todo_completions WHERE todo_id = $1 ORDER BY day", [id])).rows.map((r) => r.day);
      const row = async (id: string) => (await admin.query("SELECT deleted_on::text AS deleted_on, is_completed FROM todos WHERE id = $1", [id])).rows[0];

      it("marks a daily task with a past, keeps its earlier ticks and rows, and removes only today's tick", async () => {
        const a = await habit();
        await tickOn(a.id, addDays(today, -2));
        await tickOn(a.id, yesterday);
        await admin.query("INSERT INTO todo_day_stats (user_id, space, day, done, total) VALUES ($1, 'personal', $2, 1, 1)", [userA, yesterday]);
        await toggleTodo(userA, { id: a.id, isCompleted: true });
        expect(await tickDays(a.id)).toEqual([addDays(today, -2), yesterday, today]);

        const deleted = await deleteTodo(userA, a.id);
        expect(deleted!.completions.map((c) => c.day)).toEqual([today]);
        expect(await row(a.id)).toEqual({ deleted_on: today, is_completed: false });
        expect(await tickDays(a.id)).toEqual([addDays(today, -2), yesterday]);
        expect(await rows()).toEqual([
          ["personal", yesterday, 1, 1],
          ["personal", today, 0, 0],
        ]);
        expect(await findTodo(userA, a.id)).toBeUndefined();
        expect(await deleteTodo(userA, a.id)).toBeNull(); // already deleted
      });

      it("an edit of a marked task is refused like a hard-deleted one and changes nothing", async () => {
        const a = await habit("Keep me");
        await deleteTodo(userA, a.id);
        expect(await updateTodo(userA, { id: a.id, title: "Renamed", reminderTime: "08:30" })).toBeNull();
        expect((await admin.query("SELECT title FROM todos WHERE id = $1", [a.id])).rows[0].title).toBe("Keep me");
      });

      it("Undo clears the mark and brings the task and today's tick back", async () => {
        const a = await habit();
        const b = await habit("Other");
        await tickOn(a.id, yesterday);
        await toggleTodo(userA, { id: a.id, isCompleted: true });
        const before = (await findTodo(userA, a.id))!;
        const deleted = await deleteTodo(userA, a.id);
        expect(await rows()).toEqual([["personal", today, 0, 1]]);

        const input = restoreTodoSchema.parse({ ...before, isCompleted: true, completions: deleted!.completions });
        expect(await restoreTodo(userA, input)).toMatchObject({ id: a.id, title: "Habit" });
        expect(await row(a.id)).toEqual({ deleted_on: null, is_completed: true });
        expect(await tickDays(a.id)).toEqual([yesterday, today]);
        expect(await rows()).toEqual([["personal", today, 1, 2]]);
        expect((await getDailyTodos(userA, "personal", today, today)).todos.map((t) => [t.id, t.isCompleted]).sort()).toEqual(
          [[a.id, true], [b.id, false]].sort(),
        );
        expect(await restoreTodo(userA, input)).toBeNull(); // no longer marked: nothing to restore
      });

      it("Undo after midnight gives the delete day's tick back on that day and does not tick the new day", async () => {
        const a = await habit();
        await toggleTodo(userA, { id: a.id, isCompleted: true });
        const before = (await findTodo(userA, a.id))!;
        const tomorrow = addDays(today, 1);
        const deleted = await deleteTodo(userA, a.id, today);
        expect(await tickDays(a.id)).toEqual([]);
        await restoreTodo(userA, restoreTodoSchema.parse({ ...before, isCompleted: true, completions: deleted!.completions }), tomorrow);
        expect(await row(a.id)).toEqual({ deleted_on: null, is_completed: false });
        expect(await tickDays(a.id)).toEqual([today]);
        expect(await rows()).toEqual([
          ["personal", today, 0, 0],
          ["personal", tomorrow, 0, 1],
        ]);
      });

      it("Undo of an unticked task brings it back unticked", async () => {
        const a = await habit();
        const before = (await findTodo(userA, a.id))!;
        const deleted = await deleteTodo(userA, a.id);
        await restoreTodo(userA, restoreTodoSchema.parse({ ...before, completions: deleted!.completions }));
        expect(await row(a.id)).toEqual({ deleted_on: null, is_completed: false });
        expect(await tickDays(a.id)).toEqual([]);
        expect(await rows()).toEqual([["personal", today, 0, 1]]);
      });

      it("another user cannot delete or restore the owner's marked task", async () => {
        const a = await habit();
        const before = (await findTodo(userA, a.id))!;
        await deleteTodo(userA, a.id);
        const input = restoreTodoSchema.parse({ ...before, completions: [] });
        expect(await restoreTodo(userB, input)).toBeNull();
        expect((await row(a.id)).deleted_on).toBe(today);
      });

      it("deletes the row of a daily task created today and of a one-off task", async () => {
        const fresh = await daily("Fresh");
        const once = await add(userA, { space: "personal", title: "Once", dueDate: today, isRecurring: false, recurrencePattern: "none" });
        await toggleTodo(userA, { id: fresh.id, isCompleted: true });
        await deleteTodo(userA, fresh.id);
        await deleteTodo(userA, once.id);
        expect((await admin.query("SELECT id FROM todos")).rows).toEqual([]);
        expect((await admin.query("SELECT 1 FROM todo_completions")).rows).toEqual([]);
        // Undo still inserts it again.
        expect(await restoreTodo(userA, restoreTodoSchema.parse({ ...fresh, isCompleted: false, completions: [] }))).toMatchObject({ id: fresh.id });
      });

      it("a marked task is not listed, counted, ticked, edited or found, and does not block its title", async () => {
        const a = await habit("Same");
        const keep = await habit("Keep");
        await deleteTodo(userA, a.id);
        const day = await getDailyTodos(userA, "personal", today, today);
        expect(day.todos.map((t) => t.id)).toEqual([keep.id]);
        expect(day.stats).toEqual({ total: 1, completed: 0, percentage: 0 });
        expect(await findTodo(userA, a.id)).toBeUndefined();
        expect(await toggleTodo(userA, { id: a.id, isCompleted: true })).toBe(false);
        expect(await updateTodo(userA, { id: a.id, title: "Renamed", reminderTime: null })).toBeNull();
        expect(await tickDays(a.id)).toEqual([]);
        await habit("Same"); // the same title again
        expect(await rows()).toEqual([["personal", today, 0, 2]]);
        // Marked tasks are gone from every day's list; the new "Same" shows beside "Keep".
        expect((await getDailyTodos(userA, "personal", yesterday, today)).todos.map((t) => t.title).sort()).toEqual(["Keep", "Same"]);
      });
    });

    it("counts only the user's own tasks", async () => {
      await add(userB, { space: "personal", title: "B's", dueDate: today, isRecurring: true, recurrencePattern: "daily", category: "other" });
      await daily("A");
      expect((await admin.query("SELECT user_id, total FROM todo_day_stats ORDER BY total")).rows).toHaveLength(2);
      expect((await admin.query("SELECT total FROM todo_day_stats WHERE user_id = $1", [userA])).rows[0].total).toBe(1);
    });
  });
});

describe("Tasks: the reminders card's state [TASK-01]", () => {
  // A browser with push, notifications allowed, and a subscription or none.
  const browser = (subscription: object | null) => {
    vi.stubGlobal("window", { PushManager: class {} });
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => subscription } }) } });
  };
  afterAll(() => vi.unstubAllGlobals());

  it("is on only while this browser holds a push subscription, whatever the permission says", async () => {
    browser(null);
    expect(await remindersState()).toEqual({ supported: true, subscribed: false });
    browser({ endpoint: "https://push.example/1" });
    expect(await remindersState()).toEqual({ supported: true, subscribed: true });
  });

  it("is not offered in a browser without push", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {});
    expect(await remindersState()).toEqual({ supported: false, subscribed: false });
  });
});
