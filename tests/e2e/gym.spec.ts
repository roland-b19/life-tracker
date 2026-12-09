import { NOTHING_TO_SAVE } from "../../src/lib/validations/common";
import {
  alreadyExists,
  GYM_LIMITS,
  NOTES_CHANGED,
  TWO_DECIMALS,
  WORKOUT_ENDED_ELSEWHERE,
  WORKOUT_FINISHED,
  WORKOUT_GONE,
  ZERO_LOAD,
} from "../../src/lib/rules";
import { randomUUID } from "node:crypto";
import { seedUpperLowerSplit } from "../split-fixture";
import { expect, type Browser, type Locator, type Page, type Request } from "@playwright/test";
import { addDays, formatDMY, toISODate, weekStart } from "../../src/lib/format-date";
import {
  andSettle,
  asOwner,
  burst,
  center,
  changeAnswers,
  countWrites,
  dismissToast,
  expectNoSeriousViolations,
  headIsQuiet,
  holdRefreshes,
  holdWrites,
  hydrationWarnings,
  loseAnswerOnce,
  installStoppedClock,
  isRefresh,
  newDevice,
  onNewConnection,
  pauseClock,
  refreshesDone,
  settled,
  signedInUserId,
  signInThroughForm,
  test,
  toast,
  undoIn,
} from "./helpers";

// The tests run on the owner's routine, the Upper / Lower 5-Day split (`openGym` gives each page's user the fixture,
// `scripts/upper-lower-split.cjs`); a new account starts with an empty routine (D-051). The day the page selects at
// load depends on the date and some days are rest days, so the spec always picks a day by its name, never by the date.
const DAY = "Upper (chest)"; // Sunday; 7 exercises, the first is "Incline barbell press" (a barbell: its load is in kg)
const EXERCISE = "Incline barbell press";
const FLY = "Cable fly (push down)"; // the second exercise of DAY
// The set line in the workout card, in the app's number format (D-037).
const SET_LINE = /Set 1: 5 × 60 kg/;

// Pages whose user already has the routine.
const withRoutine = new WeakSet<Page>();

// Gives the page's user the Upper / Lower routine, once per page. A fresh test database has no exercise catalog yet
// ("no-catalog"): the Gym page seeds it when it loads, so load it once and seed again.
async function giveRoutine(page: Page) {
  if (withRoutine.has(page)) return;
  const userId = await signedInUserId(page);
  if ((await asOwner((admin) => seedUpperLowerSplit(admin, userId))) === "no-catalog") {
    await page.goto("/gym");
    await expect(page.getByRole("region", { name: "Training days" })).toBeVisible();
    await asOwner((admin) => seedUpperLowerSplit(admin, userId));
  }
  withRoutine.add(page);
}

async function openGym(page: Page) {
  await giveRoutine(page);
  await page.goto("/gym");
  await expect(page).toHaveURL(/\/gym$/);
  await expect(page.getByRole("region", { name: "Training days" })).toBeVisible();
}

// Leaves the Gym page for the Wishlist by the main navigation and comes back, on a page clock installed by the test.
async function leaveAndReturn(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main Navigation" });
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await page.clock.runFor(10_000);
  await expect(page).toHaveURL(/\/wishlist$/);
  await nav.getByRole("link", { name: "Gym" }).click();
  await page.clock.runFor(10_000);
  await expect(page).toHaveURL(/\/gym$/);
}

// The day's button in "Training days" (its name starts with the weekday; the Start buttons' names do not).
async function pickDay(page: Page, name: string) {
  const escaped = name.replace(/[()]/g, "\\$&");
  const button = page.getByRole("region", { name: "Training days" }).getByRole("button", { name: new RegExp(`^[A-Z][a-z]+day .*${escaped}$`) });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name })).toBeVisible();
}

// The workout card shows the start, with no toast; Cancel workout takes it back (D-066). Shift ends Start's tap burst
// (D-043): the next step may tap a button of the card on the spot Start had.
async function startWorkout(page: Page, name: string) {
  await andSettle(page, () => page.getByRole("region", { name: "Training days" }).getByRole("button", { name: `Start ${name}`, exact: true }).click());
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await page.keyboard.press("Shift");
}

// Opens the exercise (a closed exercise shows no set form) and logs one set of 5 reps at 60 kg; reps start at the day's
// minimum, so the set is inside its target and shows no toast (D-066).
async function logSet(page: Page) {
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Value").fill("60");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.locator(".toast-item")).toHaveCount(0);
  // Ends Log set's tap burst (D-043): the next step may scroll its button onto the spot Log set had on screen.
  await page.keyboard.press("Shift");
}

const banner = (page: Page) => page.getByRole("region", { name: "Workout in progress" });

// Another device of the page's user, on the Gym page: a browser of its own, since pages of one browser share the app's
// BroadcastChannel (D-034) and a write in one refreshes the others at once. Its clock stands still from before the page
// loads, so it refreshes nothing by itself either: it shows what it loaded and its own writes, as a device that has not
// refreshed yet does.
// Close it with `other.context().close()`.
async function otherDevice(browser: Browser, page: Page) {
  const other = await (await newDevice(browser, page)).newPage();
  await installStoppedClock(other);
  await openGym(other);
  return other;
}
const history = (page: Page) => page.getByRole("region", { name: "History" });

// The refresh the last answer left due, on screen on a page whose clock stands still (`otherDevice`'s), with the clock
// moved only as far as the refresh needs: 1 s for its timer (600 ms after the answer), then one frame (16 ms) at a time
// until <head> has been quiet for a whole frame. A toast stays 5 s of the page's clock, so it cannot run out however
// long the server takes to render the refresh, or the page to commit it. A plain loop, not `expect.poll`: under load the
// page's main thread was seen busy for more than the 15 s an expect allows, right after the refresh committed.
async function refreshOnStoppedClock(page: Page) {
  const refreshed = page.waitForResponse((r) => isRefresh(page, r.request()));
  await page.clock.runFor(1000);
  await (await refreshed).finished();
  let quiet = false;
  const done = page.evaluate(headIsQuiet).then(() => void (quiet = true));
  while (!quiet) await page.clock.runFor(16);
  await done;
}

// Tests tagged @a11y run on every project (desktop and phone width, dark and light); the rest run on desktop only, because only the
// axe scan depends on the width and the color scheme (see playwright.config.ts).
test("the Gym page has no serious violations, also with a day's editor open and a workout started", { tag: "@a11y" }, async ({ signedInPage: page }) => {
  await openGym(page);
  await expectNoSeriousViolations(page);

  await pickDay(page, DAY);
  await page.getByRole("button", { name: `Edit ${DAY}` }).click();
  await expect(page.getByRole("dialog", { name: "Edit Sunday" })).toBeVisible();
  await expectNoSeriousViolations(page);
  await page.getByRole("dialog", { name: "Edit Sunday" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog", { name: "Edit Sunday" })).toBeHidden();

  await startWorkout(page, DAY);
  await expectNoSeriousViolations(page);
});

// D-051: a new account starts with an empty routine: seven rest days, nothing to start, the shared catalog to pick from.
test("a new account's routine has seven rest days and no Start button, and the exercise list holds the catalog", async ({ signedInPage: page }) => {
  await page.goto("/gym");
  const days = page.getByRole("region", { name: "Training days" });
  await expect(days).toBeVisible();
  await expect(days.locator("button[aria-pressed]")).toHaveCount(7);
  await expect(page.getByRole("button", { name: /^Start/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit Rest" }).click();
  const editor = page.getByRole("dialog", { name: /^Edit / });
  await editor.getByLabel("Rest day").uncheck();
  await expect(editor.getByText("No exercises yet.")).toBeVisible();
  await expect(editor.locator("option", { hasText: EXERCISE })).toHaveCount(1);
  await expect(editor.locator("option", { hasText: FLY })).toHaveCount(1);
});

test("a signed-in user starts a workout, logs a set and finishes it, each taken back, also after a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  await expect(page.getByText("No finished workouts yet.")).toBeVisible();

  // Start shows no toast; Cancel workout takes it back to the list, with nothing left after a reload (D-066).
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByRole("region", { name: "Training days" })).toBeVisible();
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
  await openGym(page);
  await expect(banner(page)).toBeHidden();

  // Start again and log a set, with no toast; the set's Delete takes it away, logging again brings it back.
  await startWorkout(page, DAY);
  await logSet(page);
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(page.getByText(SET_LINE)).toBeHidden();
  await expect(page.getByText("Removed set 1")).toBeVisible();
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(SET_LINE)).toBeVisible();
  // The new set is the next write: it takes the delete's Undo toast away (D-066).
  await expect(toast(page, "Removed set 1")).toHaveCount(0);

  // Finish: the workout goes to History. Undo reopens it, also after a reload.
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await openGym(page);
  await expect(banner(page).getByText(`${DAY} · 1 set logged`)).toBeVisible();
  await expect(history(page).getByText("0 workouts", { exact: true })).toBeVisible();

  // Resume and finish for good: still in History after a reload, with its set.
  await banner(page).getByRole("button", { name: "Resume" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  await openGym(page);
  await expect(banner(page)).toBeHidden();
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
  await history(page).getByRole("button", { name: new RegExp(DAY.replace(/[()]/g, "\\$&")) }).click();
  await expect(history(page).getByText(EXERCISE, { exact: true })).toBeVisible();
  await expect(history(page).getByText("5 × 60 kg")).toBeVisible();
});

// D-079: the small workout fixes: one Start, "2/2" sets against the target, "(failure)", the Deload switch hidden and
// "Done" for a day finished this week.
test("a training day has one Start, the workout shows its sets against the target and the failure set says so, and a finished day shows Done", async ({
  signedInPage: page,
}) => {
  await openGym(page);
  await expect(page.getByRole("button", { name: `Start ${DAY}`, exact: true })).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Training days" }).getByText("Done", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Deload session" })).toBeVisible();

  await startWorkout(page, DAY);
  await expect(page.getByRole("checkbox", { name: "Deload session" })).toHaveCount(0);
  const exercise = page.locator(".workout-exercise-card").filter({ has: page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }) });
  await expect(exercise.getByText("0/2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Value").fill("60");
  await page.getByLabel("True failure (0 RIR)").check();
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await page.keyboard.press("Shift");
  await expect(exercise.getByText("1/2", { exact: true })).toBeVisible();
  await expect(page.getByText(/Set 1: 5 × 60 kg \(failure\)/)).toBeVisible();

  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  await openGym(page);
  await expect(page.getByRole("checkbox", { name: "Deload session" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Training days" }).getByText("Done", { exact: true })).toHaveCount(1);
});

test("a signed-in user cancels a workout and its sets, with Undo, also after a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);

  // Cancel asks first; Keep leaves the workout as it was.
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await expect(page.getByText("Delete this workout and its sets?")).toBeVisible();
  await page.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByText("Delete this workout and its sets?")).toBeHidden();
  await expect(page.getByText(SET_LINE)).toBeVisible();

  // Delete: the workout and its set are gone; Undo brings both back, also after a reload.
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();
  await expect(page.getByRole("region", { name: "Training days" })).toBeVisible();
  await expect(page.getByText("No finished workouts yet.")).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await openGym(page);
  await expect(banner(page).getByText(`${DAY} · 1 set logged`)).toBeVisible();

  // Cancel it for good: nothing is left after a reload.
  await banner(page).getByRole("button", { name: "Resume" }).click();
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();
  await openGym(page);
  await expect(banner(page)).toBeHidden();
  await expect(page.getByText("No finished workouts yet.")).toBeVisible();
});

const exerciseName = () => `E2E lift ${randomUUID().slice(0, 8)}`;

// Opens the day's editor.
async function openEditor(page: Page) {
  await pickDay(page, DAY);
  await page.getByRole("button", { name: `Edit ${DAY}` }).click();
  const editor = page.getByRole("dialog", { name: "Edit Sunday" });
  await expect(editor).toBeVisible();
  return editor;
}

// A routine row's drag handle in the day editor.
const dragHandle = (editor: Locator, name: string) => editor.getByRole("button", { name: `Drag ${name} to reorder` });

// Creates an exercise from the open editor: "Create and add" puts it into the routine being edited, as row `row`, with
// no toast (D-066). Shift ends the tap burst (D-043): the next step may tap a button on the spot "Create and add" had.
async function createExercise(page: Page, editor: Locator, name: string, row: number) {
  await editor.getByRole("button", { name: "New exercise" }).click();
  await editor.getByLabel("New exercise").fill(name);
  await andSettle(page, () => editor.getByRole("button", { name: "Create and add" }).click(), `"name":"${name}"`);
  await expect(editor.getByText(`${row}. ${name}`)).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await page.keyboard.press("Shift");
}

const mine = (page: Page) => page.getByRole("region", { name: "My exercises" });

// Makes custom exercises no routine uses: created in the editor, taken off the routine again, and the editor closed with
// Escape. The day is as it was, so closing shows no "Changes discarded", and the exercises stay (only Cancel deletes them).
async function customExercises(page: Page, names: string[]) {
  const editor = await openEditor(page);
  for (const [i, name] of names.entries()) await createExercise(page, editor, name, 8 + i);
  for (const name of names) await editor.getByRole("button", { name: `Remove ${name}` }).click();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  for (const name of names) await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
}

test("a signed-in user adds an exercise to a training day, with Undo, also after a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  const name = exerciseName();
  const editor = await openEditor(page);
  await createExercise(page, editor, name, 8);

  // Save the day: the routine lists the exercise, also after a reload.
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(page.getByText(`Saved "${DAY}"`)).toBeVisible();
  const routine = page.getByRole("region", { name: DAY });
  await expect(routine.getByText(`8. ${name}`)).toBeVisible();
  await openGym(page);
  await pickDay(page, DAY);
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeVisible();

  // Edit again, save and Undo: the old routine is back, also after a reload.
  await page.getByRole("button", { name: `Edit ${DAY}` }).click();
  const again = page.getByRole("dialog", { name: "Edit Sunday" });
  await again.getByRole("button", { name: `Remove ${name}` }).click();
  await expect(again.getByText(`8. ${name}`)).toBeHidden();
  await andSettle(page, () => again.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(again).toBeHidden();
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeHidden();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click(), `"name":"${DAY}"`);
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeVisible();
  await openGym(page);
  await pickDay(page, DAY);
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeVisible();
});

// D-040, D-047: the new exercise's form makes its id when it opens, so Create and add again after a lost answer sends
// the same exercise, which the server answers with the row the first add made: it goes into the routine, once.
test("Create and add again after a lost answer adds the new exercise to the routine once", async ({ signedInPage: page }) => {
  await openGym(page);
  const name = exerciseName();
  const editor = await openEditor(page);
  await editor.getByRole("button", { name: "New exercise" }).click();
  await editor.getByLabel("New exercise").fill(name);
  await loseAnswerOnce(page, `"name":"${name}"`);
  await editor.getByRole("button", { name: "Create and add" }).click();
  await expect(page.getByText("Couldn't confirm the change. Reloaded.")).toBeVisible();
  await expect(editor.getByText("Failed to add exercise")).toBeVisible();
  // The refresh after the lost answer brings the exercise the first add made, a little after the refresh's answer: once
  // the editor lists it, the name check would refuse the name as taken, unless it skips this form's own id.
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await expect(editor.locator("option", { hasText: name })).toHaveCount(1);

  // Shift ends the tap burst (D-043): this tap is a second one, on purpose.
  await page.keyboard.press("Shift");
  await andSettle(page, () => editor.getByRole("button", { name: "Create and add" }).click(), `"name":"${name}"`);
  await expect(editor.getByText(`8. ${name}`)).toBeVisible();
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeVisible();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT count(*)::int AS n FROM exercises WHERE user_id = $1 AND name = $2", [userId, name]));
  expect(rows).toEqual([{ n: 1 }]);
});

// D-040, D-047: each opening of the new exercise's form makes its own id, so a second exercise made in the same editor
// is a new row, not the first one sent again. The name check still refuses a name that is really taken (a custom
// exercise made here, or a default one), and sends nothing.
test("two new exercises made in one editor opening are two rows, and a taken name is still refused", async ({ signedInPage: page }) => {
  await openGym(page);
  const [a, b] = [exerciseName(), exerciseName()];
  const editor = await openEditor(page);
  await createExercise(page, editor, a, 8);
  await createExercise(page, editor, b, 9);

  await editor.getByRole("button", { name: "New exercise" }).click();
  await editor.getByLabel("New exercise").fill(a);
  const writes = countWrites(page);
  await editor.getByRole("button", { name: "Create and add" }).click();
  await expect(editor.getByText(alreadyExists(a))).toBeVisible();
  await editor.getByLabel("New exercise").fill(EXERCISE);
  // Ends the tap burst (D-043): this tap is a second one, on purpose.
  await page.keyboard.press("Shift");
  await editor.getByRole("button", { name: "Create and add" }).click();
  await expect(editor.getByText(alreadyExists(EXERCISE))).toBeVisible();
  await settled(page);
  expect(writes).toHaveLength(0);
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT name FROM exercises WHERE user_id = $1 AND name = ANY($2) ORDER BY name", [userId, [a, b]]),
  );
  expect(rows.map((r: { name: string }) => r.name)).toEqual([a, b].sort());
});

test("a signed-in user creates and deletes a custom exercise, with Undo, also after a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  const name = exerciseName();

  // Created in the editor and closed without saving the day: the exercise exists on its own and "My exercises" lists it.
  await customExercises(page, [name]);
  await openGym(page);
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();

  // Delete, then Undo the delete: the same exercise comes back, also after a reload. The row leaves and the toast
  // shows before the answer (D-047).
  const release = await holdWrites(page);
  await mine(page).getByRole("button", { name: `Delete ${name}` }).click();
  await expect(mine(page).getByText(name, { exact: true })).toBeHidden();
  await expect(page.getByText(`Removed "${name}"`)).toBeVisible();
  await andSettle(page, () => release());
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
  await openGym(page);
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();

  // Delete for good: it is gone after a reload.
  await andSettle(page, () => mine(page).getByRole("button", { name: `Delete ${name}` }).click());
  await expect(mine(page).getByText("No custom exercises yet.")).toBeVisible();
  await openGym(page);
  await expect(mine(page).getByText("No custom exercises yet.")).toBeVisible();
});

test("a signed-out visit to the Gym page signs in through the form and comes back to it", async ({ page }) => {
  await signInThroughForm(page, "/gym", (page) => expect(page.getByRole("region", { name: "Training days" })).toBeVisible());
});

// Renames a custom exercise in its Edit form. The closed form's Save lay over the list, so Shift ends the Save's tap burst
// (D-043): the next step is not a second tap of it.
async function renameExercise(page: Page, from: string, to: string) {
  await mine(page).getByRole("button", { name: `Edit ${from}` }).click();
  const form = page.getByRole("dialog", { name: "Edit exercise" });
  await form.getByLabel("Name", { exact: true }).fill(to);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${to}"`);
  await expect(form).toBeHidden();
  await page.keyboard.press("Shift");
}

// One Undo toast at a time (D-066): a newer change's toast replaces the older one, about the same exercise or another,
// so the older Undo never writes over the newer change. An Undo toast has no timer, so the clock runs as it is.
test("a newer custom exercise toast replaces the older one", async ({ signedInPage: page }) => {
  const [a, b] = [exerciseName(), exerciseName()];
  const [a2, b2] = [`${a} renamed`, `${b} renamed`];
  await openGym(page);
  await customExercises(page, [a, b]);

  // The same exercise: rename a, then delete it.
  await renameExercise(page, a, a2);
  await expect(undoIn(page, `Saved "${a2}"`)).toBeVisible();
  await andSettle(page, () => mine(page).getByRole("button", { name: `Delete ${a2}` }).click());
  await expect(undoIn(page, `Removed "${a2}"`)).toBeVisible();
  await expect(toast(page, `Saved "${a2}"`)).toHaveCount(0);

  // Another exercise: renaming b replaces the delete of a's toast.
  await renameExercise(page, b, b2);
  await expect(undoIn(page, `Saved "${b2}"`)).toBeVisible();
  await expect(toast(page, `Removed "${a2}"`)).toHaveCount(0);
});

// A double tap with the page's clock standing still (`page.clock`, installed before the page opens): the second tap comes
// after the first write's answer (see `burst`), and a slow answer from the dev server would otherwise outlast the tap burst
// (BURST_MS), which a real double tap, 40 ms apart, never waits for.
async function stillBurst(page: Page, spot: { x: number; y: number }) {
  await pauseClock(page);
  const writes = await burst(page, spot);
  await page.clock.resume();
  return writes;
}

// A Delete acts once per tap burst (D-043): the second tap neither deletes again nor deletes the row that slid up under it.
test("a double tap on a custom exercise's Delete deletes that one exercise only", async ({ signedInPage: page }) => {
  // The list is sorted by name within a muscle group, so a comes first and b slides up into its place.
  const id = randomUUID().slice(0, 8);
  const [a, b] = [`E2E lift A ${id}`, `E2E lift B ${id}`];
  await page.clock.install();
  await openGym(page);
  await customExercises(page, [a, b]);
  // Chromium's scroll anchoring, which iPhone Safari does not have, would scroll the page instead of letting b slide up;
  // and the page is left 100 px short of its end, so the shorter list does not pull the page up under the finger.
  await page.addStyleTag({ content: "* { overflow-anchor: none }" });
  const remove = mine(page).getByRole("button", { name: `Delete ${a}` });
  await page.evaluate(() => window.scrollTo(0, Math.max(0, document.documentElement.scrollHeight - window.innerHeight - 100)));
  await expect(remove).toBeInViewport();
  const removeAt = center(await remove.boundingBox());
  expect(await stillBurst(page, removeAt)).toBe(1);
  await expect(page.getByText(`Removed "${a}"`)).toBeVisible();
  await expect(mine(page).getByText(b, { exact: true })).toBeVisible();
  // b's Delete is where the second tap landed: the guard, not a miss, kept it.
  const slid = center(await mine(page).getByRole("button", { name: `Delete ${b}` }).boundingBox());
  expect(Math.abs(slid.y - removeAt.y)).toBeLessThan(10);
  await openGym(page);
  await expect(mine(page).getByText(b, { exact: true })).toBeVisible();
  await expect(mine(page).getByText(a, { exact: true })).toBeHidden();
});

test("a double tap on the day editor's Save saves once", async ({ signedInPage: page }) => {
  const name = `Upper ${randomUUID().slice(0, 8)}`;
  await page.clock.install();
  await openGym(page);
  const editor = await openEditor(page);
  await editor.getByLabel("Name", { exact: true }).fill(name);
  const save = editor.getByRole("button", { name: "Save" });
  await save.scrollIntoViewIfNeeded();
  expect(await stillBurst(page, center(await save.boundingBox()))).toBe(1);
  await expect(editor).toBeHidden();
  await expect(page.getByText(`Saved "${name}"`)).toBeVisible();
});

// FormModal owns each opening (D-047): a Gym form's save lost after its Cancel says so in a toast, not in the form opened
// next, which is its own opening: its Save is free and the late answer leaves what is typed in it. Before, the Gym page's
// saving flag (or the form's own) kept the form, or the button that opens it, waiting for the first save. A form that
// keeps its opening while its save is out (`keepsOpening`: the day editor, the deload form, the custom exercise form)
// would wait for that save if opened again before the answer, so it is opened again after it.
async function lostAfterCancel(
  page: Page,
  o: { open: () => Promise<Locator>; type: (form: Locator, n: 1 | 2) => Promise<void>; held: string; failed: string; keepsOpening?: boolean },
) {
  const release = await holdWrites(page, o.held);
  let form = await o.open();
  await o.type(form, 1);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  const lose = async () => {
    await release(true);
    await expect(toast(page, o.failed)).toBeVisible();
  };
  if (o.keepsOpening) await lose();
  form = await o.open();
  await o.type(form, 2);
  if (!o.keepsOpening) await lose();
  await expect(form).toBeVisible();
  await expect(form.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(form.getByRole("alert")).toHaveCount(0);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await expect(form).toBeHidden();
}

test("a day save lost after Cancel shows as a toast, and the editor opened again saves its own edits [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  const name = (n: number) => `Upper ${n} ${randomUUID().slice(0, 8)}`;
  const names = [name(1), name(2)];
  await lostAfterCancel(page, {
    open: () => openEditor(page),
    type: async (editor, n) => {
      const field = editor.getByLabel("Name", { exact: true });
      await field.fill(names[n - 1]);
      if (n === 2) await expect(field).toHaveValue(names[1]);
    },
    held: `"name":"${names[0]}"`,
    failed: "Failed to save day",
    keepsOpening: true,
  });
  await expect(page.getByText(`Saved "${names[1]}"`)).toBeVisible();
  await expect(page.getByRole("button", { name: `Edit ${names[1]}` })).toBeVisible();
});

test("a deload weeks save lost after Cancel shows as a toast, and the form opened again saves its own choice [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  await lostAfterCancel(page, {
    open: async () => {
      await page.getByRole("button", { name: "Edit deload weeks" }).click();
      const dialog = page.getByRole("dialog", { name: "Deload weeks" });
      await expect(dialog).toBeVisible();
      return dialog;
    },
    type: async (dialog, n) => {
      const select = dialog.getByLabel(n === 1 ? "Last deload" : "Next deload");
      const thisWeek = await select.getByRole("option", { name: /\(this week\)$/ }).textContent();
      await select.selectOption({ label: thisWeek! });
    },
    held: `"last":"`,
    failed: "Failed to save deload weeks",
    keepsOpening: true,
  });
  await expect(page.getByText("Saved deload weeks")).toBeVisible();
});

// The day editor and the deload form keep their opening while its save is out (D-047, `keepsOpening`): opened again
// before the answer, the form waits as the same opening (Save says "Saving...", the fields are disabled) and the answer
// closes it. A form opened afresh would show the day or the weeks as they were, and its Save would undo the first one.
test("the day editor opened again while its save is out waits for it, and the save's change stays [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  const userId = await signedInUserId(page);
  const sets = async () =>
    (
      await asOwner((admin) =>
        admin.query(
          `SELECT r.target_sets FROM workout_split_day_exercises r JOIN workout_split_days d ON d.id = r.split_day_id
           JOIN exercises e ON e.id = r.exercise_id WHERE d.user_id = $1 AND d.name = $2 AND e.name = $3`,
          [userId, DAY, EXERCISE],
        ),
      )
    ).rows.map((r) => r.target_sets);
  expect(await sets()).toEqual([2]);
  const writes = countWrites(page, `"name":"${DAY}"`);
  const release = await holdWrites(page, `"name":"${DAY}"`);
  let editor = await openEditor(page);
  await editor.getByLabel("Sets", { exact: true }).first().fill("5");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toBeHidden();

  editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toBeDisabled();
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
  await release();
  await expect(editor).toBeHidden();
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
  expect(await sets()).toEqual([5]);
  expect(writes).toHaveLength(1);

  // Opened after the answer and its refresh, it is a new opening with the saved day.
  await refreshesDone(page);
  editor = await openEditor(page);
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
});

// The kept opening shows what it sent, so a refusal leaves the typed edits in the editor for the owner to fix or save
// again; before, it showed the day as saved, under the refusal.
test("the day editor opened again while its save is out shows what it sent, and keeps it when the save is refused [D-047]", async ({
  signedInPage: page,
}) => {
  await openGym(page);
  const name = `Upper ${randomUUID().slice(0, 8)}`;
  const release = await holdWrites(page, `"name":"${name}"`);
  let editor = await openEditor(page);
  await editor.getByLabel("Name", { exact: true }).fill(name);
  await editor.getByLabel("Sets", { exact: true }).first().fill("5");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toBeHidden();

  editor = await openEditor(page);
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(editor.getByLabel("Name", { exact: true })).toBeDisabled();
  await release(true);
  await expect(editor.getByRole("alert")).toHaveText("Failed to save day");
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(editor.getByLabel("Name", { exact: true })).toBeEnabled();
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
  // The held route still drops a save with that name, so the owner's fix gives the day another one.
  await editor.getByLabel("Name", { exact: true }).fill(`${name} B`);
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${name} B"`);
  await expect(editor).toBeHidden();
  await expect(toast(page, `Saved "${name} B"`)).toBeVisible();
});

test("the deload form opened again while its save is out waits for it, and the save's week stays [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  const userId = await signedInUserId(page);
  const weeks = async () =>
    (await asOwner((admin) => admin.query("SELECT week_start::text AS week FROM deload_weeks WHERE user_id = $1", [userId]))).rows.map((r) => r.week);
  const thisWeek = weekStart(toISODate());
  expect(await weeks()).toEqual([]);
  const writes = countWrites(page, `"last":`);
  const release = await holdWrites(page, `"last":"${thisWeek}"`);
  const edit = page.getByRole("button", { name: "Edit deload weeks" });
  const dialog = page.getByRole("dialog", { name: "Deload weeks" });
  await edit.click();
  await dialog.getByLabel("Last deload").selectOption(thisWeek);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  await edit.click();
  await expect(dialog.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(dialog.getByLabel("Last deload")).toBeDisabled();
  // It shows the week it sent, not the weeks from before the save.
  await expect(dialog.getByLabel("Last deload")).toHaveValue(thisWeek);
  await release();
  await expect(dialog).toBeHidden();
  await expect(toast(page, "Saved deload weeks")).toBeVisible();
  expect(await weeks()).toEqual([thisWeek]);
  expect(writes).toHaveLength(1);

  // Opened after the answer and its refresh, it is a new opening with the saved week.
  await refreshesDone(page);
  await edit.click();
  await expect(dialog.getByLabel("Last deload")).toHaveValue(thisWeek);
  await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("a custom exercise save lost after Cancel shows as a toast, and the form opened again saves its own name [D-047]", async ({ signedInPage: page }) => {
  const names = [exerciseName(), exerciseName(), exerciseName()];
  await openGym(page);
  await customExercises(page, [names[0]]);
  await lostAfterCancel(page, {
    open: async () => {
      await mine(page).getByRole("button", { name: `Edit ${names[0]}` }).click();
      const form = page.getByRole("dialog", { name: "Edit exercise" });
      await expect(form).toBeVisible();
      return form;
    },
    type: async (form, n) => {
      const field = form.getByLabel("Name", { exact: true });
      await field.fill(names[n]);
      if (n === 2) await expect(field).toHaveValue(names[2]);
    },
    held: `"name":"${names[1]}"`,
    failed: "Failed to save exercise",
    keepsOpening: true,
  });
  await expect(mine(page).getByText(names[2], { exact: true })).toBeVisible();
  await expect(mine(page).getByText(names[1], { exact: true })).toHaveCount(0);
});

// The custom exercise form sends the whole form, so it keeps its opening while its save is out (D-047): opened again for
// the same exercise before the answer, it waits with the name it sent, and the answer closes it. A fresh opening would
// show the old name, and its Save would undo the rename. Opened for another exercise meanwhile, it is a fresh opening,
// and the first exercise opened after that is the save's opening again.
test("the custom exercise form opened again while its save is out waits with what it sent, and the rename stays [D-047]", async ({
  signedInPage: page,
}) => {
  const names = [exerciseName(), exerciseName(), exerciseName()];
  await openGym(page);
  await customExercises(page, [names[0], names[2]]);
  const form = page.getByRole("dialog", { name: "Edit exercise" });
  const field = form.getByLabel("Name", { exact: true });
  const writes = countWrites(page, `"name":"${names[1]}"`);
  const release = await holdWrites(page, `"name":"${names[1]}"`);
  await mine(page).getByRole("button", { name: `Edit ${names[0]}` }).click();
  await field.fill(names[1]);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  await mine(page).getByRole("button", { name: `Edit ${names[0]}` }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(field).toBeDisabled();
  await expect(field).toHaveValue(names[1]);
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  await mine(page).getByRole("button", { name: `Edit ${names[2]}` }).click();
  await expect(field).toHaveValue(names[2]);
  await expect(field).toBeEnabled();
  await expect(form.getByRole("button", { name: "Save" })).toBeEnabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  // Back on the first exercise after the other one, it is the save's opening again, with what it sent.
  await mine(page).getByRole("button", { name: `Edit ${names[0]}` }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(field).toHaveValue(names[1]);
  await andSettle(page, () => release(), `"name":"${names[1]}"`);
  await expect(form).toBeHidden();
  await expect(toast(page, `Saved "${names[1]}"`)).toBeVisible();
  await expect(mine(page).getByText(names[1], { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
});

// Each exercise's unanswered save is kept on its own (D-047): another exercise saved while the first one's save is out
// (Next sends it once the first one answers) leaves the first one's opening as it was, so opened again it still waits
// with what it sent, and both renames stay. A fresh opening there would show the old name, and its Save would undo the
// rename.
test("the custom exercise form opened again after another exercise's save still waits with what it sent [D-047]", async ({
  signedInPage: page,
}) => {
  const [a, b, aNew, bNew] = [exerciseName(), exerciseName(), exerciseName(), exerciseName()];
  await openGym(page);
  await customExercises(page, [a, b]);
  const form = page.getByRole("dialog", { name: "Edit exercise" });
  const field = form.getByLabel("Name", { exact: true });
  const release = await holdWrites(page, `"name":"${aNew}"`);
  await mine(page).getByRole("button", { name: `Edit ${a}` }).click();
  await field.fill(aNew);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  await mine(page).getByRole("button", { name: `Edit ${b}` }).click();
  await expect(field).toHaveValue(b);
  await field.fill(bNew);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  await mine(page).getByRole("button", { name: `Edit ${a}` }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(field).toBeDisabled();
  await expect(field).toHaveValue(aNew);
  // The second save goes once the first one answers, so its answer comes last.
  await andSettle(page, () => release(), `"name":"${bNew}"`);
  await expect(form).toBeHidden();
  // One toast at a time (D-066): the second save's answer comes last, so its toast replaces the first one's.
  await expect(toast(page, `Saved "${bNew}"`)).toBeVisible();
  await expect(toast(page, `Saved "${aNew}"`)).toHaveCount(0);
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT name FROM exercises WHERE user_id = $1 AND name = ANY($2) ORDER BY name", [userId, [a, b, aNew, bNew]]),
  );
  expect(rows.map((r) => r.name)).toEqual([aNew, bNew].sort());
});

// Cancel or Escape while the day's save is out only closes the editor, as in every other form (D-047): the save goes on,
// and its answer shows as a toast. Before, Cancel also deleted the exercises created in this opening, which the save puts
// in the routine, and Escape said "Changes discarded" about changes being saved.
test("Cancel or Escape while the day's save is out only closes the editor, and the save's answer shows as a toast [D-047]", async ({
  signedInPage: page,
}) => {
  const name = exerciseName();
  await openGym(page);
  let editor = await openEditor(page);
  await createExercise(page, editor, name, 8);
  const writes = countWrites(page);
  const release = await holdWrites(page, `"name":"${DAY}"`);
  await editor.getByLabel("Sets", { exact: true }).first().fill("5");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toBeHidden();

  editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  expect(await toast(page, "Changes discarded").count()).toBe(0);

  await andSettle(page, () => release(), `"name":"${DAY}"`);
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
  await refreshesDone(page);
  expect(writes).toHaveLength(1);
  expect(await toast(page, "Changes discarded").count()).toBe(0);
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
  await openGym(page);
  await pickDay(page, DAY);
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`, { exact: true })).toBeVisible();
});

// A form opened again after its save answered, before the refresh brings the saved data (D-034), starts from what the
// save sent (D-047). Before, it showed the values from before the save, and its Save would have undone the save.
test("the day editor, deload and custom exercise forms opened again before the refresh after a save show what was saved [D-047]", async ({
  signedInPage: page,
}) => {
  const [old, renamed] = [exerciseName(), exerciseName()];
  await openGym(page);
  await customExercises(page, [old]);
  await refreshesDone(page);

  let release = await holdRefreshes(page);
  let editor = await openEditor(page);
  await editor.getByLabel("Sets", { exact: true }).first().fill("5");
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  editor = await openEditor(page);
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toBeHidden();
  await release();

  release = await holdRefreshes(page);
  const thisWeek = weekStart(toISODate());
  const edit = page.getByRole("button", { name: "Edit deload weeks" });
  const dialog = page.getByRole("dialog", { name: "Deload weeks" });
  await edit.click();
  await dialog.getByLabel("Last deload").selectOption(thisWeek);
  await andSettle(page, () => dialog.getByRole("button", { name: "Save" }).click(), `"last":"${thisWeek}"`);
  await expect(dialog).toBeHidden();
  await edit.click();
  await expect(dialog.getByLabel("Last deload")).toHaveValue(thisWeek);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await release();

  release = await holdRefreshes(page);
  const form = page.getByRole("dialog", { name: "Edit exercise" });
  const field = form.getByLabel("Name", { exact: true });
  await mine(page).getByRole("button", { name: `Edit ${old}` }).click();
  await field.fill(renamed);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${renamed}"`);
  await expect(form).toBeHidden();
  // The list still has the old name until the refresh.
  await mine(page).getByRole("button", { name: `Edit ${old}` }).click();
  await expect(field).toHaveValue(renamed);
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await release();
  await expect(mine(page).getByText(renamed, { exact: true })).toBeVisible();
});

// The server stores a Next that is this week as a Last (a week that has started is past), so the form opened again
// before the refresh shows what it stored: this week as the Last and no Next. Before, it kept the chosen Next, and
// its Save was refused (the next must come after the last).
test("the deload form opened again before the refresh shows what the server stored when Next is this week", async ({ signedInPage: page }) => {
  await openGym(page);
  const thisWeek = weekStart(toISODate());
  const release = await holdRefreshes(page);
  const edit = page.getByRole("button", { name: "Edit deload weeks" });
  const dialog = page.getByRole("dialog", { name: "Deload weeks" });
  await edit.click();
  await dialog.getByLabel("Next deload").selectOption(thisWeek);
  await andSettle(page, () => dialog.getByRole("button", { name: "Save" }).click(), `"next":"${thisWeek}"`);
  await expect(dialog).toBeHidden();
  await edit.click();
  await expect(dialog.getByLabel("Last deload")).toHaveValue(thisWeek);
  await expect(dialog.getByLabel("Next deload")).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
  // Its Save is accepted, not refused.
  await andSettle(page, () => dialog.getByRole("button", { name: "Save" }).click(), `"last":"${thisWeek}"`);
  await expect(dialog).toBeHidden();
  await release();
});

// The custom exercise form's held save is kept for the tab's life, not the page's (D-047): after the page was left and
// opened again through the app's links (each tap lets through after 10 s of the page's clock while a write is out,
// D-034), the exercise's form waits with the name it sent until the answer, and a Save after that keeps the rename.
// Before, the form opened again with the old name, and its Save undid the rename.
test("the custom exercise form opened again after leaving the page while its save is out waits with what it sent [D-047]", async ({
  signedInPage: page,
}) => {
  const [name, renamed] = [exerciseName(), exerciseName()];
  await page.clock.install();
  await openGym(page);
  await customExercises(page, [name]);
  const form = page.getByRole("dialog", { name: "Edit exercise" });
  const field = form.getByLabel("Name", { exact: true });
  const writes = countWrites(page, `"name":"${renamed}"`);
  const release = await holdWrites(page, `"name":"${renamed}"`);
  await mine(page).getByRole("button", { name: `Edit ${name}` }).click();
  await field.fill(renamed);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  await leaveAndReturn(page);
  await mine(page).getByRole("button", { name: `Edit ${name}` }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(field).toBeDisabled();
  await expect(field).toHaveValue(renamed);
  await andSettle(page, () => release(), `"name":"${renamed}"`);
  await expect(toast(page, `Saved "${renamed}"`)).toBeVisible();
  await expect(field).toHaveValue(renamed);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${renamed}"`);
  await expect(form).toBeHidden();
  expect(writes).toHaveLength(2);
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT name FROM exercises WHERE user_id = $1 AND name = ANY($2)", [userId, [name, renamed]]));
  expect(rows.map((r: { name: string }) => r.name)).toEqual([renamed]);
});

// A day save answered after the page was left and opened again, while the editor opened again waits for it and before
// the refresh brings the saved day (D-034), leaves that opening as a save answered before would (D-047): it shows the
// day as saved and compares its edits with it, so Escape discards nothing. Before, the opening compared with the day
// from before the save and said "Changes discarded" about values that were saved. The page's clock stands still after
// the return, so the refresh after the answer waits until the end.
test("the day editor opened again after leaving the page, whose save then answers, shows the day as saved and Escape discards nothing [D-047]", async ({
  signedInPage: page,
}) => {
  await page.clock.install();
  await openGym(page);
  const writes = countWrites(page, `"name":"${DAY}"`);
  const release = await holdWrites(page, `"name":"${DAY}"`);
  let editor = await openEditor(page);
  await editor.getByLabel("Sets", { exact: true }).first().fill("5");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toBeHidden();

  await leaveAndReturn(page);
  editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await andSettle(page, () => release(), `"name":"${DAY}"`);
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  expect(await toast(page, "Changes discarded").count()).toBe(0);

  await refreshesDone(page, { tick: 1000 });
  expect(writes).toHaveLength(1);
  editor = await openEditor(page);
  await expect(editor.getByLabel("Sets", { exact: true }).first()).toHaveValue("5");
});

// "Create and add" inside the day editor answers only the opening it was sent from (D-047). Sent, then the editor's
// Cancel and the editor opened again: the new opening starts with its own Save free, and the held answer changes nothing
// in it. Its toasts still show: a new exercise the screen no longer shows stays in the library with its "Created" toast,
// whose Undo deletes it (D-066); a lost answer says so in a toast. `name` is held from the first opening.
async function createHeldThenReopen(page: Page, name: string) {
  const release = await holdWrites(page, `"name":"${name}"`);
  let editor = await openEditor(page);
  await editor.getByRole("button", { name: "New exercise" }).click();
  await editor.getByLabel("New exercise").fill(name);
  await editor.getByRole("button", { name: "Create and add" }).click();
  await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();
  // The editor's Cancel, after the new exercise's own.
  await editor.getByRole("button", { name: "Cancel" }).last().click();
  await expect(editor).toBeHidden();

  editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: /^Remove / })).toHaveCount(7);
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
  return { editor, release };
}

test("a Create and add answered after the day editor's Cancel leaves the editor opened again as it is, and its Undo deletes the exercise [D-047]", async ({
  signedInPage: page,
}) => {
  await openGym(page);
  const [name, other] = [exerciseName(), exerciseName()];
  const { editor, release } = await createHeldThenReopen(page, name);
  await andSettle(page, () => release(), `"name":"${name}"`);
  await expect(undoIn(page, `Created "${name}"`)).toBeVisible();
  await expect(editor.getByRole("button", { name: /^Remove / })).toHaveCount(7);
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await andSettle(page, () => undoIn(page, `Created "${name}"`).click());
  await expect(toast(page, `Created "${name}"`)).toHaveCount(0);

  // A new exercise made in the new opening goes into it, with no toast.
  await createExercise(page, editor, other, 8);
  await expect(editor.getByRole("button", { name: /^Remove / })).toHaveCount(8);
  await expect(editor.getByRole("button", { name: `Remove ${name}` })).toHaveCount(0);
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT name FROM exercises WHERE user_id = $1 AND name = ANY($2)", [userId, [name, other]]),
  );
  expect(rows.map((r: { name: string }) => r.name)).toEqual([other]);
});

test("a Create and add lost after the day editor's Cancel shows as a toast, not in the editor opened again [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  const { editor, release } = await createHeldThenReopen(page, exerciseName());
  await release(true);
  await expect(toast(page, "Failed to add exercise")).toBeVisible();
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: /^Remove / })).toHaveCount(7);
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("saving this week as a deload week turns the deload switch on without a reload, so the workout started is a deload one", async ({
  signedInPage: page,
}) => {
  await openGym(page);
  const deloadSwitch = page.getByRole("checkbox", { name: "Deload session" });
  await expect(deloadSwitch).not.toBeChecked();

  await page.getByRole("button", { name: "Edit deload weeks" }).click();
  const dialog = page.getByRole("dialog", { name: "Deload weeks" });
  const last = dialog.getByLabel("Last deload");
  const thisWeek = await last.getByRole("option", { name: /\(this week\)$/ }).textContent();
  await last.selectOption({ label: thisWeek! });
  await andSettle(page, () => dialog.getByRole("button", { name: "Save" }).click());
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Saved deload weeks")).toBeVisible();
  // D-038: the whole week stays out of progress, as the card says.
  await expect(page.getByText("Deload weeks stay out of the progress chart and the week-before comparisons.")).toBeVisible();
  await expect(deloadSwitch).toBeChecked();

  // The workout is stored as a deload one: its card says so, also after a reload.
  await startWorkout(page, DAY);
  const workout = page.getByRole("region", { name: DAY });
  await expect(workout.getByText("Deload", { exact: true })).toBeVisible();
  await openGym(page);
  await banner(page).getByRole("button", { name: "Resume" }).click();
  await expect(workout.getByText("Deload", { exact: true })).toBeVisible();
});

test("the day editor reorders its routine with the arrow keys, kept after a save and a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  const editor = await openEditor(page);
  await dragHandle(editor, EXERCISE).focus();
  await page.keyboard.press("ArrowDown");
  await dragHandle(editor, "Bayesian curl (high)").focus();
  await page.keyboard.press("ArrowUp");
  const order = [`1. ${FLY}`, `2. ${EXERCISE}`, "6. Bayesian curl (high)", "7. Cable overhead extension (high)"];
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await openGym(page);
  await pickDay(page, DAY);
  for (const row of order) await expect(page.getByRole("region", { name: DAY }).getByText(row, { exact: true })).toBeVisible();
});

// Chromium sends pointer events to a disabled button, so before, a handle disabled while the day's save was out still
// dragged its row, and the save's answer then dropped that order without a word.
test("the day editor reorders its routine by dragging a row's handle, but not while its save is out", async ({ signedInPage: page }) => {
  await openGym(page);
  const editor = await openEditor(page);
  // Drags a row by its handle with the mouse, down past the middle of the row under it (a disabled handle is not
  // scrolled to by Playwright, and Save scrolled the dialog).
  const dragDown = async (name: string, below: string) => {
    await dragHandle(editor, name).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const from = center(await dragHandle(editor, name).boundingBox());
    const to = center(await dragHandle(editor, below).boundingBox());
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, to.y + 10, { steps: 5 });
    await page.mouse.up();
  };
  const order = [`1. ${FLY}`, `2. ${EXERCISE}`];
  await dragDown(EXERCISE, FLY);
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();

  const release = await holdWrites(page, `"name":"${DAY}"`);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect(dragHandle(editor, FLY)).toBeDisabled();
  await dragDown(FLY, EXERCISE);
  await settled(page);
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();

  await andSettle(page, () => release(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
  await openGym(page);
  await pickDay(page, DAY);
  for (const row of order) await expect(page.getByRole("region", { name: DAY }).getByText(row, { exact: true })).toBeVisible();
});

// Opens the day editor, moves the press down with its arrow key (a change for the save to send), then presses the fly
// and drags it below the press with the mouse: the drag is under way and the pointer stays down.
async function dragFlyBelowPress(page: Page) {
  await openGym(page);
  const editor = await openEditor(page);
  const order = [`1. ${FLY}`, `2. ${EXERCISE}`];
  await dragHandle(editor, EXERCISE).focus();
  await page.keyboard.press("ArrowDown");
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();
  const from = center(await dragHandle(editor, FLY).boundingBox());
  const below = center(await dragHandle(editor, EXERCISE).boundingBox()).y + 10;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, below, { steps: 5 });
  await expect(editor.locator(".routine-row.dragging")).toHaveCount(1);
  return { editor, order, from, below };
}

// The save sends the order on screen as it goes out (Enter in Name, or Save tapped with another finger), so a drag under
// way then must drop nothing: before, its drop reordered the editor, and the save's answer closed it with that order lost.
test("the day editor puts back a row being dragged when its save goes out, and keeps the order it sent", async ({ signedInPage: page }) => {
  const { editor, order, from, below } = await dragFlyBelowPress(page);
  const release = await holdWrites(page, `"name":"${DAY}"`);
  await editor.getByLabel("Name", { exact: true }).press("Enter");
  await expect(editor.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await page.mouse.move(from.x, below + 10);
  const top = async (row: string) => (await editor.getByText(row, { exact: true }).boundingBox())!.y;
  expect(await top(order[0])).toBeLessThan(await top(order[1])); // the fly is back in its place
  await page.mouse.up();
  await settled(page);
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();

  await andSettle(page, () => release(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
  await openGym(page);
  await openEditor(page);
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();
});

// A browser may send no pointer event to a disabled button (WebKit, on the owner's iPhone), so a drag under way ends as
// its handle is disabled, not at the next pointer event: before, with the pointer still, the row stayed lifted and the
// page could not pan until the editor closed.
test("the day editor ends a drag as its save goes out, with no further pointer event", async ({ signedInPage: page }) => {
  const { editor, order } = await dragFlyBelowPress(page);
  // A pan in the form's own scroll, which the dialog's lock leaves alone, so only a drag under way blocks it.
  const panBlocked = () =>
    editor.locator(".modal-body").evaluate((body) => {
      if (body.scrollHeight <= body.clientHeight) throw new Error("the form must scroll for this check");
      const pan = new Event("touchmove", { bubbles: true, cancelable: true });
      body.dispatchEvent(pan);
      return pan.defaultPrevented;
    });
  expect(await panBlocked()).toBe(true);
  const release = await holdWrites(page, `"name":"${DAY}"`);
  await editor.getByLabel("Name", { exact: true }).press("Enter");
  await expect(dragHandle(editor, FLY)).toBeDisabled();
  await expect(editor.locator(".routine-row.dragging")).toHaveCount(0);
  await expect(editor.locator('.routine-row[style*="transform"]')).toHaveCount(0);
  expect(await panBlocked()).toBe(false);

  await page.mouse.up();
  await settled(page);
  for (const row of order) await expect(editor.getByText(row, { exact: true })).toBeVisible();
  await andSettle(page, () => release(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(toast(page, `Saved "${DAY}"`)).toBeVisible();
});

// Only the dragged handle's own disabling ends its drag: another element of the page gaining `disabled` (here Cancel,
// outside the handle's fieldset) leaves the row lifted, and the drop still reorders.
test("the day editor keeps a drag going when another button of the page is disabled", async ({ signedInPage: page }) => {
  const { editor, from, below } = await dragFlyBelowPress(page);
  const cancel = editor.getByRole("button", { name: "Cancel" });
  await cancel.evaluate((el) => el.setAttribute("disabled", ""));
  await expect(cancel).toBeDisabled();
  await cancel.evaluate((el) => el.removeAttribute("disabled"));
  await expect(cancel).toBeEnabled();
  await expect(editor.locator(".routine-row.dragging")).toHaveCount(1);
  await page.mouse.move(from.x, below + 10);
  await page.mouse.up();
  await expect(editor.locator(".routine-row.dragging")).toHaveCount(0);
  // Dropped: the fly is second and the press first.
  for (const row of [`1. ${EXERCISE}`, `2. ${FLY}`]) await expect(editor.getByText(row, { exact: true })).toBeVisible();
});

// Another pointer's events are not the drag's: before, once a second finger had pressed another handle, the first
// finger's moves drove that second row and its lift dropped it.
test("the day editor's drag follows only the pointer that started it", async ({ signedInPage: page }) => {
  const { editor } = await dragFlyBelowPress(page);
  const row = editor.locator(".routine-row.dragging");
  const lifted = (await row.getAttribute("style"))!;
  await dragHandle(editor, EXERCISE).evaluate((handle) => {
    for (const type of ["pointermove", "pointerup", "pointercancel"]) {
      handle.dispatchEvent(new PointerEvent(type, { pointerId: 99, pointerType: "touch", clientY: 0, bubbles: true }));
    }
  });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("style", lifted);
  await page.mouse.up();
  for (const text of [`1. ${EXERCISE}`, `2. ${FLY}`]) await expect(editor.getByText(text, { exact: true })).toBeVisible();
});

// A save that closes the day editor while a handle is still pressed ends that drag there: before, the listener that keeps
// the page from panning under a dragging finger stayed on after the press was lifted, and no touch could pan the page.
test("the day editor closed by its save in the middle of a drag leaves the page free to pan", async ({ signedInPage: page }) => {
  await openGym(page);
  const editor = await openEditor(page);
  const handle = dragHandle(editor, EXERCISE);
  await handle.focus();
  await page.keyboard.press("ArrowDown"); // a change for the save to send
  const at = center(await handle.boundingBox());
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await andSettle(page, () => editor.getByLabel("Name", { exact: true }).press("Enter"), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await page.mouse.up();
  const panBlocked = await page.evaluate(() => {
    const pan = new Event("touchmove", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(pan);
    return pan.defaultPrevented;
  });
  expect(panBlocked).toBe(false);
});

// Escape, a click outside and the close button discard the edits with an Undo that reopens the editor with them (D-039).
test("the day editor closed with Escape or a click outside keeps the edits behind an Undo", async ({ signedInPage: page }) => {
  const name = `Upper ${randomUUID().slice(0, 8)}`;
  await openGym(page);

  // Nothing changed: it just closes.
  let editor = await openEditor(page);
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await settled(page);
  expect(await toast(page, "Changes discarded").count()).toBe(0);

  // Escape after edits: "Changes discarded", whose Undo reopens the editor with them.
  editor = await openEditor(page);
  await editor.getByLabel("Name", { exact: true }).fill(name);
  await editor.getByRole("button", { name: `Remove ${EXERCISE}` }).click();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await undoIn(page, "Changes discarded").click();
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(editor.getByRole("button", { name: `Remove ${EXERCISE}` })).toBeHidden();

  // A click outside the dialog does the same.
  await page.mouse.click(5, 5);
  await expect(editor).toBeHidden();
  await undoIn(page, "Changes discarded").click();
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(editor.getByRole("button", { name: `Remove ${EXERCISE}` })).toBeHidden();

  // Saved at last: the day has the edits, also after a reload.
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${name}"`);
  await expect(editor).toBeHidden();
  await openGym(page);
  await pickDay(page, name);
  await expect(page.getByRole("region", { name }).getByText(EXERCISE)).toBeHidden();
  await expect(page.getByRole("region", { name }).getByText(`1. ${FLY}`, { exact: true })).toBeVisible();
});

test("the day editor's Cancel deletes the exercises created in it, with Undo, also after a reload", async ({ signedInPage: page }) => {
  const name = exerciseName();
  await openGym(page);
  const editor = await openEditor(page);
  await createExercise(page, editor, name, 8);
  await andSettle(page, () => editor.getByRole("button", { name: "Cancel" }).click());
  await expect(editor).toBeHidden();
  await expect(page.getByText(`Removed "${name}"`)).toBeVisible();
  // Cancel is not Escape: the edits are not offered back.
  expect(await toast(page, "Changes discarded").count()).toBe(0);
  // The list comes from the server, so it shows the delete is stored.
  await expect(mine(page).getByText("No custom exercises yet.")).toBeVisible();

  // Undo brings it back, also after a reload.
  await andSettle(page, () => undoIn(page, `Removed "${name}"`).click());
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
  await openGym(page);
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();

  // Cancel again, with nothing created this time: the exercise made in the earlier session stays.
  const again = await openEditor(page);
  await again.getByRole("button", { name: "Cancel" }).click();
  await expect(again).toBeHidden();
  await settled(page);
  await openGym(page);
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
});

test("the day editor's search narrows the exercises to add, with spaces, case and a trailing period ignored", async ({ signedInPage: page }) => {
  await openGym(page);
  const editor = await openEditor(page);
  const search = editor.getByLabel("Search exercises");
  // The drop-down's name also holds the exercise it shows.
  const options = editor.getByRole("combobox", { name: /^Exercise/ }).getByRole("option");

  // The routine's own Bayesian curl is not offered again.
  await search.fill("  CURL.");
  await expect(options).toHaveText(["Dumbbell curl", "Incline curl", "Lying hamstring curl", "Seated hamstring curl"]);
  await search.fill("nothing like this");
  await expect(editor.getByText("No exercise matches.")).toBeVisible();
  await expect(editor.getByRole("button", { name: "Add exercise" })).toBeHidden();

  await search.fill("dumbbell curl");
  await editor.getByRole("button", { name: "Add exercise" }).click();
  await expect(editor.getByText("8. Dumbbell curl", { exact: true })).toBeVisible();
});

const setCount = async (userId: string) =>
  Number(
    (
      await asOwner((admin) =>
        admin.query("SELECT count(*) FROM workout_sets ws JOIN workout_sessions s ON s.id = ws.session_id WHERE s.user_id = $1", [userId]),
      )
    ).rows[0].count,
  );

// D-039: Cancel deletes an open workout only, so a device still showing a workout another device finished cannot delete
// it; the refusal closes the Keep/Delete question and the toast says why.
test("Cancel on one device of a workout another device finished is refused, closes its question, and History keeps the workout", async ({ signedInPage: page, browser }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  const other = await otherDevice(browser, page);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await expect(other.getByRole("timer", { name: "Workout time" })).toBeVisible();

  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  await other.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(other, () => other.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(toast(other, WORKOUT_ENDED_ELSEWHERE)).toBeVisible();
  await expect(other.getByText("Delete this workout and its sets?")).toBeHidden();
  await expect(other.getByRole("button", { name: "Cancel workout" })).toBeHidden();
  await expect(other.getByText("Cancelled the workout")).toBeHidden();
  expect(await setCount(await signedInUserId(page))).toBe(1);
  await other.context().close();

  await openGym(page);
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
});

// D-034: the open workout follows the server, so this page shows what another device did after its next refresh, with
// no reload: a pause, a set, and a Finish that takes the workout off the screen with a toast saying so.
test("a workout paused, logged into and finished on another device shows so here after a refresh, with no reload", async ({
  signedInPage: page,
  browser,
}) => {
  // The page's clock, so a focus can refresh it: a focus within 2 s of the last refresh refreshes nothing.
  await page.clock.install();
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const refresh = async () => {
    await refreshesDone(page);
    await page.clock.runFor(2000);
    const refreshed = page.waitForResponse((r) => isRefresh(page, r.request()));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await refreshed;
  };
  const other = await otherDevice(browser, page);
  try {
    await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
    // Ends Resume's tap burst (D-043): Pause may sit where the banner's Resume was.
    await other.keyboard.press("Shift");
    await andSettle(other, () => other.getByRole("button", { name: "Pause", exact: true }).click());
    await logSet(other);
    await expect(other.getByText(SET_LINE)).toBeVisible();

    await refresh();
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await expect(page.getByText(SET_LINE)).toBeVisible();

    await andSettle(other, () => other.getByRole("button", { name: "Finish workout" }).click());
    await expect(other.getByText(/^Finished the workout/)).toBeVisible();
    await refresh();
    await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toBeVisible();
    await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
    await expect(banner(page)).toBeHidden();
    await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
  } finally {
    await other.context().close();
  }
});

// D-039: the timer lives on the workout row, so every page shows the same time.
test("a workout paused in one page shows the same paused time in another after its refresh", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  // Two minutes already counted, so a time of 0:00 cannot match by chance.
  const userId = await signedInUserId(page);
  await asOwner((admin) =>
    admin.query("UPDATE workout_sessions SET timer_running_since = timer_running_since - interval '125 seconds' WHERE user_id = $1", [userId]),
  );
  const other = await page.context().newPage();
  await openGym(other);
  await expect(banner(other)).toBeVisible();

  await andSettle(page, () => page.getByRole("button", { name: "Pause", exact: true }).click());
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await openGym(other);
  const sub = banner(other).getByText(/· 0 sets logged · 2:\d\d$/);
  await expect(sub).toBeVisible();
  const shown = (await sub.textContent())!.split(" · ").pop()!;
  await expect(page.getByRole("timer", { name: "Workout time" })).toHaveText(shown);
  await other.close();
});

// D-039: a workout finished with no sets is deleted, and its Undo brings it back open.
test("finishing a workout with no sets removes it, with an Undo that brings it back, also after a reload", async ({ signedInPage: page }) => {
  const removed = "No sets logged: the workout was removed";
  await openGym(page);
  await startWorkout(page, DAY);
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(removed)).toBeVisible();
  await expect(page.getByText("No finished workouts yet.")).toBeVisible();
  await andSettle(page, () => undoIn(page, removed).click());
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await openGym(page);
  await expect(banner(page).getByText(`${DAY} · 0 sets logged`)).toBeVisible();

  // Finished again with no sets: nothing is left after a reload.
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(removed)).toBeVisible();
  await openGym(page);
  await expect(banner(page)).toBeHidden();
  await expect(page.getByText("No finished workouts yet.")).toBeVisible();
});

// A double tap, counting the clicks that reach the page's document. The guard stops the rest of a tap burst on the
// window, before that, so a swallowed second tap is not counted whatever took the button's place (on this layout an
// exercise's header after Start, a muscle tag after Finish: neither writes, so the write count alone would not tell).
async function guardedBurst(page: Page, button: Locator) {
  await page.evaluate(() => {
    const w = window as unknown as { clicks?: number };
    if (w.clicks === undefined) document.addEventListener("click", () => w.clicks!++, true);
    w.clicks = 0;
  });
  const writes = await stillBurst(page, center(await button.boundingBox()));
  return { writes, clicks: await page.evaluate(() => (window as unknown as { clicks: number }).clicks) };
}

// Start and Finish act once per tap burst (D-043): the second tap neither writes again nor lands on what took the
// button's place.
test("a double tap on Start or on Finish writes once", async ({ signedInPage: page }) => {
  await page.clock.install();
  await openGym(page);
  await pickDay(page, DAY);
  const start = page.getByRole("region", { name: "Training days" }).getByRole("button", { name: `Start ${DAY}`, exact: true });
  expect(await guardedBurst(page, start)).toEqual({ writes: 1, clicks: 1 });
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await logSet(page);

  const finish = page.getByRole("button", { name: "Finish workout" });
  await finish.scrollIntoViewIfNeeded();
  expect(await guardedBurst(page, finish)).toEqual({ writes: 1, clicks: 1 });
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
});

// One Undo toast at a time (D-066): a second save of the day replaces the first save's toast, so the older Undo never
// writes over the newer save.
test("a second save of a day replaces the first save's toast", async ({ signedInPage: page }) => {
  const id = randomUUID().slice(0, 8);
  const [first, second] = [`Upper ${id} one`, `Upper ${id} two`];
  await openGym(page);
  const editor = await openEditor(page);
  await editor.getByLabel("Name", { exact: true }).fill(first);
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${first}"`);
  await expect(editor).toBeHidden();
  await expect(undoIn(page, `Saved "${first}"`)).toBeVisible();
  await page.keyboard.press("Shift"); // ends the Save's tap burst (D-043)

  await page.getByRole("button", { name: `Edit ${first}` }).click();
  await expect(editor).toBeVisible();
  await editor.getByLabel("Name", { exact: true }).fill(second);
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${second}"`);
  await expect(editor).toBeHidden();
  await expect(undoIn(page, `Saved "${second}"`)).toBeVisible();
  await expect(toast(page, `Saved "${first}"`)).toHaveCount(0);
});

// A save refused because an exercise of the day was deleted elsewhere leaves the editor open; after the page's refresh
// (which no longer lists that exercise) the row still shows the name the user knows.
test("a day save refused for an exercise deleted elsewhere keeps that row's name", async ({ signedInPage: page }) => {
  const name = exerciseName();
  await openGym(page);
  const editor = await openEditor(page);
  await createExercise(page, editor, name, 8);
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await page.keyboard.press("Shift"); // ends the Save's tap burst (D-043)
  // The routine has the row once the refresh is in: the editor opens with the day as the page holds it.
  await expect(page.getByRole("region", { name: DAY }).getByText(`8. ${name}`)).toBeVisible();

  await openEditor(page);
  await expect(editor.getByText(`8. ${name}`)).toBeVisible();
  await expect(mine(page).getByText(name, { exact: true })).toBeVisible();
  await asOwner(async (admin) => {
    await admin.query("DELETE FROM workout_split_day_exercises WHERE exercise_id IN (SELECT id FROM exercises WHERE name = $1)", [name]);
    await admin.query("DELETE FROM exercises WHERE name = $1", [name]);
  });
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor.getByText("An exercise on this day no longer exists. Remove it and save again.")).toBeVisible();
  // "My exercises", behind the editor, comes from the server: the refresh after the refusal is on screen.
  await expect(mine(page).getByText(name, { exact: true })).toBeHidden();
  await expect(editor.getByText(`8. ${name}`)).toBeVisible();
  await expect(editor.getByRole("button", { name: `Remove ${name}` })).toBeVisible();
});

// D-039: one workout per date. Start on another day while today has one is refused, and the screen never shows today's
// workout under the day that was tapped.
test("Start on another day after today's workout is finished is refused, and the screen stays as it was, also after a reload", async ({ signedInPage: page }) => {
  const other = "Legs (hamstrings)";
  const refused = `Today already has a workout: "${DAY}". Pick that day to keep going.`;
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();

  await andSettle(page, () => page.getByRole("region", { name: "Training days" }).getByRole("button", { name: `Start ${other}`, exact: true }).click());
  await expect(page.getByText(refused)).toBeVisible();
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Finish workout" })).toBeHidden();
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
  await openGym(page);
  await expect(banner(page)).toBeHidden();
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
  await expect(history(page).getByText("1 workout", { exact: true })).toBeVisible();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT d.name, s.duration_minutes IS NOT NULL AS finished FROM workout_sessions s JOIN workout_split_days d ON d.id = s.split_day_id WHERE s.user_id = $1", [userId]),
  );
  expect(rows).toEqual([{ name: DAY, finished: true }]);
});

// D-040, D-047: an Undo the server refuses says why, in the server's words, with no Retry: the server has answered.
test("Undo of a workout removed for having no sets, refused because another device started one, shows the server's reason", async ({ signedInPage: page, browser }) => {
  const removed = "No sets logged: the workout was removed";
  await openGym(page);
  await startWorkout(page, DAY);
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(removed)).toBeVisible();
  // This page's own refresh first: after the other device's Start, a refresh would show its workout here.
  await refreshesDone(page);
  const other = await otherDevice(browser, page);
  await startWorkout(other, DAY);
  await other.context().close();

  await andSettle(page, () => undoIn(page, removed).click());
  const warning = toast(page, "A workout is already open. Resume or finish it first.");
  await expect(warning).toBeVisible();
  expect(await warning.getByRole("button", { name: "Retry" }).count()).toBe(0);
  await expect(page.getByText("Failed to restore the workout")).toBeHidden();
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
});

// Finish removes a workout whose sets were all deleted on another device; its Undo brings the workout back with none of them.
test("Undo of a workout removed on Finish because another device deleted its sets brings it back with no sets", async ({ signedInPage: page, browser }) => {
  const removed = "No sets logged: the workout was removed";
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await expect(page.getByText(SET_LINE)).toBeVisible();
  // This page's own refresh first: after the other device's delete, a refresh would take the set off this page.
  await refreshesDone(page);
  const other = await otherDevice(browser, page);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await other.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await andSettle(other, () => other.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(other.getByText("Removed set 1")).toBeVisible();
  await other.context().close();

  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText(removed)).toBeVisible();
  await andSettle(page, () => undoIn(page, removed).click());
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(page.getByText(SET_LINE)).toBeHidden();
  expect(await setCount(await signedInUserId(page))).toBe(0);
  await openGym(page);
  await expect(banner(page).getByText(`${DAY} · 0 sets logged`)).toBeVisible();
});

// D-066: the timer's Pause and Resume show no toast; each is a change, so it takes an older Undo toast away.
test("Pause and Resume show no toast and take a set delete's Undo toast away", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(undoIn(page, "Removed set 1")).toBeVisible();

  await andSettle(page, () => page.getByRole("button", { name: "Pause", exact: true }).click());
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await page.keyboard.press("Shift"); // ends the Pause's tap burst (D-043): Resume is on the same spot

  await andSettle(page, () => page.getByRole("button", { name: "Resume", exact: true }).click());
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
});

// D-066: a set inside its target shows no toast; one below it says so, with an Undo that takes it away. Finish then
// takes that toast away (D-039: a finished workout takes no set changes).
test("a set below its target shows a toast whose Undo takes it away, and Finish takes the toast away", async ({ signedInPage: page }) => {
  const below = /Set 1: 3 × 60 kg/;
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Reps", { exact: true }).fill("3");
  await page.getByLabel("Value").fill("60");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  const added = toast(page, /^Added set 1 \(below the \d+ – \d+ target\)/);
  await expect(added.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.getByText(below)).toBeVisible();
  await andSettle(page, () => added.getByRole("button", { name: "Undo" }).click());
  await expect(page.getByText(below)).toBeHidden();
  await expect(added).toHaveCount(0);

  await page.keyboard.press("Shift"); // ends the Undo's tap burst (D-043)
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(below)).toBeVisible();
  await expect(added).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(undoIn(page, "Finished the workout")).toBeVisible();
  await expect(added).toHaveCount(0);
});

// D-079: a logged set of the open workout is edited in the set form; it keeps its number, the server flags it as for a
// new set, and the Undo toast puts the old values back.
test("editing a set keeps its number, flags it below the target, and Undo puts the old values back, also after a reload", async ({ signedInPage: page }) => {
  const edited = /Set 1: 3 × 62[.,]5 kg/;
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await expect(page.getByText(SET_LINE)).toBeVisible();

  // Cancel edit leaves the set as it was and the form back to a new set's.
  await page.getByRole("button", { name: `Edit set 1 of ${EXERCISE}` }).click();
  await expect(page.getByLabel("Value")).toHaveValue("60");
  await expect(page.getByLabel("Reps", { exact: true })).toHaveValue("5");
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
  await expect(page.getByText(SET_LINE)).toBeVisible();

  // Save: the same set, new values, flagged below its target, with an Undo toast and no second set.
  await page.getByRole("button", { name: `Edit set 1 of ${EXERCISE}` }).click();
  await page.getByLabel("Reps", { exact: true }).fill("3");
  await page.getByLabel("Value").fill("62.5");
  await andSettle(page, () => page.getByRole("button", { name: "Save set 1" }).click());
  await expect(page.getByText(edited)).toBeVisible();
  await expect(page.getByText("Too heavy")).toBeVisible();
  await expect(page.getByText(/^Set \d+:/)).toHaveCount(1);
  await expect(page.getByText("1/2", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
  await expect(undoIn(page, "Saved set 1")).toBeVisible();
  await openGym(page);
  await banner(page).getByRole("button", { name: "Resume" }).click();
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await expect(page.getByText(edited)).toBeVisible();

  // Edit again, and Undo that edit: the old values come back, the flag goes.
  await page.getByRole("button", { name: `Edit set 1 of ${EXERCISE}` }).click();
  await page.getByLabel("Reps", { exact: true }).fill("5");
  await andSettle(page, () => page.getByRole("button", { name: "Save set 1" }).click());
  await expect(page.getByText("Too heavy")).toBeHidden();
  await page.keyboard.press("Shift"); // ends the save's tap burst (D-043)
  await andSettle(page, () => undoIn(page, "Saved set 1").click());
  await expect(page.getByText(edited)).toBeVisible();
  await expect(page.getByText("Too heavy")).toBeVisible();
});

// D-076: the set form starts at the suggestion from the last normal workout (a deload session after it is left out, for
// "Last time" too), and the owner can still change it.
test("the set form starts at the suggestion, from the last workout that was not a deload one, and a first-time exercise starts empty", async ({ signedInPage: page }) => {
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -10), exercise: EXERCISE, load: 60, reps: 6 },
    { date: addDays(today, -3), exercise: EXERCISE, load: 40, reps: 8, deload: true },
  ]);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await expect(page.getByText(/^Last time · /)).toBeVisible();
  await expect(page.getByText("6 × 60 kg", { exact: true })).toBeVisible();
  await expect(page.getByText("8 × 40 kg")).toBeHidden();
  await expect(page.getByText("Suggested: 60 kg × 7", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Value")).toHaveValue("60");
  await expect(page.getByLabel("Reps", { exact: true })).toHaveValue("7");

  // The form can be changed, and logs what it shows.
  await page.getByLabel("Reps", { exact: true }).fill("8");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 1: 8 × 60 kg/)).toBeVisible();

  // An exercise never done before starts as before: min reps, no load, no suggestion.
  await page.getByRole("button", { name: `Show ${FLY}`, exact: true }).click();
  const fly = page.locator(".workout-exercise-card").filter({ has: page.getByRole("button", { name: `Show ${FLY}`, exact: true }) });
  await expect(fly.getByLabel("Value")).toHaveValue("");
  await expect(page.getByText(/^Suggested:/)).toHaveCount(1); // the first exercise's own line only
});

// D-077: a set above the best load, or with more reps at a load, is marked PR as soon as it is logged and its workout
// is marked in History; a set that only ties the best, and a Partial set, are not.
test("a set that beats the best is marked PR, and so is its workout in History", async ({ signedInPage: page }) => {
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -10), exercise: EXERCISE, load: 60, reps: 6 },
    { date: addDays(today, -3), exercise: EXERCISE, load: 62.5, reps: 6 },
  ]);
  // The first workout of the exercise is never a PR; the heavier second one is.
  await expect(history(page).getByText("PR", { exact: true })).toHaveCount(1);

  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  const setRow = (n: number) => page.locator(".set-list .entry-row").filter({ hasText: `Set ${n}:` });
  const log = async (reps: string, load: string, partial = false) => {
    await page.getByLabel("Reps", { exact: true }).fill(reps);
    await page.getByLabel("Value").fill(load);
    if (partial) await page.getByLabel("Partial reps at end").check();
    await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  };
  await log("6", "65"); // heavier than the best
  await expect(setRow(1).getByText("PR", { exact: true })).toBeVisible();
  await log("6", "65"); // ties the set before it
  await expect(setRow(2)).toBeVisible();
  await expect(setRow(2).getByText("PR", { exact: true })).toHaveCount(0);
  await log("8", "70", true); // a Partial set never is
  await expect(setRow(3)).toContainText("(partials)");
  await expect(setRow(3).getByText("PR", { exact: true })).toHaveCount(0);

  // Ends Log set's tap burst (D-043): Finish Workout lies where Log set was, with three sets on screen.
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(history(page).getByText("3 workouts", { exact: true })).toBeVisible();
  await expect(history(page).getByText("PR", { exact: true })).toHaveCount(2);
});

// D-080: Swap and Later for a busy machine are kept on the server with the open workout, so a reload and another device
// see them, and the routine itself is never changed.
test("Swap and Later reorder the open workout, survive a reload, show on a second page after its refresh, and leave the routine alone", async ({ signedInPage: page, browser }) => {
  const SUBSTITUTE = "Cable crunch";
  await openGym(page);
  await startWorkout(page, DAY);
  const other = await otherDevice(browser, page);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await expect(other.getByRole("timer", { name: "Workout time" })).toBeVisible();

  // Swap: the substitute takes the slot, under the slot's target, and says what it replaces.
  await page.getByRole("button", { name: `Swap ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Swap for").selectOption({ label: SUBSTITUTE });
  await andSettle(page, () => page.getByRole("button", { name: "Swap exercise" }).click());
  await expect(page.getByRole("button", { name: `Show ${SUBSTITUTE}`, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true })).toBeHidden();
  await expect(page.getByText(`Instead of ${EXERCISE}`)).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await page.keyboard.press("Shift");

  // The second page shows the swap once its refresh runs.
  await refreshOnStoppedClock(other);
  await expect(other.getByText(`Instead of ${EXERCISE}`)).toBeVisible();

  // Later sends the substitute to the end; Back puts it where it was.
  await andSettle(page, () => page.getByRole("button", { name: `Later ${SUBSTITUTE}`, exact: true }).click());
  await expect(page.getByRole("button", { name: `Back ${SUBSTITUTE}`, exact: true })).toBeVisible();
  await page.keyboard.press("Shift");

  // Exit and Resume: both changes are still there.
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click());
  await openGym(page);
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await expect(page.getByText(`Instead of ${EXERCISE}`)).toBeVisible();
  await expect(page.getByRole("button", { name: `Back ${SUBSTITUTE}`, exact: true })).toBeVisible();

  // Cancel workout and its Undo bring the swap and the Later mark back.
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await openGym(page);
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await expect(page.getByText(`Instead of ${EXERCISE}`)).toBeVisible();
  await expect(page.getByRole("button", { name: `Back ${SUBSTITUTE}`, exact: true })).toBeVisible();

  await andSettle(page, () => page.getByRole("button", { name: `Back ${SUBSTITUTE}`, exact: true }).click());
  await expect(page.getByRole("button", { name: `Later ${SUBSTITUTE}`, exact: true })).toBeVisible();
  await page.keyboard.press("Shift");

  // Swap back: the original is in its slot again.
  await andSettle(page, () => page.getByRole("button", { name: `Swap back ${SUBSTITUTE}`, exact: true }).click());
  await expect(page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true })).toBeVisible();
  await expect(page.getByText(`Instead of ${EXERCISE}`)).toBeHidden();
  await page.keyboard.press("Shift");

  // The routine never changed.
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT count(*)::int AS n FROM workout_split_day_exercises sde JOIN exercises e ON e.id = sde.exercise_id WHERE e.name = $1", [SUBSTITUTE]),
  );
  expect(rows[0].n).toBe(0);
  await other.context().close();
});

const notes = (page: Page) => page.getByLabel("Session notes (optional)");

// GYMB-03: the notes are saved with the open workout, on leaving the field (with no toast, D-066) and before Exit or Finish.
test("the workout's notes are kept when leaving it, after a reload and on Finish", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await notes(page).fill("Felt strong");
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click(), "Felt strong");
  await expect(banner(page)).toBeVisible();
  await openGym(page);
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await expect(notes(page)).toHaveValue("Felt strong");

  // Leaving the field saves the change, with no toast; typing the earlier notes back takes it back.
  await notes(page).fill("Felt strong, slept badly");
  await andSettle(page, () => notes(page).blur(), "slept badly");
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await openGym(page);
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await expect(notes(page)).toHaveValue("Felt strong, slept badly");
  await notes(page).fill("Felt strong");
  await andSettle(page, () => notes(page).blur(), "Felt strong");

  // Finish saves notes typed and not saved yet.
  await logSet(page);
  await notes(page).fill("Felt strong, new best");
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click(), "new best");
  await expect(page.getByText(/^Finished the workout/)).toBeVisible();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT notes, duration_minutes IS NOT NULL AS finished FROM workout_sessions WHERE user_id = $1", [userId]));
  expect(rows).toEqual([{ notes: "Felt strong, new best", finished: true }]);
});

// Notes the server saves as none (only invisible characters) are no change: Exit, Finish and Cancel go on with nothing to save.
test("notes of only an invisible character do not stop Exit, Finish or Cancel", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await notes(page).fill("\u200B");
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click());
  await expect(banner(page)).toBeVisible();

  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await notes(page).fill("\u200B");
  await page.getByRole("button", { name: "Cancel workout" }).click();
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();

  await startWorkout(page, DAY);
  await notes(page).fill("\u200B");
  await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
  await expect(page.getByText("No sets logged: the workout was removed")).toBeVisible();
  await expect(page.getByText(NOTHING_TO_SAVE, { exact: true })).toBeHidden();
});

// The refresh the page sends after Cancel: the server renders it at once (`rendered` resolves then, with no workout
// open), and its answer reaches the page only after `release`; `stale()` is that refresh's request.
async function holdRefreshAfterCancel(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let done = () => {};
  const rendered = new Promise<void>((resolve) => (done = resolve));
  let stale: Request | undefined;
  await page.route(
    (url) => url.pathname === "/gym",
    async (route) => {
      if (stale || !isRefresh(page, route.request())) return route.fallback();
      stale = route.request();
      await onNewConnection(page, async (api) => {
        const answer = await api.fetch(stale!);
        done();
        await held;
        await route.fulfill({ response: answer });
      });
    },
  );
  return { rendered, release, stale: () => stale! };
}

// D-034: Next sends a write without waiting for a refresh on its way, and applies that refresh once the write's own change
// is on screen. A refresh the server rendered before Start (no workout open) must not end the workout Start put on screen.
// The refresh after Cancel is rendered at once and its answer held until Start has answered.
test("a refresh rendered before Start and answered after it leaves the started workout on screen", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  // The page holds the open workout as the server sent it, so the held page (none open) is a change to it.
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await page.getByRole("button", { name: "Cancel workout" }).click();
  const { rendered, release, stale } = await holdRefreshAfterCancel(page);
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();
  await rendered;
  await startWorkout(page, DAY);
  release();
  await stale().response();
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toBeHidden();
  await notes(page).fill("Still in hand");
});

// The same race with no request held: the refresh after Cancel (rendered before Start, with no write on its way) has
// fully arrived, and Start is tapped a few ms after Next takes it, before it is on screen.
for (const ms of [1, 2, 4]) {
  test(`Start tapped ${ms} ms after a refresh rendered before it has arrived leaves the started workout on screen`, async ({ signedInPage: page }) => {
    // Under the app's own fetch: the next refresh, once armed, is read whole and handed on when the test says, and
    // Start is tapped `ms` after that (the moment is the case under test, not a wait).
    await page.addInitScript(() => {
      const realFetch = window.fetch;
      const trap: { armed: boolean; arrived: boolean; go?: (ms: number) => void; start?: HTMLElement } = { armed: false, arrived: false };
      Object.assign(window, { trap });
      window.fetch = async (input, init) => {
        const res = await realFetch(input, init);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (trap.armed && headers.has("rsc") && !headers.has("next-router-prefetch") && !headers.has("next-router-segment-prefetch")) {
          trap.armed = false;
          await res.clone().arrayBuffer();
          const after = await new Promise<number>((go) => {
            trap.go = go;
            trap.arrived = true;
          });
          setTimeout(() => trap.start?.click(), after);
        }
        return res;
      };
    });
    type Trap = { trap: { armed: boolean; arrived: boolean; go: (ms: number) => void; start: HTMLElement } };
    await openGym(page);
    await startWorkout(page, DAY);
    await refreshesDone(page);
    await page.evaluate(headIsQuiet);
    await page.getByRole("button", { name: "Cancel workout" }).click();
    await page.evaluate(() => ((window as unknown as Trap).trap.armed = true));
    await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
    await expect(page.getByText("Cancelled the workout")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as Trap).trap.arrived)).toBe(true);
    await page
      .getByRole("region", { name: "Training days" })
      .getByRole("button", { name: `Start ${DAY}`, exact: true })
      .evaluate((button) => ((window as unknown as Trap).trap.start = button as HTMLElement));
    await andSettle(page, () => page.evaluate((after) => (window as unknown as Trap).trap.go(after), ms));
    await refreshesDone(page);
    await page.evaluate(headIsQuiet);
    await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
    await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toBeHidden();
  });
}

// A refresh rendered before Start and answered after it while the device is offline: no newer refresh follows it, and the
// workout stays in hand, then and once the device is back online.
test("a refresh rendered before Start and answered after it, offline since, leaves the started workout in hand", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await page.getByRole("button", { name: "Cancel workout" }).click();
  const { rendered, release, stale } = await holdRefreshAfterCancel(page);
  await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
  await expect(page.getByText("Cancelled the workout")).toBeVisible();
  await rendered;
  // Offline from Start's answer on: the refresh it leaves due waits for the network, so no refresh replaces the held one.
  let answered = false;
  await page.route(
    (url) => url.pathname === "/gym",
    async (route) => {
      if (answered || route.request().method() !== "POST") return route.fallback();
      answered = true;
      await onNewConnection(page, async (api) => {
        const answer = await api.fetch(route.request());
        await page.context().setOffline(true);
        await route.fulfill({ response: answer });
      });
    },
  );
  await startWorkout(page, DAY);
  // Every page Next puts on screen replaces the tags it hoists into <head>: the held page is on screen once they change.
  const shown = page.evaluate(
    () => new Promise<void>((resolve) => new MutationObserver((_, seen) => (seen.disconnect(), resolve())).observe(document.head, { childList: true, subtree: true })),
  );
  release();
  await stale().response();
  await shown;
  await page.evaluate(headIsQuiet);
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toBeHidden();

  const refreshed = page.waitForResponse((r) => isRefresh(page, r.request()));
  await page.context().setOffline(false);
  await refreshed;
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(banner(page)).toBeHidden();
  await notes(page).fill("Still in hand");
});

// D-034: a workout finished on another device before this page's first refresh after Start (the page showed none open
// before Start, and shows none again) still leaves the screen, with the toast.
test("a workout finished on another device before the first refresh after Start leaves this page too", async ({ signedInPage: page, browser }) => {
  await openGym(page);
  const release = await holdRefreshes(page);
  await startWorkout(page, DAY);
  const other = await otherDevice(browser, page);
  try {
    await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
    // Ends Resume's tap burst (D-043): Finish may sit where the banner's Resume was.
    await other.keyboard.press("Shift");
    await andSettle(other, () => other.getByRole("button", { name: "Finish workout" }).click());
    await expect(other.getByText("No sets logged: the workout was removed")).toBeVisible();
    await release();
    await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toBeVisible();
    await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
    await expect(banner(page)).toBeHidden();
  } finally {
    await other.context().close();
  }
});

// D-040, D-047: notes changed on another page refuse this page's save; the field then shows the server's notes and the
// text typed here (a space between them, as the field is one line), and the next save keeps both.
test("notes refused because another page changed them show the other page's notes before the text typed here, and the next try saves both", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  const other = await page.context().newPage();
  await openGym(other);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await notes(other).fill("From the other page");
  await andSettle(other, () => notes(other).blur(), "From the other page");
  await other.close();

  await notes(page).fill("From this page");
  await andSettle(page, () => notes(page).blur(), "From this page");
  await expect(toast(page, "These notes changed on another device. Check them and try again.")).toBeVisible();
  await expect(notes(page)).toHaveValue("From this page");
  // The refresh after the refusal brings the server's notes; React commits it a few tasks after its response.
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
  await expect(notes(page)).toHaveValue("From the other page From this page");
  // Only a workout that ended elsewhere leaves the screen on a refusal (D-039): this one stays in hand.
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
  await expect(toast(page, WORKOUT_ENDED_ELSEWHERE)).toHaveCount(0);
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click(), "From this page");
  await expect(banner(page)).toBeVisible();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT notes FROM workout_sessions WHERE user_id = $1", [userId]));
  expect(rows).toEqual([{ notes: "From the other page From this page" }]);
});

// Server notes another device saved, written straight to the database: this page's next notes save is refused.
async function setServerNotes(page: Page, value: string) {
  const userId = await signedInUserId(page);
  await asOwner((admin) => admin.query("UPDATE workout_sessions SET notes = $2 WHERE user_id = $1", [userId, value]));
}

// Blurs the notes field holding `typed`: the save is refused with NOTES_CHANGED, and the refresh after it reaches the field.
async function refusedNotes(page: Page, typed: string) {
  await notes(page).fill(typed);
  await andSettle(page, () => notes(page).blur(), typed);
  await expect(toast(page, NOTES_CHANGED)).toBeVisible();
  // React commits the refresh a few tasks after its response.
  await refreshesDone(page);
  await page.evaluate(headIsQuiet);
}

// Exits the workout (which saves the field) and checks the saved row.
async function exitSaves(page: Page, saved: string) {
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click(), saved);
  await expect(banner(page)).toBeVisible();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT notes FROM workout_sessions WHERE user_id = $1", [userId]));
  expect(rows).toEqual([{ notes: saved }]);
}

// D-047: after a NOTES_CHANGED refusal the field puts the server's notes first only when it does not hold them already,
// so the text is never doubled: neither when the field was typed on top of them, nor on a second refusal after the
// merged text was saved elsewhere.
test("notes refused while the field already holds the server's notes are not doubled", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await refreshesDone(page);
  await setServerNotes(page, "Shared");
  await refusedNotes(page, "Shared and more");
  await expect(notes(page)).toHaveValue("Shared and more");
  await exitSaves(page, "Shared and more");
});

test("a second notes refusal after the merged notes were saved elsewhere does not double them", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await refreshesDone(page);
  await setServerNotes(page, "X");
  await refusedNotes(page, "Mine");
  await expect(notes(page)).toHaveValue("X Mine");
  await dismissToast(page, NOTES_CHANGED);
  // Another device saves the merged text; this page adds more and is refused again.
  await setServerNotes(page, "X Mine");
  await refusedNotes(page, "X Mine more");
  await expect(notes(page)).toHaveValue("X Mine more");
  await exitSaves(page, "X Mine more");
});

// The field holds the server's notes only as whole words, so short notes that are only part of a word ("5" in
// "Bench 5x5") still come first, and the save keeps them.
test("short server notes inside the typed text are still put first after a notes refusal [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await refreshesDone(page);
  await setServerNotes(page, "5");
  await refusedNotes(page, "Bench 5x5");
  await expect(notes(page)).toHaveValue("5 Bench 5x5");
  await exitSaves(page, "5 Bench 5x5");
});

// Server notes that the typed text holds as a whole word, though not at its start, are not put first again.
test("server notes held as a whole word inside the typed text are not doubled after a notes refusal [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await refreshesDone(page);
  await setServerNotes(page, "squat");
  await refusedNotes(page, "bench squat");
  await expect(notes(page)).toHaveValue("bench squat");
  await exitSaves(page, "bench squat");
});

// Notes the server takes as over its limit, typed past the field's own limit (an older page, a paste the field let by).
async function typeTooLong(page: Page, start = "") {
  await notes(page).evaluate((field) => field.removeAttribute("maxlength"));
  await notes(page).fill(start + "x".repeat(GYM_LIMITS.sessionNotes + 1));
}

// Notes another page saved meanwhile, so this page's next notes save is refused with NOTES_CHANGED.
async function notesChangedElsewhere(page: Page) {
  const other = await page.context().newPage();
  await openGym(other);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await notes(other).fill("From the other page");
  await andSettle(other, () => notes(other).blur(), "From the other page");
  await other.close();
}

// A notes refusal that does not end the workout is told once when Exit follows the tap's blur: Exit's own notes save is
// the same text, so it sends nothing again, and the workout stays in hand. The page's clock stands still from Exit on and
// moves 200 ms at a time only while the refreshes after the writes are due, so the toasts (5 s) are still there to count
// however slow the machine is.
const NOT_ENDING: { refusal: string; error: string; type: (page: Page) => Promise<void> }[] = [
  { refusal: "over the limit", error: `Too long (max ${GYM_LIMITS.sessionNotes})`, type: (page) => typeTooLong(page) },
  {
    refusal: "changed on another page",
    error: NOTES_CHANGED,
    type: async (page) => {
      await notesChangedElsewhere(page);
      await notes(page).fill("From this page");
    },
  },
];
for (const { refusal, error, type } of NOT_ENDING) {
  test(`notes refused as ${refusal} on Exit are told once, and the workout stays`, async ({ signedInPage: page }) => {
    await page.clock.install();
    await openGym(page);
    await startWorkout(page, DAY);
    await type(page);
    await pauseClock(page);
    const writes = countWrites(page);

    await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click());
    await refreshesDone(page, { tick: 200 });
    await expect(toast(page, error)).toHaveCount(1);
    expect(writes).toHaveLength(1);
    await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
    await expect(banner(page)).toBeHidden();
  });
}

// A refusal that does not end the workout keeps it in hand (D-039), so a save already waiting behind the refused one still
// goes: the over-the-limit notes are held on their way while the field is changed and Exit tapped.
test("a notes save waiting behind a refusal that does not end the workout is sent, and Exit goes on", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await typeTooLong(page, "Held ");
  const release = await holdWrites(page, "Held ");
  await notes(page).blur();
  await notes(page).fill("Second try");

  await page.getByRole("button", { name: "Exit, finish later" }).click();
  await release();
  await expect(banner(page)).toBeVisible();
  await expect(toast(page, `Too long (max ${GYM_LIMITS.sessionNotes})`)).toHaveCount(1);
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) => admin.query("SELECT notes FROM workout_sessions WHERE user_id = $1", [userId]));
  expect(rows).toEqual([{ notes: "Second try" }]);
});

// GYMB-05: Undo of "Added set" (a set below its target, D-066) after another device deleted that set leaves nothing
// behind, not a row that is not saved.
test("Undo of an added set another device already deleted adds no row back", async ({ signedInPage: page, browser }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Reps", { exact: true }).fill("3");
  await page.getByLabel("Value").fill("60");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  const undo = undoIn(page, /^Added set 1 \(below/);
  await expect(undo).toBeVisible();
  // This page's own refresh first: after the other device's delete, a refresh would take the set off this page.
  await refreshesDone(page);
  const other = await otherDevice(browser, page);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await other.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await andSettle(other, () => other.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(other.getByText("Removed set 1")).toBeVisible();
  await other.context().close();

  await andSettle(page, () => undo.click());
  // A set logged next is the only row: the deleted one did not come back.
  await page.getByLabel("Value").fill("70");
  await page.keyboard.press("Shift"); // ends the Undo's tap burst (D-043)
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 1: 3 × 70 kg/)).toBeVisible();
  await expect(page.getByText(/Set 1: 3 × 60 kg/)).toBeHidden();
  expect(await setCount(await signedInUserId(page))).toBe(1);
});

// D-046: Undo of a deleted set whose number a set logged meanwhile took shows it under the number the server gave it.
// The new set comes from another page: one logged here would take the delete's Undo toast away (D-066).
test("Undo of a deleted set 3 after another page logged a new set 3 shows it as set 4, without a reload", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  for (const kg of ["60", "70"]) {
    await page.getByLabel("Value").fill(kg);
    await page.keyboard.press("Shift"); // ends the last tap's burst (D-043)
    await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  }
  await expect(page.getByText(/Set 3: 5 × 70 kg/)).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 3 of ${EXERCISE}` }).click());
  await expect(page.getByText(/Set 3: 5 × 70 kg/)).toBeHidden();
  const other = await page.context().newPage();
  await openGym(other);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await other.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await other.getByLabel("Value").fill("80");
  await andSettle(other, () => other.getByRole("button", { name: "Log set" }).click());
  await other.close();
  // This page shows the new set 3 after its refresh, and the delete's Undo toast is still there.
  await expect(page.getByText(/Set 3: 5 × 80 kg/)).toBeVisible();

  await andSettle(page, () => undoIn(page, "Removed set 3").click());
  await expect(page.getByText(/Set 4: 5 × 70 kg/)).toBeVisible();
  await expect(page.getByText(/Set 3: 5 × 80 kg/)).toBeVisible();
  await expect(page.getByText(/Set 3: 5 × 70 kg/)).toBeHidden();
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query(
      "SELECT ws.set_order, ws.load_value FROM workout_sets ws JOIN workout_sessions s ON s.id = ws.session_id WHERE s.user_id = $1 ORDER BY ws.set_order",
      [userId],
    ),
  );
  expect(rows).toEqual([
    { set_order: 1, load_value: "60.00" },
    { set_order: 2, load_value: "60.00" },
    { set_order: 3, load_value: "80.00" },
    { set_order: 4, load_value: "70.00" },
  ]);
});

// D-047: the set leaves and its toast shows at once; a delete whose answer is lost puts the set back and takes the
// toast away. An Undo toast has no timer (D-066), so only the lost answer takes it away.
test("a set delete whose answer is lost takes its Removed set toast away and puts the set back", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await refreshesDone(page);
  const release = await holdWrites(page);
  await page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click();
  await expect(page.getByText(SET_LINE)).toBeHidden();
  await expect(toast(page, "Removed set 1")).toBeVisible();
  await release(true);
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await expect(toast(page, "Removed set 1")).toHaveCount(0);
  expect(await setCount(await signedInUserId(page))).toBe(1);
});

// A workout write whose answer never comes says so, and the page's saving flag goes off with the answer, so every
// control of the workout works again: here a set log, which leaves no set behind.
test("a set log whose answer is lost says it failed, and the workout's buttons work again [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Value").fill("60");
  const release = await holdWrites(page);
  await page.getByRole("button", { name: "Log set" }).click();
  await expect(page.getByRole("button", { name: "Finish workout" })).toBeDisabled();
  await release(true);
  await expect(toast(page, "Failed to add set")).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Finish workout" })).toBeEnabled();
  await expect(page.getByText(SET_LINE)).toBeHidden();
  expect(await setCount(await signedInUserId(page))).toBe(0);
});

// A workout write whose code after the answer fails says so too, and the saving flag still goes off: here the set log's
// answer is changed on its way so that it names no set.
test("a set log whose answer the page cannot read says it failed, and the workout's buttons work again [D-047]", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await changeAnswers(page, '"reps"', (text) => text.replace('"set":', '"unread":'));
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Value").fill("60");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click(), '"reps"');
  await expect(toast(page, "Failed to add set")).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Finish workout" })).toBeEnabled();
});

// D-046, D-047: a set already gone from the server (another device deleted it) counts as removed: the set stays off
// the screen and its toast stays, with its Undo, and no failure shows.
test("a set delete answered that the set is gone keeps its Removed set toast", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await refreshesDone(page);
  const userId = await signedInUserId(page);
  await asOwner((admin) =>
    admin.query("DELETE FROM workout_sets WHERE session_id IN (SELECT id FROM workout_sessions WHERE user_id = $1)", [userId]),
  );
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(page.getByText(SET_LINE)).toBeHidden();
  await expect(undoIn(page, "Removed set 1")).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(1);
  expect(await setCount(userId)).toBe(0);
});

// D-047: a refused Undo of a set delete says the server's reason, with no Retry (a Retry is only for an answer that
// never came).
test("Undo of a deleted set refused because the workout was finished elsewhere shows the server's reason", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  // The page's own refresh is done first, so it cannot take the workout off the screen.
  await refreshesDone(page);
  const userId = await signedInUserId(page);
  await asOwner((admin) => admin.query("UPDATE workout_sessions SET duration_minutes = 1 WHERE user_id = $1", [userId]));
  await andSettle(page, () => undoIn(page, "Removed set 1").click());
  await expect(toast(page, WORKOUT_FINISHED)).toBeVisible();
  expect(await toast(page, WORKOUT_FINISHED).getByRole("button", { name: "Retry" }).count()).toBe(0);
  expect(await setCount(userId)).toBe(0);
});

// GYMB-07, GYMB-08, GYMB-18: the set form says why a value cannot be logged, and each new set starts with the checks off.
test("the set form explains a value it refuses, and each new set starts with its checks unchecked", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  const log = page.getByRole("button", { name: "Log set" });
  const value = page.getByLabel("Value");

  await value.fill("-5");
  await expect(page.getByText("Can't be negative")).toBeVisible();
  await expect(log).toBeDisabled();
  await value.fill("0");
  await expect(page.getByText(ZERO_LOAD, { exact: true })).toBeVisible();
  await expect(log).toBeDisabled();
  await value.fill("2,555");
  await expect(page.getByText(TWO_DECIMALS, { exact: true })).toBeVisible();
  await expect(log).toBeDisabled();
  await page.getByLabel("Unit").selectOption("bodyweight");
  await value.fill("0");
  await expect(page.getByText(ZERO_LOAD, { exact: true })).toBeHidden();
  await expect(log).toBeEnabled();
  await page.getByLabel("Unit").selectOption("kg");

  for (const check of ["True failure (0 RIR)", "Partial reps at end", "Good form"]) await expect(page.getByLabel(check)).not.toBeChecked();
  await page.getByLabel("True failure (0 RIR)").check();
  await page.getByLabel("Good form").check();
  await value.fill("60");
  await andSettle(page, () => log.click());
  await expect(page.getByText(SET_LINE)).toBeVisible();
  for (const check of ["True failure (0 RIR)", "Partial reps at end", "Good form"]) await expect(page.getByLabel(check)).not.toBeChecked();
  await expect(value).toHaveValue("60");
  const userId = await signedInUserId(page);
  const { rows } = await asOwner((admin) =>
    admin.query("SELECT ws.is_failure, ws.is_good_form FROM workout_sets ws JOIN workout_sessions s ON s.id = ws.session_id WHERE s.user_id = $1", [userId]),
  );
  expect(rows).toEqual([{ is_failure: true, is_good_form: true }]);
});

// GYMC-09 (D-038): a set more than 50% above the exercise's best is logged on a second tap.
test("a set far above the exercise's best asks for a second tap before it is logged", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  const userId = await signedInUserId(page);

  await page.getByLabel("Value").fill("100");
  const log = page.getByRole("button", { name: "Log set" });
  await log.click();
  const ask = page.getByText("Much more than your best (60 kg). Tap again to log.");
  await expect(ask).toBeVisible();
  await settled(page);
  expect(await setCount(userId)).toBe(1);
  await page.keyboard.press("Shift"); // ends the first tap's burst (D-043)
  await andSettle(page, () => log.click());
  await expect(page.getByText(/Set 2: 5 × 100 kg/)).toBeVisible();
  await expect(ask).toBeHidden();
  expect(await setCount(userId)).toBe(2);

  // Within 50% of the best (now 100 kg) it is one tap.
  await page.getByLabel("Value").fill("150");
  await page.keyboard.press("Shift");
  await andSettle(page, () => log.click());
  await expect(page.getByText(/Set 3: 5 × 150 kg/)).toBeVisible();
});

// GYMC-09 (D-038): the second tap belongs to one form and one log, not to a value typed somewhere else.
test("an outlier's second tap is not carried to another form or past a log", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await page.getByLabel("Value").fill("70");
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 2: 5 × 70 kg/)).toBeVisible();
  const userId = await signedInUserId(page);
  const ask = page.getByText(/Much more than your best/);

  // Armed on the new set's form, the edit form of set 1 still asks.
  await page.getByLabel("Value").fill("150");
  await page.getByRole("button", { name: "Log set" }).click();
  await expect(ask).toBeVisible();
  await page.getByRole("button", { name: `Edit set 1 of ${EXERCISE}` }).click();
  await page.getByLabel("Value").fill("150");
  await expect(ask).toBeHidden();
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "Save set 1" }).click();
  await expect(ask).toBeVisible();
  await settled(page);
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await page.getByRole("button", { name: "Cancel edit" }).click();

  // Logged on the second tap and deleted, the same value asks again.
  await page.getByLabel("Value").fill("120");
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "Log set" }).click();
  await expect(ask).toBeVisible();
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 3: 5 × 120 kg/)).toBeVisible();
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 3 of ${EXERCISE}` }).click());
  await expect(page.getByText(/Set 3:/)).toBeHidden();
  await page.getByLabel("Value").fill("120");
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "Log set" }).click();
  await expect(ask).toBeVisible();
  await settled(page);
  expect(await setCount(userId)).toBe(2);
});

// GYMB-04 (D-043): Log set and a set's Delete act once per tap burst.
test("a double tap on Log set or on a set's Delete writes once", async ({ signedInPage: page }) => {
  await page.clock.install();
  await openGym(page);
  await startWorkout(page, DAY);
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  await page.getByLabel("Value").fill("60");
  // The first set's row pushes the button down, so a second tap that got through would land on the form above it.
  expect(await guardedBurst(page, page.getByRole("button", { name: "Log set" }))).toEqual({ writes: 1, clicks: 1 });
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 2: 5 × 60 kg/)).toBeVisible();
  await page.keyboard.press("Shift");

  // Set 2's Delete slides up under the second tap.
  await page.addStyleTag({ content: "* { overflow-anchor: none }" });
  expect(await guardedBurst(page, page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }))).toEqual({ writes: 1, clicks: 1 });
  await expect(page.getByText(SET_LINE)).toBeHidden();
  await expect(page.getByText(/Set 2: 5 × 60 kg/)).toBeVisible();
  expect(await setCount(await signedInUserId(page))).toBe(1);
});

// GYMB-02 (D-040): the server numbers a set, so two pages logging into one workout never repeat a number.
test("sets logged from two pages into one workout are numbered in turn", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  const other = await page.context().newPage();
  await openGym(other);
  await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
  await logSet(other);
  await expect(other.getByText(/Set 2: 5 × 60 kg/)).toBeVisible();
  await other.close();

  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: "Log set" }).click());
  await expect(page.getByText(/Set 3: 5 × 60 kg/)).toBeVisible();
  await openGym(page);
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  await page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
  for (const n of [1, 2, 3]) await expect(page.getByText(new RegExp(`Set ${n}: 5 × 60 kg`))).toBeVisible();
});

// GYMB-10: an exercise taken off the day while its workout is open keeps its logged sets on screen.
test("an exercise taken off the day keeps its logged sets in the open workout", async ({ signedInPage: page }) => {
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click());
  await expect(banner(page)).toBeVisible();

  const editor = await openEditor(page);
  await editor.getByRole("button", { name: `Remove ${EXERCISE}` }).click();
  await andSettle(page, () => editor.getByRole("button", { name: "Save" }).click(), `"name":"${DAY}"`);
  await expect(editor).toBeHidden();
  await expect(page.getByRole("region", { name: DAY }).getByText(EXERCISE)).toBeHidden();
  await andSettle(page, () => banner(page).getByRole("button", { name: "Resume" }).click());
  // Still open, as it was left, now after the day's exercises.
  await expect(page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(SET_LINE)).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
  await expect(page.getByText("Removed set 1")).toBeVisible();
  expect(await setCount(await signedInUserId(page))).toBe(0);
});

// B2b: the workout on screen is the one the server answered, never just the day that was tapped. Start's answer is
// changed on its way to name another day, which the screen must then show.
test("Start shows the day of the server's answer, not the day that was tapped", async ({ signedInPage: page }) => {
  const other = "Legs (hamstrings)";
  await openGym(page);
  const userId = await signedInUserId(page);
  const ids = Object.fromEntries(
    (await asOwner((admin) => admin.query("SELECT name, id FROM workout_split_days WHERE user_id = $1 AND name = ANY($2)", [userId, [DAY, other]]))).rows.map(
      (r) => [r.name, r.id],
    ),
  );
  await changeAnswers(page, '"isDeload"', (text) => text.replaceAll(ids[DAY], ids[other]).replaceAll(JSON.stringify(DAY), JSON.stringify(other)));
  await pickDay(page, DAY);
  await startWorkout(page, DAY);
  await expect(page.getByRole("region", { name: other })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show Seated hamstring curl", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: `Show ${EXERCISE}`, exact: true })).toBeHidden();
});

// Step 13 (D-038): past workouts are written straight to the database, on dates counted from the app's day (the app's
// time zone, like the server), so the progress figures have weeks to compare.
type PastSet = { date: string; exercise: string; loadType?: "kg" | "plates" | "bodyweight"; load: number; reps?: number; deload?: boolean };

// One finished workout of DAY per entry, with one set of a shared exercise; the page is opened first (it makes the split)
// and opened again after.
async function pastWorkouts(page: Page, workouts: PastSet[]) {
  await openGym(page);
  const userId = await signedInUserId(page);
  await asOwner(async (admin) => {
    const day = (await admin.query("SELECT id FROM workout_split_days WHERE user_id = $1 AND name = $2", [userId, DAY])).rows[0].id;
    for (const w of workouts) {
      const exercise = (await admin.query("SELECT id FROM exercises WHERE user_id IS NULL AND name = $1", [w.exercise])).rows[0].id;
      const session = (
        await admin.query("INSERT INTO workout_sessions (user_id, split_day_id, date, duration_minutes, is_deload) VALUES ($1, $2, $3, 50, $4) RETURNING id", [
          userId,
          day,
          w.date,
          w.deload ?? false,
        ])
      ).rows[0].id;
      await admin.query(
        "INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value) VALUES ($1, $2, $3, 1, $4, $5, $6)",
        [session, userId, exercise, w.reps ?? 8, w.loadType ?? "kg", w.load],
      );
    }
  });
  await openGym(page);
  return userId;
}

const progress = (page: Page) => page.getByRole("region", { name: /^Exercise progress/ });
const ROW = "Chest-supported row"; // a machine exercise, logged here in plates
const PULL_UPS = "Weighted pull-ups"; // a bodyweight exercise: its load is the kg it adds

// GYMC-04: with nothing logged the card keeps its title and its fold. GYMC-03: an exercise on two days with different
// targets shows each day's own. GYMC-01: a browser whose clock is a day ahead of the server renders the same page.
test("the progress card, the muscle map and History render the server's day, with no hydration warning", async ({ signedInPage: page }) => {
  const warnings = hydrationWarnings(page);
  await openGym(page);
  await expect(progress(page).getByRole("button", { name: "Show exercise progress" })).toBeVisible();
  await expect(progress(page).getByText("Log a workout to see your progress.")).toBeVisible();

  await pickDay(page, DAY);
  const map = page.getByRole("region", { name: /^Muscle map/ });
  await expect(map.getByRole("button", { name: "Biceps", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(map.getByText("Bayesian curl (high)", { exact: true })).toBeVisible();
  await expect(map.getByText(`${DAY} · 2 × 5 – 8`, { exact: true })).toBeVisible();
  await expect(map.getByText("Upper (back) · 2 × 8 – 10", { exact: true })).toBeVisible();

  // 89 days ago is still in the 90-day chart for the server; for a browser a day ahead it would not be.
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -89), exercise: EXERCISE, load: 50 },
    { date: addDays(today, -10), exercise: EXERCISE, load: 60 },
  ]);
  await page.clock.install({ time: new Date(Date.now() + 86_400_000) });
  await openGym(page);
  await expect(progress(page).getByRole("img", { name: "Heaviest load (kg) of each workout over the last 90 days" })).toBeVisible();
  await expect(progress(page).getByText("50", { exact: true })).toBeVisible();
  await expect(history(page).getByText("2 workouts", { exact: true })).toBeVisible();
  await settled(page);
  expect(warnings).toEqual([]);
});

// A browser may drop a hidden canvas's drawing buffer, so the model is drawn again when it comes back, at the same size
// too: before, that size counted as drawn already and nothing drew it.
test("the muscle map draws again when it is shown at the size it had before it was hidden", async ({ signedInPage: page }) => {
  await page.addInitScript(() => {
    const draw = WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      document.documentElement.dataset.draws = String(Number(document.documentElement.dataset.draws ?? 0) + 1);
      draw.apply(this, args);
    };
  });
  await openGym(page);
  await expect(page.getByRole("tab", { name: "Front" })).toBeVisible(); // the model is up
  const canvas = page.locator(".muscle-canvas");
  const draws = () => page.evaluate(() => Number(document.documentElement.dataset.draws ?? 0));
  // Two frames: the size observer has run for the change before them.
  const display = (value: string) =>
    canvas.evaluate(
      (el, next) =>
        new Promise<void>((done) => {
          el.style.display = next;
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
      value,
    );
  await display("none");
  const before = await draws();
  expect(before).toBeGreaterThan(0);
  await display("");
  await expect.poll(draws).toBeGreaterThan(before);
});

// D-061: the 3D view is made once per tab; coming back to Gym moves the same canvas into the new card and draws it there.
test("the muscle map draws again after leaving Gym and coming back, on the same WebGL context, and its chips still repaint it", async ({ signedInPage: page }) => {
  await page.addInitScript(() => {
    const add = (name: string) => {
      const data = document.documentElement.dataset;
      data[name] = String(Number(data[name] ?? 0) + 1);
    };
    const draw = WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      add("draws");
      draw.apply(this, args);
    };
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === "webgl2") add("contexts");
      return (getContext as (...a: unknown[]) => RenderingContext | null).call(this, type, ...rest);
    } as typeof getContext;
  });
  const count = (name: "draws" | "contexts") => page.evaluate((n) => Number(document.documentElement.dataset[n] ?? 0), name);
  await openGym(page);
  await expect(page.getByRole("tab", { name: "Front" })).toBeVisible(); // the model is up

  const nav = page.getByRole("navigation", { name: "Main Navigation" });
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await expect(page).toHaveURL(/\/wishlist$/);
  const before = await count("draws");
  await nav.getByRole("link", { name: "Gym" }).click();
  await expect(page).toHaveURL(/\/gym$/);
  await expect(page.getByRole("tab", { name: "Front" })).toBeVisible();
  await expect.poll(() => count("draws")).toBeGreaterThan(before);
  await expect(page.locator(".muscle-canvas canvas")).toHaveCount(1);
  expect(await count("contexts")).toBe(1);

  const drawn = await count("draws");
  await page.getByRole("region", { name: /^Muscle map/ }).getByRole("button", { name: "Biceps", exact: true }).click();
  await expect.poll(() => count("draws")).toBeGreaterThan(drawn);
});

// GYMC-05: plate sets chart in plates until 1 plate has a weight, then in kg; the weight is saved per exercise, with Undo.
test("a signed-in user sets the weight of 1 plate, and the chart turns to kg, with Undo, also after a reload", async ({ signedInPage: page }) => {
  const today = toISODate();
  const userId = await pastWorkouts(page, [
    { date: addDays(today, -14), exercise: ROW, loadType: "plates", load: 6 },
    { date: addDays(today, -7), exercise: ROW, loadType: "plates", load: 7 },
  ]);
  const card = progress(page);
  await expect(card.getByText("1 plate: no weight yet")).toBeVisible();
  await expect(card.getByRole("img", { name: /^Heaviest load \(plates\)/ })).toBeVisible();
  await expect(card.getByText("7", { exact: true })).toBeVisible();

  const saved = `1 plate of ${ROW} = 10 kg`;
  const save = async () => {
    await card.getByRole("button", { name: `Edit 1 plate of ${ROW} in kg` }).click();
    const dialog = page.getByRole("dialog", { name: "Plate weight" });
    await dialog.getByLabel(`1 plate of ${ROW} (kg)`).fill("10");
    await andSettle(page, () => dialog.getByRole("button", { name: "Save" }).click());
    await expect(dialog).toBeHidden();
    await expect(toast(page, saved)).toBeVisible();
  };
  const weights = async () =>
    (await asOwner((admin) => admin.query("SELECT kg FROM exercise_plate_weights WHERE user_id = $1", [userId]))).rows.map((r) => r.kg);

  await save();
  await expect(card.getByText("1 plate = 10 kg")).toBeVisible();
  await expect(card.getByRole("img", { name: /^Heaviest load \(kg\)/ })).toBeVisible();
  await expect(card.getByText("70", { exact: true })).toBeVisible();
  expect(await weights()).toEqual(["10.00"]);

  // Undo takes the weight away again (there was none before).
  await andSettle(page, () => undoIn(page, saved).click());
  await expect(card.getByText("1 plate: no weight yet")).toBeVisible();
  await expect(card.getByText("7", { exact: true })).toBeVisible();
  expect(await weights()).toEqual([]);

  await save();
  await openGym(page);
  await expect(card.getByText("1 plate = 10 kg")).toBeVisible();
  await expect(card.getByText("70", { exact: true })).toBeVisible();
});

test("a plate weight save lost after Cancel shows as a toast, and the form opened again saves its own weight [D-047]", async ({ signedInPage: page }) => {
  await pastWorkouts(page, [{ date: addDays(toISODate(), -7), exercise: ROW, loadType: "plates", load: 7 }]);
  const card = progress(page);
  await lostAfterCancel(page, {
    open: async () => {
      await card.getByRole("button", { name: `Edit 1 plate of ${ROW} in kg` }).click();
      const dialog = page.getByRole("dialog", { name: "Plate weight" });
      await expect(dialog).toBeVisible();
      return dialog;
    },
    type: async (dialog, n) => {
      const field = dialog.getByLabel(`1 plate of ${ROW} (kg)`);
      await field.fill(n === 1 ? "12" : "15");
      if (n === 2) await expect(field).toHaveValue("15");
    },
    held: `"kg":12`,
    failed: "Failed to save the plate weight",
  });
  await expect(toast(page, `1 plate of ${ROW} = 15 kg`)).toBeVisible();
  await expect(card.getByText("1 plate = 15 kg")).toBeVisible();
});

// Each value the server refuses keeps Save off and says why at once, in the server's words, on a phone's touch screen;
// a refusal the server answered goes as soon as the value changes. And Undo of a changed weight puts the one before
// back (the Undo sends the old value, not the new one).
test("the plate weight form says why a value is refused, drops a stale refusal, and Undo of a change puts the old weight back, on a phone", async ({
  signedInPage,
  browser,
}) => {
  const userId = await pastWorkouts(signedInPage, [{ date: addDays(toISODate(), -7), exercise: ROW, loadType: "plates", load: 7 }]);
  const weights = async () =>
    (await asOwner((admin) => admin.query("SELECT kg FROM exercise_plate_weights WHERE user_id = $1", [userId]))).rows.map((r) => r.kg);
  await asOwner((admin) =>
    admin.query("INSERT INTO exercise_plate_weights (user_id, exercise_id, kg) SELECT $1, id, 10 FROM exercises WHERE user_id IS NULL AND name = $2", [userId, ROW]),
  );
  // A touch screen of its own at phone width, signed in as the fixture's user.
  const context = await newDevice(browser, signedInPage, { hasTouch: true, viewport: { width: 375, height: 812 } });
  const page = await context.newPage();
  try {
    await page.goto(new URL("/gym", signedInPage.url()).href);
    const card = progress(page);
    await expect(card.getByText("1 plate = 10 kg")).toBeVisible();
    await card.getByRole("button", { name: `Edit 1 plate of ${ROW} in kg` }).tap();
    const dialog = page.getByRole("dialog", { name: "Plate weight" });
    const field = dialog.getByLabel(`1 plate of ${ROW} (kg)`);
    const save = dialog.getByRole("button", { name: "Save" });
    const moreThanZero = "Must be more than 0", atMost100 = "Must be at most 100";
    const refused = [["0", moreThanZero], ["-1", moreThanZero], ["100.5", atMost100], ["101", atMost100], ["2,555", TWO_DECIMALS], ["abc", "Must be a number"]];
    for (const [value, reason] of refused) {
      await field.fill(value);
      await expect(dialog.getByRole("alert")).toHaveText(reason);
      await expect(save).toBeDisabled();
    }
    for (const value of ["2,5", "2.5", "100"]) {
      await field.fill(value);
      await expect(dialog.getByRole("alert")).toBeHidden();
      await expect(save).toBeEnabled();
    }

    // The server refuses a value the form let through (its request is changed on the way): the next change drops the reason.
    await page.route("**/gym", (route) => {
      const body = route.request().postData() ?? "";
      return route.fallback(route.request().method() === "POST" && body.includes('"kg":50') ? { postData: body.replace('"kg":50', '"kg":100.5') } : {});
    });
    await field.fill("50");
    await andSettle(page, () => save.tap());
    await expect(dialog.getByRole("alert")).toHaveText(atMost100);
    await page.unroute("**/gym");
    await field.fill("40");
    await expect(dialog.getByRole("alert")).toBeHidden();
    await expect(save).toBeEnabled();
    await field.fill("abc");
    await expect(dialog.getByRole("alert")).toHaveText("Must be a number"); // one reason: the field's own
    await field.fill("12,5");
    await expect(dialog.getByRole("alert")).toBeHidden();
    await andSettle(page, () => save.tap());
    await expect(dialog).toBeHidden();
    await expect(card.getByText("1 plate = 12,5 kg")).toBeVisible();
    expect(await weights()).toEqual(["12.50"]);

    await andSettle(page, () => undoIn(page, `1 plate of ${ROW} = 12,5 kg`).tap());
    await expect(card.getByText("1 plate = 10 kg")).toBeVisible();
    expect(await weights()).toEqual(["10.00"]);
  } finally {
    await context.close();
  }
});

// GYMC-06: a bodyweight exercise charts its reps or the kg it adds. GYMC-11: the exercise, the period and that choice
// are kept on the device.
test("a bodyweight exercise charts reps or added weight, and the progress controls are kept after a reload", async ({ signedInPage: page }) => {
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -21), exercise: PULL_UPS, loadType: "bodyweight", load: 0, reps: 12 },
    { date: addDays(today, -14), exercise: PULL_UPS, loadType: "bodyweight", load: 5, reps: 8 },
    { date: addDays(today, -7), exercise: PULL_UPS, loadType: "bodyweight", load: 7.5, reps: 6 },
    { date: addDays(today, -7), exercise: ROW, load: 40 },
  ]);
  const card = progress(page);
  await expect(card.getByRole("tablist", { name: "Bodyweight chart" })).toBeHidden();
  await card.getByRole("combobox", { name: "Exercise" }).selectOption({ label: PULL_UPS });
  const charts = card.getByRole("tablist", { name: "Bodyweight chart" });
  await expect(charts.getByRole("tab", { name: "Reps" })).toHaveAttribute("aria-selected", "true");
  await expect(card.getByRole("img", { name: "Most reps of each workout over the last 90 days" })).toBeVisible();
  await expect(card.getByText("12", { exact: true })).toBeVisible();

  await charts.getByRole("tab", { name: "Added weight" }).click();
  await card.getByRole("tablist", { name: "Chart period" }).getByRole("tab", { name: "30D" }).click();
  const added = card.getByRole("img", { name: "Most added weight (kg) of each workout over the last 30 days" });
  await expect(added).toBeVisible();
  // The value axis in the app's number format (D-037, GYMC-02).
  await expect(card.getByText("7,5", { exact: true })).toBeVisible();
  await expect(card.getByText("12", { exact: true })).toBeHidden();

  await openGym(page);
  await expect(card.getByRole("combobox", { name: "Exercise" }).locator("option:checked")).toHaveText(PULL_UPS);
  await expect(charts.getByRole("tab", { name: "Added weight" })).toHaveAttribute("aria-selected", "true");
  await expect(card.getByRole("tablist", { name: "Chart period" }).getByRole("tab", { name: "30D" })).toHaveAttribute("aria-selected", "true");
  await expect(added).toBeVisible();
});

// D-078: a kg exercise charts its heaviest load, its e1RM or its volume; the choice is kept on the device; a bodyweight
// exercise has only its own Reps / Added weight switch.
test("the Progress measure switch charts Heaviest, e1RM or Volume, is kept after a reload, and is hidden for bodyweight", async ({ signedInPage: page }) => {
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -14), exercise: EXERCISE, load: 50, reps: 8 },
    { date: addDays(today, -7), exercise: EXERCISE, load: 60, reps: 5 },
    { date: addDays(today, -14), exercise: PULL_UPS, loadType: "bodyweight", load: 0, reps: 10 }, // a chart needs two workouts
    { date: addDays(today, -7), exercise: PULL_UPS, loadType: "bodyweight", load: 5, reps: 8 },
  ]);
  const card = progress(page);
  await card.getByRole("combobox", { name: "Exercise" }).selectOption({ label: EXERCISE });
  const measures = card.getByRole("tablist", { name: "Chart measure" });
  await expect(measures.getByRole("tab", { name: "Heaviest" })).toHaveAttribute("aria-selected", "true");
  await expect(card.getByRole("img", { name: "Heaviest load (kg) of each workout over the last 90 days" })).toBeVisible();

  await measures.getByRole("tab", { name: "e1RM" }).click();
  await expect(card.getByRole("img", { name: "Estimated one-rep max (kg) of each workout over the last 90 days" })).toBeVisible();
  await measures.getByRole("tab", { name: "Volume" }).click();
  await expect(card.getByRole("img", { name: "Volume (kg × reps) of each workout over the last 90 days" })).toBeVisible();

  await openGym(page);
  await card.getByRole("combobox", { name: "Exercise" }).selectOption({ label: EXERCISE });
  await expect(measures.getByRole("tab", { name: "Volume" })).toHaveAttribute("aria-selected", "true");
  await expect(card.getByRole("img", { name: "Volume (kg × reps) of each workout over the last 90 days" })).toBeVisible();

  // A bodyweight exercise keeps only its own switch, whatever measure was chosen.
  await card.getByRole("combobox", { name: "Exercise" }).selectOption({ label: PULL_UPS });
  await expect(measures).toBeHidden();
  await expect(card.getByRole("tablist", { name: "Bodyweight chart" })).toBeVisible();
  await expect(card.getByRole("img", { name: "Most reps of each workout over the last 90 days" })).toBeVisible();
});

// The Period and Measure tab lists sit side by side above the chart; where they do not both fit the one that no longer
// fits takes a row of its own, so a tab is never squeezed out of its list or past its label, on a phone and on a desktop.
test("the Progress card's Period and Measure tabs stay inside their lists and the card, with every label whole", async ({ signedInPage: page }) => {
  const today = toISODate();
  await pastWorkouts(page, [
    { date: addDays(today, -14), exercise: EXERCISE, load: 50, reps: 8 },
    { date: addDays(today, -7), exercise: EXERCISE, load: 60, reps: 5 },
  ]);
  const card = progress(page);
  await card.getByRole("combobox", { name: "Exercise" }).selectOption({ label: EXERCISE });
  const periods = card.getByRole("tablist", { name: "Chart period" });
  const measures = card.getByRole("tablist", { name: "Chart measure" });
  await expect(measures).toBeVisible();
  await expect(periods.getByRole("tab")).toHaveText(["30D", "90D", "180D", "365D"]);

  const rounding = 0.5;
  const inside = (inner: { x: number; y: number; width: number; height: number }, outer: { x: number; y: number; width: number; height: number }) =>
    inner.x >= outer.x - rounding &&
    inner.y >= outer.y - rounding &&
    inner.x + inner.width <= outer.x + outer.width + rounding &&
    inner.y + inner.height <= outer.y + outer.height + rounding;
  const checkFit = async () => {
    const cardBox = (await card.boundingBox())!;
    for (const list of [periods, measures]) {
      const listBox = (await list.boundingBox())!;
      expect(inside(listBox, cardBox), `${await list.getAttribute("aria-label")} inside the card`).toBe(true);
      for (const tab of await list.getByRole("tab").all()) {
        const label = await tab.textContent();
        expect(inside((await tab.boundingBox())!, listBox), `tab ${label} inside its list`).toBe(true);
        expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth), `tab ${label} shows its whole label`).toBe(true);
      }
    }
  };

  await checkFit();
  await page.setViewportSize({ width: 375, height: 812 });
  await checkFit();
});

// D-047: History shows 10 workouts, and More opens all of them in a dialog drawn with the same rows, which open into
// their sets there too. A row open in both lists names its details with an id of its own in each (no duplicate id;
// axe does not look behind the open dialog, so the ids are checked here).
test("History's More opens every workout in a dialog, where a row opens into its sets", async ({ signedInPage: page }) => {
  const today = toISODate();
  // Newest first: 40 kg a week ago, 51 kg twelve weeks ago.
  await pastWorkouts(page, Array.from({ length: 12 }, (_, i) => ({ date: addDays(today, -7 * (i + 1)), exercise: EXERCISE, load: 40 + i })));
  const rows = (list: Locator) => list.getByRole("button", { name: /^Upper \(chest\)/ });
  await expect(history(page).getByText("12 workouts", { exact: true })).toBeVisible();
  await expect(rows(history(page))).toHaveCount(10);

  await history(page).getByRole("button", { name: "More" }).click();
  const all = page.getByRole("dialog", { name: "All workouts" });
  await expect(rows(all)).toHaveCount(12);
  await rows(all).last().click();
  await expect(rows(all).last()).toHaveAttribute("aria-expanded", "true");
  await expect(all.getByText("8 × 51 kg", { exact: true })).toBeVisible();
  // The newest row is in both lists: open, it shows its sets in each.
  await rows(all).first().click();
  await expect(all.getByText("8 × 40 kg", { exact: true })).toBeVisible();
  await expect(history(page).getByText("8 × 40 kg", { exact: true })).toBeAttached();
  // Each toggle names the details of its own list, and no id is on the page twice.
  for (const list of [all, history(page)]) {
    const controls = await rows(list).first().getAttribute("aria-controls");
    await expect(list.locator(`[id="${controls}"]`)).toContainText("8 × 40 kg");
    await expect(page.locator(`[id="${controls}"]`)).toHaveCount(1);
  }
  await expectNoSeriousViolations(page);
});

// GYMA-18, GYMC-07: a deload week is left out whole, also a workout in it not started as a deload; the week after
// compares with the week before the deload.
test("History leaves deload weeks out of the comparison and compares past them", async ({ signedInPage: page }) => {
  const sunday = weekStart(toISODate());
  await pastWorkouts(page, [
    { date: addDays(sunday, -21), exercise: EXERCISE, load: 100 },
    { date: addDays(sunday, -14), exercise: EXERCISE, load: 60, deload: true },
    { date: addDays(sunday, -12), exercise: EXERCISE, load: 70 },
    { date: addDays(sunday, -7), exercise: EXERCISE, load: 110 },
  ]);
  await expect(history(page).getByText("4 workouts", { exact: true })).toBeVisible();
  await expect(history(page).getByText("1 ↑ · 0 = · 0 ↓ vs the week before")).toHaveCount(1);
  await expect(history(page).getByText("Deload week, left out of progress")).toHaveCount(2);
  await expect(history(page).getByText("Nothing to compare with yet")).toHaveCount(1);
  await expect(progress(page).getByRole("img", { name: /^Heaviest load \(kg\)/ })).toBeVisible();
  await expect(progress(page).getByText("110", { exact: true })).toBeVisible();
  await expect(progress(page).getByText("100", { exact: true })).toBeVisible();
  await expect(progress(page).getByText("60", { exact: true })).toBeHidden();
});

// The deload dialog lists its weeks from the server's day: a browser whose clock is a week ahead or behind still marks
// the server's week as this week.
for (const days of [7, -7]) {
  test(`the deload dialog lists its weeks from the server's day, with the browser ${days} days off`, async ({ signedInPage: page }) => {
    await page.clock.install({ time: new Date(Date.now() + days * 86_400_000) });
    await openGym(page);
    await page.getByRole("button", { name: "Edit deload weeks" }).click();
    const last = page.getByRole("dialog", { name: "Deload weeks" }).getByLabel("Last deload");
    const sunday = weekStart(toISODate());
    await expect(last.getByRole("option", { name: /\(this week\)$/ })).toHaveText(`${formatDMY(sunday)} - ${formatDMY(addDays(sunday, 6))} (this week)`);
  });
}

// Item 2 (D-043): the banner's Resume locks its own spot, so a double tap resumes once and the second tap lands nowhere.
test("a double tap on the banner's Resume resumes once", async ({ signedInPage: page }) => {
  await page.clock.install();
  await openGym(page);
  await startWorkout(page, DAY);
  await andSettle(page, () => page.getByRole("button", { name: "Exit, finish later" }).click());
  // A new page, so Exit's own tap burst (its spot may hold the banner's Resume now) is over.
  await openGym(page);
  const resume = banner(page).getByRole("button", { name: "Resume" });
  await expect(resume).toBeVisible();
  expect(await guardedBurst(page, resume)).toEqual({ writes: 1, clicks: 1 });
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeVisible();
});

// A write refused because the workout ended elsewhere (finished: WORKOUT_FINISHED; cancelled: WORKOUT_GONE) takes the
// workout off the screen at once, with one toast, and sends no other write after it; the refresh that follows shows no
// second toast. The other device's clock stands still, so the workout leaves before any refresh; the clock then moves
// only for the refresh (`refreshOnStoppedClock`), so the toast stays however long the refresh takes. Notes typed and not saved yet go with the tap's blur, so Exit and Finish then send nothing of
// their own. A set's Delete in a cancelled workout finds no set (SET_GONE, which says nothing of the workout), so that
// workout leaves on the refresh that follows the answer, with the same one toast.
const ENDINGS = ["finished", "cancelled"] as const;
const typedThen = (button: string) => async (other: Page) => {
  await notes(other).fill("Typed here");
  await andSettle(other, () => other.getByRole("button", { name: button }).click(), "Typed here");
};
const STALE_WRITES: {
  write: string;
  act: (other: Page) => Promise<void>;
  onRefresh?: (typeof ENDINGS)[number];
}[] = [
  {
    write: "Cancel",
    act: async (other) => {
      await other.getByRole("button", { name: "Cancel workout" }).click();
      await andSettle(other, () => other.getByRole("button", { name: "Delete", exact: true }).click());
    },
  },
  { write: "Finish", act: (other) => andSettle(other, () => other.getByRole("button", { name: "Finish workout" }).click()) },
  {
    write: "a logged set",
    act: async (other) => {
      await other.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
      await other.getByLabel("Value").fill("60");
      await andSettle(other, () => other.getByRole("button", { name: "Log set" }).click());
    },
  },
  {
    write: "a set's Delete",
    act: async (other) => {
      await other.getByRole("button", { name: `Show ${EXERCISE}`, exact: true }).click();
      await andSettle(other, () => other.getByRole("button", { name: `Delete set 1 of ${EXERCISE}` }).click());
    },
    onRefresh: "cancelled",
  },
  {
    write: "Pause",
    act: async (other) => {
      // Ends Resume's tap burst (D-043): Pause may sit where the banner's Resume was.
      await other.keyboard.press("Shift");
      await andSettle(other, () => other.getByRole("button", { name: "Pause", exact: true }).click());
    },
  },
  {
    write: "a notes save",
    act: async (other) => {
      await notes(other).fill("Typed here");
      await andSettle(other, () => notes(other).blur(), "Typed here");
    },
  },
  { write: "Exit", act: (other) => andSettle(other, () => other.getByRole("button", { name: "Exit, finish later" }).click()) },
  { write: "notes typed, then Exit,", act: typedThen("Exit, finish later") },
  { write: "notes typed, then Finish,", act: typedThen("Finish workout") },
];
for (const { write, act, onRefresh } of STALE_WRITES) {
  for (const ended of ENDINGS) {
    const when = onRefresh === ended ? "on the refresh that follows" : "at once";
    test(`${write} of a workout ${ended} on another device takes it off the screen ${when}, with one toast [D-039]`, async ({ signedInPage: page, browser }) => {
      await openGym(page);
      await startWorkout(page, DAY);
      await logSet(page);
      const other = await otherDevice(browser, page);
      await andSettle(other, () => banner(other).getByRole("button", { name: "Resume" }).click());
      await expect(other.getByRole("timer", { name: "Workout time" })).toBeVisible();
      if (ended === "finished") {
        await andSettle(page, () => page.getByRole("button", { name: "Finish workout" }).click());
      } else {
        await page.getByRole("button", { name: "Cancel workout" }).click();
        await andSettle(page, () => page.getByRole("button", { name: "Delete", exact: true }).click());
      }
      const userId = await signedInUserId(page);
      const sets = await setCount(userId);
      const writes = countWrites(other);

      await act(other);
      if (onRefresh === ended) {
        await settled(other);
        await expect(other.getByRole("timer", { name: "Workout time" })).toBeVisible();
        await expect(toast(other, WORKOUT_ENDED_ELSEWHERE)).toHaveCount(0);
      } else {
        await expect(other.getByRole("timer", { name: "Workout time" })).toBeHidden();
        await expect(toast(other, WORKOUT_ENDED_ELSEWHERE)).toHaveCount(1);
      }
      await refreshOnStoppedClock(other);
      expect(writes).toHaveLength(1);
      await expect(toast(other, WORKOUT_ENDED_ELSEWHERE)).toHaveCount(1);
      await expect(toast(other, WORKOUT_FINISHED)).toHaveCount(0);
      await expect(toast(other, WORKOUT_GONE)).toHaveCount(0);
      await expect(other.getByRole("timer", { name: "Workout time" })).toBeHidden();
      expect(await setCount(userId)).toBe(sets);
      await other.context().close();
    });
  }
}

// The tab bar shows only below 1024 px, so on a wider window Delete keeps no room for it. At the page's end the question,
// taller than "Cancel workout", pushes Delete past the window's bottom edge: opening it scrolls just enough to show Delete,
// not the phone's extra room for the bar (which would put it about 6rem higher).
test("on a desktop, Delete of the Cancel question at the page's end scrolls only into view", async ({ signedInPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGym(page);
  await startWorkout(page, DAY);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.getByRole("button", { name: "Cancel workout" }).click();
  const del = page.getByRole("button", { name: "Delete", exact: true });
  await expect(del).toBeInViewport();
  const box = (await del.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(800 - 2);
  expect(box.y + box.height).toBeLessThanOrEqual(800 + 1);
});

// On a phone the question that replaces "Cancel workout" is taller than that button, so its Delete would land under the
// tab bar: opening it scrolls it above the bar, and a tap at Delete's place on the screen deletes the workout.
test("on a phone, Delete of the Cancel question shows above the tab bar and a tap there deletes the workout", async ({ signedInPage: page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openGym(page);
  await startWorkout(page, DAY);
  await logSet(page);
  const toasts = page.locator(".toast-item");
  while (await toasts.count()) await toasts.first().getByRole("button", { name: "Dismiss notification" }).click();
  await expect(toasts).toHaveCount(0);
  // What a tap at a point of the screen lands on.
  const hit = (at: { x: number; y: number }) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button, a")?.textContent, at);

  // "Cancel workout" just above the tab bar, where a thumb finds it at the end of the workout.
  const cancel = page.getByRole("button", { name: "Cancel workout" });
  await cancel.scrollIntoViewIfNeeded();
  const barTop = (await page.getByRole("navigation", { name: "Mobile Navigation" }).boundingBox())!.y;
  const before = (await cancel.boundingBox())!;
  await page.evaluate((dy) => window.scrollBy(0, dy), before.y + before.height - (barTop - 8));
  const at = center(await cancel.boundingBox());
  expect(await hit(at)).toBe("Cancel workout");
  await page.mouse.click(at.x, at.y);

  const del = page.getByRole("button", { name: "Delete", exact: true });
  await expect(del).toBeVisible();
  const spot = center(await del.boundingBox());
  expect(await hit(spot)).toBe("Delete");
  await andSettle(page, () => page.mouse.click(spot.x, spot.y));
  await expect(page).toHaveURL(/\/gym$/);
  await expect(toast(page, "Cancelled the workout")).toBeVisible();
  await expect(page.getByRole("timer", { name: "Workout time" })).toBeHidden();
  expect(await setCount(await signedInUserId(page))).toBe(0);
});
