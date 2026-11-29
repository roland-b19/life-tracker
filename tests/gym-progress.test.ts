import { describe, expect, it } from "vitest";
import { dayProgress, deloadWeeksIn, withProgress } from "@/lib/gym-progress";
import type { HistorySession, HistorySet } from "@/lib/gym";

const set = (date: string, load: number, over: Partial<HistorySet> = {}): HistorySet => ({
  date, sessionId: "s", isDeload: false, dayId: "d", dayName: "Push", exerciseId: "e1", exerciseName: "Bench",
  setOrder: 1, reps: 10, loadType: "kg", load, plateKg: null, ...over,
});
const rulesOf = (sets: HistorySet[], plates: Record<string, number> = {}) => ({ plates, deload: deloadWeeksIn([], sets) });
const session = (date: string, over: Partial<HistorySession> = {}): HistorySession => ({
  id: date, date, dayId: "d", dayName: "Push", durationMinutes: 50, isDeload: false, exercises: [], ...over,
});

describe("History's week comparison (D-079, D-038)", () => {
  it("counts the exercises that went up, stayed and went down in best kg against the week before", () => {
    const sets = [
      set("2026-11-02", 100), set("2026-11-02", 40, { exerciseId: "e2" }), set("2026-11-02", 30, { exerciseId: "e3" }), set("2026-11-02", 20, { exerciseId: "e4" }),
      set("2026-11-09", 105), set("2026-11-09", 40, { exerciseId: "e2" }), set("2026-11-09", 25, { exerciseId: "e3" }), set("2026-11-09", 22, { exerciseId: "e4" }),
    ];
    const weeks = dayProgress(sets, "d", rulesOf(sets));
    expect(weeks.map((w) => w.counts)).toEqual([null, { up: 2, same: 1, down: 1 }]);
  });

  it("uses the best kg of the week, and an exercise not done the week before does not count", () => {
    const sets = [set("2026-11-02", 100), set("2026-11-04", 90), set("2026-11-09", 100), set("2026-11-09", 50, { exerciseId: "new" })];
    expect(dayProgress(sets, "d", rulesOf(sets)).map((w) => w.counts)).toEqual([null, { up: 0, same: 1, down: 0 }]);
  });

  it("leaves a deload week out whole: the week after compares with the week before it", () => {
    const sets = [set("2026-11-02", 100), set("2026-11-09", 60, { isDeload: true }), set("2026-11-12", 70), set("2026-11-16", 110)];
    const weeks = dayProgress(sets, "d", rulesOf(sets));
    expect(weeks.map((w) => w.week)).toEqual(["2026-11-01", "2026-11-15"]);
    expect(weeks.map((w) => w.counts)).toEqual([null, { up: 1, same: 0, down: 0 }]);
  });

  it("compares a bodyweight exercise by its added kg and leaves out one with none; plate sets count in kg", () => {
    const bw = (date: string, load: number, over: Partial<HistorySet> = {}) => set(date, load, { exerciseId: "dip", loadType: "bodyweight", ...over });
    const sets = [
      bw("2026-11-02", 5), bw("2026-11-09", 10),
      bw("2026-11-02", 0, { exerciseId: "pull" }), bw("2026-11-09", 0, { exerciseId: "pull", reps: 12 }),
      set("2026-11-02", 5, { exerciseId: "press", loadType: "plates" }), set("2026-11-09", 5, { exerciseId: "press", loadType: "plates" }),
    ];
    expect(dayProgress(sets, "d", rulesOf(sets, { press: 10 })).map((w) => w.counts)).toEqual([null, { up: 1, same: 1, down: 0 }]);
  });

  it("gives each past workout its week's counts; none for a first week, a deload week or a session with no day", () => {
    const sets = [set("2026-11-02", 100), set("2026-11-09", 60, { isDeload: true }), set("2026-11-11", 65), set("2026-11-16", 110)];
    const [first, deload, sameWeek, after, noDay] = withProgress(
      [session("2026-11-02"), session("2026-11-09", { isDeload: true }), session("2026-11-11"), session("2026-11-16"), session("2026-11-17", { dayId: null })],
      sets,
      rulesOf(sets),
    );
    expect(first).toMatchObject({ progress: null, deloadWeek: false });
    expect(deload).toMatchObject({ progress: null, deloadWeek: true });
    expect(sameWeek).toMatchObject({ progress: null, deloadWeek: true });
    expect(after).toMatchObject({ progress: { up: 1, same: 0, down: 0 }, deloadWeek: false });
    expect(noDay.progress).toBeNull();
  });
});
