import type { HistoryEntry } from "./gym-progress";

// D-063: the Gym page sends its year of workout history in this compact form instead of nested objects (each exercise
// once, sets as short arrays) and the client rebuilds the same `HistoryEntry[]`. No zod and no server import: the
// client imports this file.

/** The load types a set can have, in wire order: a set's type goes over the wire as its index here. */
export const LOAD_TYPES = ["kg", "plates", "bodyweight"] as const;

/** `[reps, load, type]`, plus `plateKg` (D-054) as a 4th element when the set has one, and a 5th `1` (with `plateKg` null when it has none) for a Partial set. */
type WireSet = [number, number, number] | [number, number, number, number | null] | [number, number, number, number | null, 1];

export interface HistoryWire {
  /** Each exercise once: `[id, name]`. */
  exercises: [string, string][];
  /** The entries as they are, except that a session's exercises point into `exercises` by index. */
  sessions: (Omit<HistoryEntry, "exercises"> & { exercises: [number, WireSet[]][] })[];
}

export function encodeHistory(entries: HistoryEntry[]): HistoryWire {
  const exercises: [string, string][] = [];
  const index = new Map<string, number>();
  const indexOf = (id: string, name: string) => {
    const key = JSON.stringify([id, name]);
    let i = index.get(key);
    if (i === undefined) {
      i = exercises.push([id, name]) - 1;
      index.set(key, i);
    }
    return i;
  };
  const sessions = entries.map((s) => ({
    ...s,
    exercises: s.exercises.map((e): [number, WireSet[]] => [
      indexOf(e.id, e.name),
      e.sets.map((x): WireSet => {
        const type = LOAD_TYPES.indexOf(x.loadType as (typeof LOAD_TYPES)[number]);
        // A load type with no index would be lost on the way: fail loud so a new type is added to LOAD_TYPES.
        if (type < 0) throw new Error(`Unknown load type: ${x.loadType}`);
        if (x.isPartial) return [x.reps, x.load, type, x.plateKg, 1];
        return x.plateKg === null ? [x.reps, x.load, type] : [x.reps, x.load, type, x.plateKg];
      }),
    ]),
  }));
  return { exercises, sessions };
}

export function decodeHistory(wire: HistoryWire): HistoryEntry[] {
  return wire.sessions.map((s) => ({
    ...s,
    exercises: s.exercises.map(([i, sets]) => ({
      id: wire.exercises[i][0],
      name: wire.exercises[i][1],
      sets: sets.map(([reps, load, type, plateKg, partial]) => ({ reps, loadType: LOAD_TYPES[type], load, plateKg: plateKg ?? null, isPartial: partial === 1 })),
    })),
  }));
}
