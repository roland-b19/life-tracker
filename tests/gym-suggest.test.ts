import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "@/lib/gym-progress";
import { GYM_LIMITS } from "@/lib/rules";
import { lastWorkout, suggestionText, suggestNextSet } from "@/lib/gym-suggest";

type S = { reps: number; loadType: string; load: number };
const entry = (date: string, sets: S[], over: Partial<HistoryEntry> = {}, id = "e1"): HistoryEntry => ({
  id: date, date, dayId: "d", dayName: "Push", durationMinutes: 50, isDeload: false, progress: null, deloadWeek: false,
  exercises: [{ id, name: "Lift", sets: sets.map((s) => ({ plateKg: null, isPartial: false, ...s })) }], ...over,
});
const kg = (reps: number, load: number): S => ({ reps, loadType: "kg", load });
const today = { date: "2026-11-29", isDeload: false, splitDayId: "d" };
const slot = { targetSets: 3, minReps: 5, maxReps: 8 };
const suggest = (history: HistoryEntry[], s = slot, session = today, id = "e1") => suggestNextSet(history, session, id, s);

describe("the next-set suggestion (D-076)", () => {
  it("raises the load one step and starts at min reps when every target set reached max reps", () => {
    expect(suggest([entry("2026-11-22", [kg(8, 80), kg(8, 80), kg(8, 80)])])).toEqual({ loadType: "kg", load: 82.5, reps: 5 });
  });

  it("keeps the load and adds a rep to the best reps at it while some set is under max reps", () => {
    expect(suggest([entry("2026-11-22", [kg(8, 80), kg(7, 80), kg(6, 80)])])).toEqual({ loadType: "kg", load: 80, reps: 8 });
    expect(suggest([entry("2026-11-22", [kg(6, 80), kg(5, 80), kg(5, 80)])])).toEqual({ loadType: "kg", load: 80, reps: 7 });
  });

  it("does not raise the load with fewer sets than the target, and counts only sets at the heaviest load", () => {
    expect(suggest([entry("2026-11-22", [kg(8, 80), kg(8, 80)])])).toEqual({ loadType: "kg", load: 80, reps: 8 });
    expect(suggest([entry("2026-11-22", [kg(8, 80), kg(8, 80), kg(8, 70), kg(8, 70)])])).toEqual({ loadType: "kg", load: 80, reps: 8 });
  });

  it("leaves partial sets out of the reference sets, as the records do", () => {
    const partial = { ...kg(8, 100), isPartial: true } as S;
    expect(suggest([entry("2026-11-22", [kg(8, 80), kg(8, 80), kg(8, 80), partial])])).toEqual({ loadType: "kg", load: 82.5, reps: 5 });
    expect(suggest([entry("2026-11-22", [kg(6, 80), partial])])).toEqual({ loadType: "kg", load: 80, reps: 7 });
    expect(suggest([entry("2026-11-22", [partial])])).toBeNull();
  });

  it("never goes below last time's load, whatever came before it", () => {
    expect(suggest([entry("2026-11-22", [kg(5, 70), kg(5, 60)]), entry("2026-11-15", [kg(8, 90)])])).toMatchObject({ load: 70 });
    expect(suggest([entry("2026-11-22", [kg(1, 70)])])).toMatchObject({ load: 70, reps: 2 });
  });

  it("steps a plates exercise by 1 plate and keeps decimals clean", () => {
    expect(suggest([entry("2026-11-22", [{ reps: 8, loadType: "plates", load: 6 }, { reps: 8, loadType: "plates", load: 6 }, { reps: 9, loadType: "plates", load: 6 }])])).toEqual({ loadType: "plates", load: 7, reps: 5 });
    expect(suggest([entry("2026-11-22", [kg(8, 22.6), kg(8, 22.6), kg(8, 22.6)])])).toMatchObject({ load: 25.1 });
  });

  it("adds a rep to a bodyweight exercise with no added weight, with no load, and adds 1.25 kg when it adds weight", () => {
    const bw = (reps: number, load: number): S => ({ reps, loadType: "bodyweight", load });
    expect(suggest([entry("2026-11-22", [bw(6, 0), bw(5, 0), bw(5, 0)])])).toEqual({ loadType: "bodyweight", load: 0, reps: 7 });
    expect(suggest([entry("2026-11-22", [bw(8, 0), bw(8, 0), bw(9, 0)])])).toEqual({ loadType: "bodyweight", load: 0, reps: 10 });
    expect(suggest([entry("2026-11-22", [bw(8, 10), bw(8, 10), bw(8, 10)])])).toEqual({ loadType: "bodyweight", load: 11.25, reps: 5 });
    expect(suggest([entry("2026-11-22", [bw(6, 10), bw(8, 10), bw(8, 10)])])).toEqual({ loadType: "bodyweight", load: 10, reps: 8 });
  });

  it("never suggests a load above the limit a set can be saved with", () => {
    expect(suggest([entry("2026-11-22", [kg(8, 999), kg(8, 999), kg(8, 999)])])).toEqual({ loadType: "kg", load: GYM_LIMITS.load, reps: 5 });
    // At the limit the load cannot go up, so the reps hold: never fewer than last time.
    expect(suggest([entry("2026-11-22", [kg(8, 1000), kg(8, 1000), kg(8, 1000)])])).toEqual({ loadType: "kg", load: GYM_LIMITS.load, reps: 8 });
  });

  it("follows the unit of last time's last set", () => {
    expect(suggest([entry("2026-11-22", [kg(8, 80), { reps: 6, loadType: "plates", load: 5 }])])).toEqual({ loadType: "plates", load: 5, reps: 7 });
  });

  it("is none the first time, in a deload workout, and for an exercise only done in the future", () => {
    expect(suggest([])).toBeNull();
    expect(suggest([entry("2026-11-22", [kg(5, 80)], {}, "other")])).toBeNull();
    expect(suggest([entry("2026-11-22", [kg(5, 80)])], slot, { ...today, isDeload: true })).toBeNull();
    expect(suggest([entry("2026-11-29", [kg(5, 80)])])).toBeNull();
  });

  it("skips deload sessions: the suggestion comes from the last normal one", () => {
    const history = [entry("2026-11-22", [kg(5, 40)], { isDeload: true }), entry("2026-11-15", [kg(5, 80)])];
    expect(suggest(history)).toEqual({ loadType: "kg", load: 80, reps: 6 });
    expect(suggest([history[0]])).toBeNull();
  });

  it("a swapped-in exercise is suggested from its own history and the slot's rep range", () => {
    const history = [entry("2026-11-22", [kg(10, 30), kg(10, 30), kg(10, 30)], {}, "sub"), entry("2026-11-22", [kg(5, 80)])];
    expect(suggest(history, { targetSets: 3, minReps: 8, maxReps: 10 }, today, "sub")).toEqual({ loadType: "kg", load: 32.5, reps: 8 });
  });

  it("says what it suggests in the app's number format", () => {
    expect(suggestionText({ loadType: "kg", load: 82.5, reps: 8 })).toBe("Suggested: 82,5 kg × 8");
    expect(suggestionText({ loadType: "plates", load: 7, reps: 5 })).toBe("Suggested: 7 plates × 5");
    expect(suggestionText({ loadType: "bodyweight", load: 0, reps: 7 })).toBe("Suggested: BW × 7");
    expect(suggestionText({ loadType: "bodyweight", load: 11.25, reps: 5 })).toBe("Suggested: BW + 11,25 kg × 5");
  });
});

describe("the workout 'Last time' and the suggestion read (D-079)", () => {
  const history = [entry("2026-11-25", [kg(5, 40)], { isDeload: true, dayId: "d" }), entry("2026-11-20", [kg(5, 70)], { dayId: "x" }), entry("2026-11-13", [kg(5, 80)], { dayId: "d" })];
  it("skips deload sessions and prefers the same routine day, any day otherwise", () => {
    expect(lastWorkout(history, today, "e1")?.date).toBe("2026-11-13");
    expect(lastWorkout(history, { date: today.date, splitDayId: "none" }, "e1")?.date).toBe("2026-11-20");
    expect(lastWorkout([history[0]], today, "e1")).toBeUndefined();
  });
});
