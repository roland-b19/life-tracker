import { describe, expect, it } from "vitest";
import { decodeHistory, encodeHistory, LOAD_TYPES } from "@/lib/gym-history-wire";
import { addSetSchema } from "@/lib/validations/gym";
import type { HistoryEntry } from "@/lib/gym-progress";

type Set = HistoryEntry["exercises"][number]["sets"][number];
const set = (over: Partial<Set> = {}): Set => ({ reps: 8, loadType: "kg", load: 60, plateKg: null, isPartial: false, ...over });
const session = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: "s1",
  date: "2026-11-02",
  dayId: "d1",
  dayName: "Push",
  durationMinutes: 55,
  isDeload: false,
  exercises: [],
  progress: null,
  deloadWeek: false,
  ...over,
});

describe("the compact Gym history (D-063)", () => {
  it("round-trips kg, plates (with and without plateKg) and bodyweight sets", () => {
    const history = [
      session({
        exercises: [
          { id: "bench", name: "Bench press", sets: [set(), set({ reps: 6, load: 62.5 })] },
          { id: "press", name: "Leg press", sets: [set({ loadType: "plates", load: 7, plateKg: null }), set({ loadType: "plates", load: 8, plateKg: 10 })] },
          { id: "pullup", name: "Pull-up", sets: [set({ loadType: "bodyweight", load: 0 }), set({ loadType: "bodyweight", load: 5, reps: 5 })] },
        ],
        progress: { up: 2, same: 1, down: 0 },
      }),
    ];
    expect(decodeHistory(encodeHistory(history))).toEqual(history);
  });

  it("sends plateKg only when a set has one", () => {
    const wire = encodeHistory([session({ exercises: [{ id: "e", name: "E", sets: [set({ loadType: "plates", plateKg: null }), set({ loadType: "plates", plateKg: 12.5 })] }] })]);
    expect(wire.sessions[0].exercises[0][1]).toEqual([
      [8, 60, 1],
      [8, 60, 1, 12.5],
    ]);
  });

  it("sends a Partial set with a 5th element and keeps it Partial", () => {
    const history = [session({ exercises: [{ id: "e", name: "E", sets: [set({ isPartial: true }), set({ loadType: "plates", plateKg: 10, isPartial: true }), set()] }] })];
    const wire = encodeHistory(history);
    expect(wire.sessions[0].exercises[0][1]).toEqual([[8, 60, 0, null, 1], [8, 60, 1, 10, 1], [8, 60, 0]]);
    expect(decodeHistory(wire)).toEqual(history);
  });

  it("round-trips a session with no day and a deload week", () => {
    const history = [
      session({ id: "s2", dayId: null, dayName: null, durationMinutes: null }),
      session({ id: "s3", isDeload: true, deloadWeek: true, exercises: [{ id: "e", name: "E", sets: [set()] }] }),
    ];
    expect(decodeHistory(encodeHistory(history))).toEqual(history);
  });

  it("lists an exercise done in several sessions once", () => {
    const squat = (sets: Set[]) => ({ id: "squat", name: "Squat", sets });
    const history = [session({ id: "a", exercises: [squat([set()])] }), session({ id: "b", exercises: [squat([set({ load: 70 })])] })];
    const wire = encodeHistory(history);
    expect(wire.exercises).toEqual([["squat", "Squat"]]);
    expect(wire.sessions.map((s) => s.exercises[0][0])).toEqual([0, 0]);
    expect(decodeHistory(wire)).toEqual(history);
  });

  it("round-trips an empty history and a session without sets", () => {
    expect(decodeHistory(encodeHistory([]))).toEqual([]);
    const history = [session()];
    expect(decodeHistory(encodeHistory(history))).toEqual(history);
  });

  it("refuses a load type it has no index for, instead of losing it", () => {
    expect(() => encodeHistory([session({ exercises: [{ id: "e", name: "E", sets: [set({ loadType: "stone" })] }] })])).toThrow("stone");
  });

  it("has the load types the set schema accepts, in the same order", () => {
    expect([...LOAD_TYPES]).toEqual(addSetSchema.shape.loadType.options);
  });
});
