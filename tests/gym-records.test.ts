import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "@/lib/gym-progress";
import { bestByExercise, isRecord, recordSessionIds, recordSetIds, type RecordSet } from "@/lib/gym-records";

type S = { reps: number; loadType: string; load: number; plateKg?: number | null; isPartial?: boolean };
const entry = (date: string, sets: S[], over: Partial<HistoryEntry> = {}, id = "e1"): HistoryEntry => ({
  id: date, date, dayId: "d", dayName: "Push", durationMinutes: 50, isDeload: false, progress: null, deloadWeek: false,
  exercises: [{ id, name: "Lift", sets: sets.map((s) => ({ plateKg: null, isPartial: false, ...s })) }], ...over,
});
const kg = (reps: number, load: number, isPartial = false): S => ({ reps, loadType: "kg", load, isPartial });
const set = (s: S, exerciseId = "e1"): RecordSet => ({ exerciseId, plateKg: null, isPartial: false, ...s });
const NO_PLATES = {};
const history = [entry("2026-11-22", [kg(6, 80), kg(8, 70)]), entry("2026-11-15", [kg(5, 75)])];
const best = bestByExercise(history, NO_PLATES);

describe("isRecord (D-077)", () => {
  it("is a record above the best load, or with more reps at a load done before", () => {
    expect(isRecord(set(kg(1, 82.5)), best, NO_PLATES)).toBe(true);
    expect(isRecord(set(kg(7, 80)), best, NO_PLATES)).toBe(true);
    expect(isRecord(set(kg(9, 70)), best, NO_PLATES)).toBe(true); // a lighter load with more reps than ever at it
  });

  it("is not a record when it ties, is lighter, or is a load never done before and below the best", () => {
    expect(isRecord(set(kg(6, 80)), best, NO_PLATES)).toBe(false);
    expect(isRecord(set(kg(8, 70)), best, NO_PLATES)).toBe(false);
    expect(isRecord(set(kg(20, 60)), best, NO_PLATES)).toBe(false);
  });

  it("is never a record for a Partial set, nor the first time an exercise is done, and Partial sets are no best", () => {
    expect(isRecord(set({ ...kg(6, 100), isPartial: true }), best, NO_PLATES)).toBe(false);
    expect(isRecord(set(kg(6, 100), "other"), best, NO_PLATES)).toBe(false);
    const withPartial = bestByExercise([entry("2026-11-22", [kg(6, 80), kg(10, 120, true)])], NO_PLATES);
    expect(isRecord(set(kg(6, 90)), withPartial, NO_PLATES)).toBe(true);
  });

  it("leaves a deload session out of the best", () => {
    const b = bestByExercise([entry("2026-11-22", [kg(6, 80)]), entry("2026-11-15", [kg(6, 120)], { isDeload: true })], NO_PLATES);
    expect(isRecord(set(kg(6, 85)), b, NO_PLATES)).toBe(true);
  });

  it("compares in one unit: plates with a weight count as kg, plates without one stay plates, bodyweight by its added kg or reps", () => {
    const plates = (reps: number, load: number, plateKg: number | null = null): S => ({ reps, loadType: "plates", load, plateKg });
    const bw = (reps: number, load: number): S => ({ reps, loadType: "bodyweight", load });
    const b = bestByExercise([entry("2026-11-22", [plates(8, 6, 10), kg(8, 55)]), entry("2026-11-15", [plates(8, 6)], {}, "p"), entry("2026-11-08", [bw(8, 0), bw(8, 5)], {}, "dip")], NO_PLATES);
    expect(isRecord(set(plates(1, 6.5, 10)), b, NO_PLATES)).toBe(true); // 65 kg beats the 60 kg of 6 plates
    expect(isRecord(set(plates(1, 5.5, 10)), b, NO_PLATES)).toBe(false);
    expect(isRecord(set(plates(1, 7), "p"), b, NO_PLATES)).toBe(true);
    expect(isRecord(set(bw(8, 0), "dip"), b, NO_PLATES)).toBe(false); // ties the 8 reps at 0 added kg
    expect(isRecord(set(bw(9, 0), "dip"), b, NO_PLATES)).toBe(true); // one rep more at 0 added kg
    expect(isRecord(set(bw(1, 7.5), "dip"), b, NO_PLATES)).toBe(true);
    expect(isRecord(set(bw(9, 5), "dip"), b, NO_PLATES)).toBe(true);
    // A plate weight known only by the exercise's current setting counts too
    expect(isRecord(set(plates(1, 7)), bestByExercise([entry("2026-11-22", [plates(8, 6)])], { e1: 10 }), { e1: 10 })).toBe(true);
  });
});

describe("recordSetIds (the open workout)", () => {
  const open = (sets: { id: string; reps: number; load: string; isPartial?: boolean }[], isDeload = false) => ({
    isDeload,
    sets: sets.map((s, i) => ({ id: s.id, exerciseId: "e1", setOrder: i + 1, reps: s.reps, loadType: "kg", loadValue: s.load, extraKg: "0", isPartial: s.isPartial ?? false })),
  });

  it("marks the first set to beat the best, not the equal ones after it, and counts earlier sets of the workout", () => {
    const ids = recordSetIds(open([{ id: "a", reps: 6, load: "82.5" }, { id: "b", reps: 6, load: "82.5" }, { id: "c", reps: 6, load: "85" }, { id: "d", reps: 20, load: "90", isPartial: true }]), history, NO_PLATES);
    expect([...ids]).toEqual(["a", "c"]);
  });

  it("marks nothing in a deload workout", () => {
    expect(recordSetIds(open([{ id: "a", reps: 6, load: "100" }], true), history, NO_PLATES).size).toBe(0);
  });
});

describe("recordSessionIds (History)", () => {
  it("marks the workouts that beat everything before them, oldest first, and never the first one", () => {
    const h = [entry("2026-11-22", [kg(6, 80)]), entry("2026-11-15", [kg(6, 80)]), entry("2026-11-08", [kg(6, 70)])];
    expect([...recordSessionIds(h, NO_PLATES)]).toEqual(["2026-11-15"]);
  });

  it("never marks a deload workout nor lets it set a best", () => {
    const h = [entry("2026-11-22", [kg(6, 75)]), entry("2026-11-15", [kg(6, 200)], { isDeload: true }), entry("2026-11-08", [kg(6, 70)])];
    expect([...recordSessionIds(h, NO_PLATES)]).toEqual(["2026-11-22"]);
  });
});
