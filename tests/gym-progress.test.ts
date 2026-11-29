import { describe, expect, it } from "vitest";
import { dayProgress, deloadWeeksIn, exerciseSeries, progressSets, withProgress } from "@/lib/gym-progress";
import type { HistorySession, HistorySet } from "@/lib/gym";

const set = (date: string, load: number, over: Partial<HistorySet> = {}): HistorySet => ({
  date, sessionId: "s", isDeload: false, dayId: "d", dayName: "Push", exerciseId: "e1", exerciseName: "Bench",
  setOrder: 1, reps: 10, loadType: "kg", load, plateKg: null, isPartial: false, ...over,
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

describe("The Progress chart's measures (D-078)", () => {
  const series = (sets: HistorySet[], stat: "heaviest" | "e1rm" | "volume", measure: "kg" | "plates" | "reps" = "kg", plates: Record<string, number> = {}) =>
    exerciseSeries(sets, "e1", measure, rulesOf(sets, plates), stat);

  it("charts the best Epley estimate of each workout: load × (1 + reps / 30)", () => {
    const sets = [set("2026-11-02", 100, { reps: 5 }), set("2026-11-02", 90, { reps: 10 }), set("2026-11-09", 100, { reps: 1 })];
    // 100 × (1 + 5/30) = 116.67; 90 × (1 + 10/30) = 120 is the higher.
    expect(series(sets, "e1rm")).toEqual([{ date: "2026-11-02", value: 120 }, { date: "2026-11-09", value: 103.33 }]);
  });

  it("leaves out sets of more than 12 reps and Partial sets, so a workout with only those has no point", () => {
    const sets = [
      set("2026-11-02", 100, { reps: 12 }), set("2026-11-02", 200, { reps: 13 }), set("2026-11-02", 300, { reps: 3, isPartial: true }),
      set("2026-11-09", 50, { reps: 15 }),
    ];
    expect(series(sets, "e1rm")).toEqual([{ date: "2026-11-02", value: 140 }]);
  });

  it("sums load × reps over the workout's sets for Volume, Partial sets included", () => {
    const sets = [set("2026-11-02", 100, { reps: 5 }), set("2026-11-02", 80, { reps: 10 }), set("2026-11-02", 20, { reps: 6, isPartial: true }), set("2026-11-09", 50, { reps: 8 })];
    expect(series(sets, "volume")).toEqual([{ date: "2026-11-02", value: 1420 }, { date: "2026-11-09", value: 400 }]);
  });

  it("keeps Heaviest as it was and follows the units: plate sets in kg with a plate weight, else in plates", () => {
    const plateSets = [set("2026-11-02", 5, { loadType: "plates", reps: 6 }), set("2026-11-02", 4, { loadType: "plates", reps: 10 })];
    expect(series(plateSets, "heaviest", "plates")).toEqual([{ date: "2026-11-02", value: 5 }]);
    expect(series(plateSets, "volume", "plates")).toEqual([{ date: "2026-11-02", value: 70 }]);
    expect(series(plateSets, "volume", "kg", { e1: 10 })).toEqual([{ date: "2026-11-02", value: 700 }]);
    expect(series(plateSets, "e1rm", "kg", { e1: 10 })).toEqual([{ date: "2026-11-02", value: 60 }]);
  });

  it("leaves out deload weeks whole", () => {
    const sets = [set("2026-11-02", 100, { reps: 5 }), set("2026-11-09", 60, { reps: 5, isDeload: true })];
    expect(series(sets, "volume").map((p) => p.date)).toEqual(["2026-11-02"]);
  });

  it("carries Partial from the history and from the open workout into the series", () => {
    const history = [session("2026-11-02", { exercises: [{ id: "e1", name: "Bench", sets: [
      { reps: 5, loadType: "kg", load: 100, plateKg: null, isPartial: false },
      { reps: 5, loadType: "kg", load: 200, plateKg: null, isPartial: true },
    ] }] })];
    const open = {
      id: "o", date: "2026-11-09", isDeload: false,
      sets: [
        { exerciseId: "e1", setOrder: 1, reps: 5, loadType: "kg", loadValue: "100", extraKg: "0", isPartial: false },
        { exerciseId: "e1", setOrder: 2, reps: 5, loadType: "kg", loadValue: "200", extraKg: "0", isPartial: true },
      ],
    };
    const sets = progressSets(history, open, new Map([["e1", "Bench"]]));
    expect(sets.map((s) => s.isPartial)).toEqual([false, true, false, true]);
    expect(series(sets, "e1rm")).toEqual([{ date: "2026-11-02", value: 116.67 }, { date: "2026-11-09", value: 116.67 }]);
  });
});
