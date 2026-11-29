"use client";

import { weekday } from "@/lib/format-date";
import type { MuscleGroupKey } from "@/lib/gym-muscles";
import { decodeHistory, type HistoryWire } from "@/lib/gym-history-wire";
import { progressSets, type PlateWeights } from "@/lib/gym-progress";
import { recordSessionIds } from "@/lib/gym-records";
import { useMemo, useState } from "react";
import { Banner, Page, SmallButton } from "../components/blocks";
import { useFolded } from "../components/categories-card";
import { useServerState } from "../components/server-state";
import { ActiveWorkout } from "./active-workout";
import { CustomExercises, type CustomExercise } from "./custom-exercises";
import { DayEditor, type DiscardedEdit } from "./day-editor";
import { DeloadCard } from "./deload-card";
import { HistoryCard } from "./history-card";
import { MuscleExplorer } from "./muscle-map";
import { ProgressPanel } from "./progress-panel";
import { TrainingDays } from "./training-days";
import type { ActiveSessionData, DeloadInfo, LibraryExercise, SplitDay } from "./types";
import { formatClock, useWorkout } from "./use-workout";

interface GymClientProps {
  userName: string;
  /** The server's day, so the server and the browser render the same page (the browser's clock may differ). */
  today: string;
  plateWeights: PlateWeights;
  split: {
    id: string;
    name: string;
    days: SplitDay[];
  } | null;
  deload: DeloadInfo;
  /** The history in its compact form (D-063). */
  history: HistoryWire;
  exercises: LibraryExercise[];
  customExercises: CustomExercise[];
  openSession: ActiveSessionData | null;
  /** The refresh the server rendered this page for (`x-refresh` in `app/providers.tsx`); 0 when it is not a refresh. */
  refresh: number;
}

export function GymClient({ userName, today, plateWeights, split, deload, history: wireHistory, exercises, customExercises, openSession, refresh }: GymClientProps) {
  const days = split?.days ?? [];
  const [selectedDayId, setSelectedDayId] = useState<string>(() => {
    const todayMatch = days.find((d) => d.dayOfWeek === weekday(today));
    return todayMatch ? todayMatch.id : days[0]?.id ?? "";
  });
  // Follows the server: a deload week saved for this week turns it on without a reload; a tap still sets it by hand.
  const [isDeloadMode, setIsDeloadMode] = useServerState(deload.isDeloadDue || deload.inDeloadWeek);
  const [busy, setBusy] = useState(false); // one saving flag: every control on the page waits for the same write
  // The day being edited, as it was when the editor opened, and the discarded edits an Undo reopens it with.
  const [editing, setEditing] = useState<{ day: SplitDay; resume?: DiscardedEdit } | null>(null);
  const [isFolded, toggleFolded] = useFolded("gym");
  // The compact history is rebuilt once per payload; every reader below keeps reading `HistoryEntry[]` (D-063).
  const history = useMemo(() => decodeHistory(wireHistory), [wireHistory]);
  const w = useWorkout({ openSession, refresh, days, isDeloadMode, setBusy, selectDay: setSelectedDayId });
  const { activeSession, paused } = w;

  // The Progress tab draws from what the page already holds (history plus the workout in hand): no load, no skeleton.
  const progress = useMemo(
    () => progressSets(history, activeSession ?? paused, new Map(exercises.map((e) => [e.id, e.name]))),
    [history, activeSession, paused, exercises],
  );

  const records = useMemo(() => recordSessionIds(history, plateWeights), [history, plateWeights]);

  const currentDay = days.find((d) => d.id === selectedDayId);
  // The muscles the day on screen trains: the muscle map starts with them picked (it compares by content, so a new array each render is fine).
  const dayGroups = [...new Set(currentDay?.exercises.map((e) => e.muscleGroup))] as MuscleGroupKey[];

  return (
    <Page userName={userName}>
      <DeloadCard today={today} deload={deload} isDeloadMode={isDeloadMode} onDeloadMode={setIsDeloadMode} busy={busy} workoutOpen={Boolean(activeSession ?? paused)} />

      {activeSession ? (
        <ActiveWorkout w={w} day={days.find((d) => d.id === activeSession.splitDayId)} history={history} plateWeights={plateWeights} library={exercises} busy={busy} />
      ) : (
        <>
          {paused && (
            <Banner
              label="Workout in progress"
              className="resume-bar"
              title="Workout in progress"
              sub={`${paused.splitDayName || "Workout"} · ${paused.sets.length} ${paused.sets.length === 1 ? "set" : "sets"} logged · ${formatClock(w.clock)}`}
            >
              <SmallButton disabled={busy} onClick={(e) => w.resume(e.currentTarget)}>Resume</SmallButton>
            </Banner>
          )}
          <TrainingDays
            today={today}
            days={days}
            selectedId={selectedDayId}
            onSelect={setSelectedDayId}
            busy={busy}
            hasPaused={Boolean(paused)}
            history={history}
            onStart={w.start}
            onEdit={(day) => setEditing({ day })}
          />
          <ProgressPanel today={today} sets={progress} deloadWeeks={deload.weeks} plateWeights={plateWeights} />
          <MuscleExplorer dayGroups={dayGroups} planned={days.flatMap((d) => d.exercises.map((ex) => ({ ...ex, dayName: d.name })))} />
          <CustomExercises exercises={customExercises} fold={{ folded: isFolded("custom"), onToggle: () => toggleFolded("custom") }} />
          <HistoryCard history={history} records={records} />
        </>
      )}

      {/* One editor per day, mounted while the page shows the day, so it keeps its opening while its save is out (D-047). */}
      {days.map((day) => {
        const open = editing?.day.id === day.id ? editing : undefined;
        return (
          <DayEditor
            key={day.id}
            isOpen={Boolean(open)}
            day={open?.day ?? day}
            resume={open?.resume}
            exercises={exercises}
            onClose={() => setEditing(null)}
            onReopen={(resume) => setEditing({ day, resume })}
          />
        );
      })}
    </Page>
  );
}
