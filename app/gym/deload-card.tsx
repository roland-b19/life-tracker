"use client";

import { addDays, formatDMY, weekStart } from "@/lib/format-date";
import { DELOAD_ORDER } from "@/lib/rules";
import { useState } from "react";
import { Card, FormModal, SelectField, Toggle, type FormOpening } from "../components/blocks";
import { refusal } from "../components/forms";
import { EditButton } from "../components/lists";
import { undoWith, useToast } from "../components/toast";
import type { DeloadInfo } from "./types";
import { restoreDeloadWeeksAction, saveDeloadWeeksAction } from "@/actions/gym";

/**
 * The 10 weeks a deload select lists, from this week forward (step 1) or back (step -1), plus the week already chosen if
 * it is outside them. `today` is the server's day, so the server and the browser list the same weeks.
 */
function deloadOptions(today: string, step: 1 | -1, current: string, none: string) {
  const first = weekStart(today);
  const weeks = Array.from({ length: 10 }, (_, i) => addDays(first, 7 * step * i));
  if (current && !weeks.includes(current)) weeks.push(current);
  weeks.sort();
  return [{ value: "", label: none }, ...weeks.map((w) => ({ value: w, label: `${formatDMY(w)} - ${formatDMY(addDays(w, 6))}${w === first ? " (this week)" : ""}` }))];
}

/** What stops the deload weeks from being saved, in the server's words ("" when nothing does): the next after the last. */
export const deloadProblem = (last: string, next: string) => (last && next && next <= last ? DELOAD_ORDER : "");

/** Where the deload cycle stands, the "Deload session" switch, and the dialog that sets the last and next deload week. */
export function DeloadCard({
  today,
  deload,
  isDeloadMode,
  onDeloadMode,
  busy,
  workoutOpen,
}: {
  today: string; // the server's day
  deload: DeloadInfo;
  isDeloadMode: boolean;
  onDeloadMode: (on: boolean) => void;
  busy: boolean; // the Gym page's saving flag: the switch and Edit wait for the workout write
  workoutOpen: boolean; // a workout is open (running or paused): it keeps the deload choice it started with
}) {
  const { showToast } = useToast();
  const warn = (message: string) => showToast({ message, type: "warning" });
  const [open, setOpen] = useState(false);
  // Last and next deload week being edited (Sundays, "" for none).
  const [draft, setDraft] = useState({ last: "", next: "" });
  const [errorMsg, setErrorMsg] = useState("");

  async function save(e: React.FormEvent, { stillOpen, saved }: FormOpening) {
    e.preventDefault();
    const problem = deloadProblem(draft.last, draft.next);
    if (problem) {
      setErrorMsg(problem);
      return;
    }
    setErrorMsg("");
    // A refusal shows in the form while it is on screen, else as a toast.
    const refused = refusal(stillOpen, setErrorMsg, warn);
    const res = await saveDeloadWeeksAction({ last: draft.last || null, next: draft.next || null }).catch(() => null);
    if (!res?.success) return refused(res?.error ?? "Failed to save deload weeks");
    const { last, next, added, removed } = res;
    // What the server stored, not what was chosen: a Next that is this week or earlier is stored as a past week.
    saved({ last: last ?? "", next: next ?? "" });
    if (stillOpen()) setOpen(false);
    showToast({
      // Past deload weeks are history and stay: a Last cleared or moved earlier leaves the latest of them as Last.
      message: last && last !== (draft.last || null) && last !== draft.next ? `Saved. Past deload weeks stay: the last is ${formatDMY(last)}.` : "Saved deload weeks",
      type: "success",
      touches: [...added, ...removed].map((w) => `deload_weeks:${w}`),
      // Exactly the weeks that save removed come back and the ones it added go.
      onUndo: undoWith(
        showToast,
        () => restoreDeloadWeeksAction({ add: removed, remove: added }),
        (back) => (back && !back.success ? back.error : "Failed to undo the edit"),
      ),
    });
  }

  return (
    <>
      <Card
        id="deload-title"
        className="deload-card"
        title={deload.inDeloadWeek ? "Deload week chosen" : deload.isDeloadDue ? "Deload week due" : `Week ${deload.cycleWeek} of ${deload.cycleLength}`}
        sub={
          deload.inDeloadWeek || deload.isDeloadDue
            ? // D-038: the whole week, not only its deload workouts, is left out of progress.
              "Deload weeks stay out of the progress chart and the week-before comparisons."
            : deload.nextDeloadWeek
              ? `Deload starts ${formatDMY(deload.nextDeloadWeek)}.`
              : `${deload.cycleLength + 1 - deload.cycleWeek} ${deload.cycleLength + 1 - deload.cycleWeek === 1 ? "week" : "weeks"} until deload.`
        }
        end={
          <EditButton
            label="Edit deload weeks"
            disabled={busy}
            onClick={() => setOpen(true)}
          />
        }
      >
        {!workoutOpen && <Toggle label="Deload session" checked={isDeloadMode} disabled={busy} onChange={(e) => onDeloadMode(e.target.checked)} />}
      </Card>
      {/* Opened again while its save is out, also after the page was left, it waits for that save with the weeks it sent:
          a fresh opening would show the weeks from before it, and its Save would undo it (D-047). After the save, a fresh
          opening shows the weeks saved until the refresh brings them. */}
      <FormModal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Deload weeks"
        onSubmit={save}
        error={errorMsg}
        keepsOpening
        snapshot={() => draft}
        data={deload}
        onOpen={(sent) => {
          setErrorMsg("");
          setDraft(sent ?? { last: deload.lastDeloadWeek ?? "", next: deload.nextDeloadWeek ?? "" });
        }}
      >
        <p className="muted move-hint">Weeks run Sunday to Saturday. Week x of y counts from the last deload to the next one; with no next deload it counts 5 weeks.</p>
        <SelectField
          label="Last deload"
          value={draft.last}
          options={deloadOptions(today, -1, draft.last, "Not set")}
          onChange={(e) => setDraft((d) => ({ ...d, last: e.target.value }))}
        />
        <SelectField
          label="Next deload"
          value={draft.next}
          options={deloadOptions(today, 1, draft.next, "Not chosen")}
          onChange={(e) => setDraft((d) => ({ ...d, next: e.target.value }))}
        />
      </FormModal>
    </>
  );
}
