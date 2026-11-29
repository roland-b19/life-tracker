"use client";

import type { HistoryEntry, PlateWeights } from "@/lib/gym-progress";
import { recordSetIds } from "@/lib/gym-records";
import { GYM_LIMITS } from "@/lib/rules";
import { Badge, Card, Field, SmallButton } from "../components/blocks";
import { ListBox } from "../components/lists";
import { ExerciseLogger, startInput, suggestionFor } from "./exercise-logger";
import type { SessionChange } from "@/lib/gym";
import type { ExerciseItem, LibraryExercise, SplitDay, WorkoutItem, WorkoutSetData } from "./types";
import { formatClock, type useWorkout } from "./use-workout";

/**
 * The exercises of a workout with no day (older data), taken from its own sets, never from the day picked on the
 * page: each one's target is what was logged.
 */
export function setExercises(sets: WorkoutSetData[]): ExerciseItem[] {
  const ids = [...new Set(sets.map((s) => s.exerciseId))];
  return ids.map((exerciseId, orderIndex) => {
    const own = sets.filter((s) => s.exerciseId === exerciseId);
    const reps = own.map((s) => s.reps);
    return {
      id: exerciseId,
      exerciseId,
      exerciseName: own[0].exerciseName ?? "Exercise",
      muscleGroup: own[0].muscleGroup ?? "other",
      equipmentType: own[0].equipmentType ?? "barbell",
      targetSets: own.length,
      minReps: Math.min(...reps),
      maxReps: Math.max(...reps),
      orderIndex,
    };
  });
}

const plain = (e: ExerciseItem, moved = false): WorkoutItem => ({ ...e, slotExerciseId: null, swappedFrom: null, moved });

/**
 * The exercises of the open workout in the order the screen lists them (D-080): the day's, each swapped one replaced by
 * its substitute (the slot's target and rep range) with the original's sets, if any, kept under it; then the exercises
 * only the sets name; then the ones moved to the end, in the order they were moved. Without a day, the sets' own.
 */
export function workoutItems(day: SplitDay | undefined, sets: WorkoutSetData[], changes: SessionChange[]): WorkoutItem[] {
  if (!day) return setExercises(sets).map((e) => plain(e));
  const change = new Map(changes.map((c) => [c.exerciseId, c]));
  const substitutes = new Set(changes.flatMap((c) => (c.swap ? [c.swap.exerciseId] : [])));
  const group = (slot: ExerciseItem): WorkoutItem[] => {
    const c = change.get(slot.exerciseId);
    const own: WorkoutItem = { ...slot, slotExerciseId: slot.exerciseId, swappedFrom: null, moved: !!c?.moved };
    if (!c?.swap) return [own];
    const { exerciseId, exerciseName, muscleGroup, equipmentType } = c.swap;
    const swapped = { ...own, exerciseId, exerciseName, muscleGroup, equipmentType, swappedFrom: slot.exerciseName };
    const before = setExercises(sets.filter((s) => s.exerciseId === slot.exerciseId)).map((e) => plain(e, own.moved));
    return [swapped, ...before];
  };
  const groups = day.exercises.map(group);
  const rest = setExercises(sets.filter((s) => !day.exercises.some((e) => e.exerciseId === s.exerciseId) && !substitutes.has(s.exerciseId))).map((e) => plain(e));
  const movedOrder = changes.filter((c) => c.moved).map((c) => c.exerciseId);
  const slotOf = (g: WorkoutItem[]) => g[0].slotExerciseId ?? "";
  return [
    ...groups.filter((g) => !g[0].moved).flat(),
    ...rest,
    ...movedOrder.flatMap((id) => groups.filter((g) => slotOf(g) === id).flat()),
  ];
}

/**
 * Scrolls a control that has just appeared into view, clear of the phone's tab bar (its `scroll-margin-bottom`). One
 * function for every render, so React calls it when the control appears, not on each tick of the clock.
 */
const showAboveTabBar = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/**
 * The workout in hand: its exercises with their set forms, the server's clock with Pause and Resume, the notes, and
 * Finish, Exit or Cancel. `day` is the workout's own day; a workout without one lists the exercises of its sets, and
 * so does an exercise left the day with sets logged in this workout (they stay on screen, deletable).
 */
export function ActiveWorkout({ w, day, history, plateWeights, library, busy }: { w: ReturnType<typeof useWorkout>; day: SplitDay | undefined; history: HistoryEntry[]; plateWeights: PlateWeights; library: LibraryExercise[]; busy: boolean }) {
  const session = w.activeSession;
  if (!session) return null;
  const items = workoutItems(day, session.sets, session.changes);
  const taken = items.map((e) => e.exerciseId);
  const records = recordSetIds(session, history, plateWeights);
  const running = session.timer.running;
  return (
    <Card
      id="active-session-title"
      title={session.splitDayName || "Workout session"}
      actions={
        <>
          {session.isDeload && <Badge kind="rest">Deload</Badge>}
          <span className={`session-timer number-tabular${running ? "" : " paused"}`} role="timer" aria-label="Workout time">
            {formatClock(w.clock)}
          </span>
          <SmallButton disabled={busy} onClick={(e) => w.toggleTimer(e.currentTarget)}>
            {running ? "Pause" : "Resume"}
          </SmallButton>
        </>
      }
    >
      <ListBox wash className="entries">
        {items.map((exercise) => {
          const id = exercise.exerciseId;
          const input = w.inputStates[id] || startInput(exercise, suggestionFor(exercise, session, history));
          const editing = w.edit && session.sets.find((s) => s.id === w.edit?.id && s.exerciseId === id);
          const edit = w.edit && editing ? { set: editing, input: w.edit.input } : null;
          return (
            <ExerciseLogger
              key={exercise.exerciseId}
              exercise={exercise}
              session={session}
              history={history}
              records={records}
              library={library}
              taken={taken}
              input={input}
              edit={edit}
              open={w.openEx.includes(id)}
              busy={busy}
              onToggle={() => w.setOpenEx((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))}
              onPatch={(change) =>
                edit
                  ? w.setEdit({ id: edit.set.id, input: { ...edit.input, ...change } })
                  : w.setInputStates((prev) => ({ ...prev, [id]: { ...input, ...change } }))
              }
              onLog={(spot) => (edit ? w.saveEdit(spot) : w.logSet(exercise, input, spot))}
              onEditSet={w.startEdit}
              onCancelEdit={() => w.setEdit(null)}
              onDeleteSet={(set, spot) => w.deleteSet(set, spot)}
              onSwap={(to, spot) => w.swap(exercise, to, spot)}
              onSwapBack={(spot) => w.swapBack(exercise, spot)}
              onMove={(moved, spot) => w.move(exercise, moved, spot)}
            />
          );
        })}
      </ListBox>

      <div className="session-footer">
        <Field
          label="Session notes (optional)"
          type="text"
          maxLength={GYM_LIMITS.sessionNotes}
          disabled={busy}
          value={w.sessionNotes}
          onChange={(e) => w.setSessionNotes(e.target.value)}
          onBlur={() => void w.saveNotes()}
        />
        <div className="session-actions">
          <button type="button" className="secondary" disabled={busy} onClick={(e) => w.finish(e.currentTarget)}>
            Finish workout
          </button>
          {w.confirmCancel ? (
            <>
              <span className="muted">Delete this workout and its sets?</span>
              <button type="button" className="secondary" disabled={busy} onClick={() => w.setConfirmCancel(false)}>
                Keep
              </button>
              <button ref={showAboveTabBar} type="button" className="danger" disabled={busy} onClick={(e) => w.cancel(e.currentTarget)}>
                Delete
              </button>
            </>
          ) : (
            <>
              <button type="button" className="secondary" disabled={busy} onClick={(e) => w.exit(e.currentTarget)}>
                Exit, finish later
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => w.setConfirmCancel(true)}>
                Cancel workout
              </button>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}
