"use client";

import { useRef, useState } from "react";
import { addDays, appTime } from "@/lib/format-date";
import { formatAmount, formatNumber, NOT_WHOLE, roundTo } from "@/lib/number-format";
import {
  CHANGED_ELSEWHERE,
  GOAL_RANGES,
  MAX_STEPS,
  MAX_WATER_ML,
  mealAmountsProblem,
  mealHasValue,
  visible,
} from "@/lib/rules";
import type { ValueChange } from "@/lib/validations/food";
import { AddButton, BigNumber, Card, Dashboard, DashboardAside, DashboardMain, EmptyNote, Field, FieldPair, FormModal, type FormOpening, Page, ProgressBar, SmallButton, Toolbar } from "../components/blocks";
import { changedFields, refusal, valuesOf } from "../components/forms";
import { AnimatedNumber } from "../components/animated-number";
import { Segmented } from "../components/segmented";
import { isClaudeEnabled } from "@/lib/features";
import { undoWith, useToast } from "../components/toast";
import { useOnce } from "../components/once";
import { useServerState } from "../components/server-state";
import { useDeviceState } from "../components/device-state";
import { HistoryCard } from "./history-card";
import { WeightCard, type WeightEntry } from "./weight-card";
import { ShoppingTab, type BoughtBefore, type ShoppingItemData } from "./shopping-tab";
import { DeleteButton, EditButton, ListBox, useMoreDialog } from "../components/lists";
import {
  setWaterAction,
  copyYesterdayMealsAction,
  deleteMealAction,
  restoreMealAction,
  addMealAction,
  updateStepsAction,
  updateTargetsAction,
} from "@/actions/food";
import { sendFoodChatMessageAction } from "@/actions/food-chat";

interface MealData {
  id: string;
  date: string;
  name: string;
  calories: number;
  protein: string;
  carbs: string;
  fat: string;
  isEstimated?: boolean;
  createdAt?: Date | string;
}


interface FoodClientProps {
  userName: string;
  todayDate: string;
  targets: {
    calories: number;
    proteinGrams: number;
    carbsGrams: number;
    fatGrams: number;
    waterMl: number;
    steps: number;
  };
  initialSummary: {
    date: string;
    meals: MealData[];
    totals: {
      calories: number;
      protein: number;
      carbs: number;
      fat: number;
    };
    metrics: {
      waterMl: number;
      steps: number;
      notes: string | null;
    };
  };
  /** The last 365 days of weigh-ins (the database keeps all of them). */
  initialWeights: WeightEntry[];
  /** Water and steps of the last 90 days (today included): the last 7 give the 7-day average, all of them the History card (D-083). */
  weekMetrics: { date: string; waterMl: number; steps: number }[];
  /** The calories and protein per day with a meal over the last 90 days, newest first. */
  nutritionHistory: { date: string; calories: number; protein: number }[];
  initialShoppingList: ShoppingItemData[];
  /** The user's store sections in walking order, without the built-in "other". */
  shoppingCategories: string[];
  /** The user's units in order, without the built-in "pcs". */
  shoppingUnits: string[];
  boughtBefore: BoughtBefore[];
  /** Whether yesterday has meals: today's meal list then offers to copy them. */
  copyableMeals: boolean;
  /** The 40 latest distinct named foods with their latest amounts, newest first: the meal form's recent foods (D-081). */
  recentFoods: { name: string; calories: number; protein: string; carbs: string; fat: string }[];
}

/** The recent foods shown before a search is typed. */
const RECENT_SHOWN = 10;

type Goals = FoodClientProps["targets"];
const NUTRITION_GOALS = [
  { key: "calories", label: "Calories (kcal)", ...GOAL_RANGES.calories },
  { key: "proteinGrams", label: "Protein (g)", ...GOAL_RANGES.proteinGrams },
  { key: "carbsGrams", label: "Carbs (g)", ...GOAL_RANGES.carbsGrams },
  { key: "fatGrams", label: "Fat (g)", ...GOAL_RANGES.fatGrams },
] as const;
type NutritionGoal = (typeof NUTRITION_GOALS)[number]["key"];
// The most one day's total can hold: the same limits as setWaterAction and updateStepsAction.
const METRIC_MAX = { water: MAX_WATER_ML, steps: MAX_STEPS };
const METRIC_GOAL = { water: GOAL_RANGES.waterMl, steps: GOAL_RANGES.steps };
const METRIC_KEY = { water: "waterMl", steps: "steps" } as const;
type Metric = keyof typeof METRIC_KEY;
const METRICS = ["water", "steps"] as const;
/**
 * What the water or steps form changed, each as the value it showed and the new one: only these are sent, and its Undo
 * sends back only these, reversed.
 */
type MetricChange = { amount?: ValueChange; goal?: ValueChange };
/** A water or steps form: what its fields hold, and what they showed when it opened (`base`). */
type MetricForm = { amount: string; goal: string; base: { amount: number; goal: number } };
const NO_METRIC_FORM: MetricForm = { amount: "", goal: "", base: { amount: 0, goal: 0 } };
const reversed = (change?: ValueChange) => change && { from: change.to, to: change.from };

// The open tab is kept on this device (D-041); a stored tab the page does not have shows Today.
const TAB_KEY = "lt-health-tab";
const FIRST_TAB: string = "daily";

/** A meal's own name for its buttons: a meal saved with no name is "Meal", so the time and calories tell them apart. */
function mealLabel(meal: MealData) {
  const name = visible(meal.name) ? meal.name : "Meal";
  const time = meal.createdAt ? ` of ${appTime(new Date(meal.createdAt))}` : "";
  return `${name}${time}, ${formatNumber(meal.calories)} kcal`;
}

export function FoodClient({
  userName,
  todayDate,
  targets,
  initialSummary,
  initialWeights,
  weekMetrics,
  nutritionHistory,
  initialShoppingList,
  shoppingCategories: initialCategories,
  shoppingUnits: initialUnits,
  boughtBefore,
  copyableMeals,
  recentFoods,
}: FoodClientProps) {
  // The day and its data come from the server: a refresh (after a write, on focus, at midnight) brings the new ones.
  const [summary, setSummary] = useServerState(initialSummary);
  const [goals, setGoals] = useServerState(targets);
  const [storedTab, setActiveTab] = useDeviceState(TAB_KEY, FIRST_TAB);
  const activeTab = storedTab === "shopping" || (storedTab === "chat" && isClaudeEnabled()) ? storedTab : "daily";
  const [isMealModalOpen, setIsMealModalOpen] = useState(false);
  // The open form's error; only one form is open at a time, and a save answers in its form only while that opening is
  // on screen (`refused`).
  const [errorMsg, setErrorMsg] = useState("");
  // The water or steps form open, if any: each is its own form, so a save out in one never holds the other.
  const [metricOpen, setMetricOpen] = useState<Metric | null>(null);
  // Each form's fields, its own so the one opened again while its save is out shows what it sent. `base` is what the
  // form showed when it opened: a save sends only the fields changed from it, each with the value it showed, so a
  // refresh while the form is open (another tab's save) is neither written back nor overwritten (D-040).
  const [metricForms, setMetricForms] = useState<Record<Metric, MetricForm>>({ water: NO_METRIC_FORM, steps: NO_METRIC_FORM });
  const setMetricForm = (metric: Metric, patch: Partial<MetricForm>) =>
    setMetricForms((forms) => ({ ...forms, [metric]: { ...forms[metric], ...patch } }));
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [goalInputs, setGoalInputs] = useState<Record<NutritionGoal, string>>({ calories: "", proteinGrams: "", carbsGrams: "", fatGrams: "" });
  const [goalsBase, setGoalsBase] = useState<Goals>(targets);
  // While a water form's save is unanswered the water taps wait: they send the total on screen, which that save is
  // about to change. Only disables the taps; the guard is `once` (D-047).
  const [waterSaving, setWaterSaving] = useState(false);
  const { showToast, changed } = useToast();
  // A tap that writes acts once per tap burst (D-043): one water write at a time, one delete per meal, one chat message
  // at a time. Forms get the same from FormModal.
  const once = useOnce();
  // The button last tapped, set before its own handler runs.
  const tappedButton = useRef<Element | null>(null);
  const noteTap = (e: React.MouseEvent) => (tappedButton.current = (e.target as Element).closest("button"));
  const openMealForm = () => {
    setErrorMsg("");
    setFoodQuery("");
    setIsMealModalOpen(true);
  };

  // In-app Food AI Chat state
  const [chatMessages, setChatMessages] = useState<
    Array<{
      role: "user" | "assistant";
      text: string;
      meals?: MealData[];
      leftOut?: string[];
    }>
  >([]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);

  // Meal input state: machine numbers ("12.5") from the number fields.
  const [mealName, setMealName] = useState("");
  const [foodQuery, setFoodQuery] = useState("");
  const [mealCalories, setMealCalories] = useState("");
  const [mealProtein, setMealProtein] = useState("");
  const [mealCarbs, setMealCarbs] = useState("");
  const [mealFat, setMealFat] = useState("");
  const entered = {
    calories: Number(mealCalories) || 0,
    protein: Number(mealProtein) || 0,
    carbs: Number(mealCarbs) || 0,
    fat: Number(mealFat) || 0,
  };

  const setStatusMessage = (message: string) => {
    if (message) showToast({ message, type: "warning" });
  };
  // A refused save shows in its form while that opening is on screen, and as a warning toast once it is not. A value
  // another device changed first closes the form with the reason, so the refresh shows the current value.
  const refused = (error: string, stillOpen: () => boolean, close: () => void) => {
    const elsewhere = error === CHANGED_ELSEWHERE;
    if (elsewhere && stillOpen()) close();
    refusal(() => !elsewhere && stillOpen(), setErrorMsg, setStatusMessage)(error);
  };

  const mealKeys = (meals: MealData[]) => meals.map((m) => `meals:${m.id}`);

  // sign 1 adds the meal to the day, -1 removes it; either is a no-op when the day already is that way.
  function applyMeal(meal: MealData, sign: 1 | -1) {
    setSummary((prev) => {
      if (prev.meals.some((m) => m.id === meal.id) === (sign === 1)) return prev;
      return {
        ...prev,
        meals: sign === 1 ? [...prev.meals, meal].sort((a, b) => +new Date(a.createdAt ?? 0) - +new Date(b.createdAt ?? 0)) : prev.meals.filter((m) => m.id !== meal.id),
        totals: {
          calories: Math.max(0, prev.totals.calories + sign * meal.calories),
          protein: Math.max(0, roundTo(prev.totals.protein + sign * Number(meal.protein), 1)),
          carbs: Math.max(0, roundTo(prev.totals.carbs + sign * Number(meal.carbs), 1)),
          fat: Math.max(0, roundTo(prev.totals.fat + sign * Number(meal.fat), 1)),
        },
      };
    });
  }

  /**
   * Undo of a log or a copy: the meals leave the day at once, in one delete; if the server refuses it they come back and
   * the toast says why. `removed` gets the ids that went.
   */
  const undoLogged = (logged: MealData[], removed?: (ids: Set<string>) => void) =>
    undoWith(
      showToast,
      async () => {
        logged.forEach((m) => applyMeal(m, -1));
        const res = await deleteMealAction({ mealIds: logged.map((m) => m.id) }).catch(() => null);
        const gone = new Set(res?.success ? res.deleted.map((m) => m.id) : []);
        logged.filter((m) => !gone.has(m.id)).forEach((m) => applyMeal(m, 1));
        removed?.(gone);
        return res?.success ? true : res;
      },
      (back) => (back && !back.success ? back.error : "Failed to undo"),
    );

  /** Copies yesterday's meals into today (the server picks both days); one Undo toast removes exactly the copies. */
  async function handleCopyYesterday() {
    const res = await copyYesterdayMealsAction().catch(() => null);
    if (!res?.success) return setStatusMessage(res?.error ?? "Failed to copy yesterday's meals");
    const copies = res.meals as MealData[];
    copies.forEach((m) => applyMeal(m, 1));
    showToast({
      message: `Copied ${copies.length} meal${copies.length === 1 ? "" : "s"} from yesterday`,
      type: "success",
      touches: mealKeys(copies),
      onUndo: undoLogged(copies),
    });
  }

  /** Delete from the list: the meal leaves the day at once; Undo puts the same meal back under its old id and time. */
  function handleDeleteMeal(meal: MealData) {
    applyMeal(meal, -1);
    const saved = deleteMealAction({ mealIds: [meal.id] }).catch(() => null);
    void saved.then((res) => {
      if (res?.success) return;
      applyMeal(meal, 1);
      showToast({ message: res?.error ?? "Failed to remove meal", type: "warning" });
    });
    showToast({
      message: `Removed "${meal.name}"`,
      type: "success",
      touches: mealKeys([meal]),
      saved,
      onUndo: undoWith(
        showToast,
        async () => {
          const back = await restoreMealAction({
            id: meal.id,
            date: meal.date,
            name: meal.name,
            calories: meal.calories,
            protein: Number(meal.protein),
            carbs: Number(meal.carbs),
            fat: Number(meal.fat),
            isEstimated: meal.isEstimated ?? false,
            createdAt: meal.createdAt ? new Date(meal.createdAt).toISOString() : undefined,
          }).catch(() => null);
          if (back?.success) applyMeal(meal, 1);
          return back;
        },
        (back) => (back && !back.success ? back.error : "Failed to restore meal"),
      ),
    });
    return saved;
  }

  async function handleLogMeal(e: React.FormEvent, { id, stillOpen }: FormOpening) {
    e.preventDefault();
    if (!mealHasValue(entered)) return;
    // The server's own check (the same function), so the form refuses with its limits and words, in its order.
    const problem = mealAmountsProblem(entered);
    if (problem) return setErrorMsg(problem);

    setErrorMsg("");
    // The id comes from the form's opening, so a repeat of the same save after a lost answer adds nothing (D-040).
    // An empty name is not sent: the server names the meal "Meal".
    const res = await addMealAction({ id, date: todayDate, name: mealName.trim() || undefined, ...entered }).catch(() => null);
    if (!res?.success) return refused(res?.error ?? "Failed to add meal", stillOpen, () => setIsMealModalOpen(false));
    const meal = res.meal as MealData;
    applyMeal(meal, 1);
    // Only the fields still holding what this save sent are cleared, so a form opened since keeps what was typed in it.
    const sent: [string, (set: (now: string) => string) => void][] = [
      [mealName, setMealName],
      [mealCalories, setMealCalories],
      [mealProtein, setMealProtein],
      [mealCarbs, setMealCarbs],
      [mealFat, setMealFat],
    ];
    sent.forEach(([value, set]) => set((now) => (now === value ? "" : now)));
    if (stillOpen()) setIsMealModalOpen(false);
    // The new row shows the meal, and its Delete undoes it (D-066); a Save again after a lost answer finds the meal the
    // first one logged (D-040), and a note says so.
    if (res.repeated) showToast({ message: "Already saved", type: "success", touches: mealKeys([meal]) });
    else changed(mealKeys([meal]));
  }

  const setMetric = (key: "waterMl" | "steps", value: number) =>
    setSummary((prev) => ({ ...prev, metrics: { ...prev.metrics, [key]: value } }));
  const putGoals = (patch: Partial<Goals>) => setGoals((prev) => ({ ...prev, ...patch }));
  // The rows a water or steps change touches: the day's amount and the goal's column of the one targets row.
  const metricKeys = (metric: Metric, change: MetricChange) => [
    ...(change.amount === undefined ? [] : [`daily_metrics:${todayDate}:${METRIC_KEY[metric]}`]),
    ...(change.goal === undefined ? [] : [`nutrition_targets:${METRIC_KEY[metric]}`]),
  ];
  // Sends only what changed; the server writes both or neither, and neither when another device changed one first.
  const writeMetric = (metric: Metric, change: MetricChange) => {
    const goal = change.goal === undefined ? {} : { goal: change.goal };
    return (
      metric === "water"
        ? setWaterAction({ date: todayDate, ...(change.amount === undefined ? {} : { waterMl: change.amount }), ...goal })
        : updateStepsAction({ date: todayDate, ...(change.amount === undefined ? {} : { steps: change.amount }), ...goal })
    ).catch(() => null);
  };
  // Puts on the screen what the server saved.
  const showSaved = (metric: Metric, res: Awaited<ReturnType<typeof writeMetric>>) => {
    if (!res?.success) return;
    const key = METRIC_KEY[metric];
    if (res.metrics) setMetric(key, res.metrics[key]);
    if (res.targets) putGoals({ [key]: res.targets[key] });
  };
  // What the screen shows for a change: the amount and goal it sets.
  const showChange = (metric: Metric, change: MetricChange) => {
    const key = METRIC_KEY[metric];
    if (change.amount !== undefined) setMetric(key, change.amount.to);
    if (change.goal !== undefined) putGoals({ [key]: change.goal.to });
  };

  // A tap sets the day's new total at once, which shows it with no toast, and the water form undoes it (D-066); a refused
  // save puts the old total back. The total it showed and the new one are sent, not the amount added, so a repeat or a
  // stale screen changes nothing (D-040).
  function addWater(tap: number) {
    const previous = summary.metrics.waterMl;
    const total = Math.min(previous + tap, MAX_WATER_ML);
    if (total === previous) {
      showToast({ message: `Water is already at the ${formatNumber(MAX_WATER_ML)} ml limit` });
      return;
    }
    setMetric("waterMl", total);
    changed(metricKeys("water", { amount: { from: previous, to: total } }));
    const saved = writeMetric("water", { amount: { from: previous, to: total } });
    void saved.then((res) => {
      if (res?.success) return;
      setSummary((prev) => (prev.metrics.waterMl === total ? { ...prev, metrics: { ...prev.metrics, waterMl: previous } } : prev));
      showToast({ message: res?.error ?? "Failed to add water", type: "warning" });
    });
    return saved;
  }

  function openMetricEdit(metric: Metric) {
    setErrorMsg("");
    setMetricOpen(metric);
  }

  // A new opening of a water or steps form starts from the day's total and goal.
  function startMetricForm(metric: Metric) {
    const base = { amount: summary.metrics[METRIC_KEY[metric]], goal: goals[METRIC_KEY[metric]] };
    setMetricForm(metric, { amount: String(base.amount), goal: String(base.goal), base });
  }

  async function handleMetricSubmit(e: React.FormEvent, metric: Metric, { stillOpen }: FormOpening) {
    e.preventDefault();
    const form = metricForms[metric];
    const value = Number(form.amount);
    const goal = Number(form.goal);
    const range = METRIC_GOAL[metric];
    if (!Number.isInteger(value)) return setErrorMsg(NOT_WHOLE);
    if (value < 0 || value > METRIC_MAX[metric]) return setErrorMsg(`The total must be between 0 and ${formatNumber(METRIC_MAX[metric])}`);
    if (!Number.isInteger(goal) || goal < range.min || goal > range.max)
      return setErrorMsg(`The goal must be between ${formatNumber(range.min)} and ${formatNumber(range.max)}`);
    const before = form.base;
    const patch = changedFields(before, { amount: value, goal });
    const change: MetricChange = Object.fromEntries(Object.entries(patch).map(([key, to]) => [key, { from: before[key as keyof typeof before], to }]));
    if (change.amount === undefined && change.goal === undefined) return setMetricOpen(null);
    const undo: MetricChange = { amount: reversed(change.amount), goal: reversed(change.goal) };
    const close = () => setMetricOpen((open) => (open === metric ? null : open));
    setErrorMsg("");
    if (metric === "water") setWaterSaving(true);
    const res = await writeMetric(metric, change);
    if (metric === "water") setWaterSaving(false);
    if (!res?.success) return refused(res?.error ?? `Failed to save ${metric}`, stillOpen, close);
    showSaved(metric, res);
    if (stillOpen()) close();
    const name = metric === "water" ? "Water" : "Steps";
    const unit = metric === "water" ? " ml" : "";
    const amount = `${formatNumber(value)}${unit}`;
    const target = `${formatNumber(goal)}${unit}`;
    showToast({
      message:
        change.goal === undefined ? `${name} set to ${amount}` : change.amount === undefined ? `${name} goal set to ${target}` : `${name} set to ${amount}, goal ${target}`,
      type: "success",
      touches: metricKeys(metric, change),
      onUndo: undoWith(
        showToast,
        async () => {
          showChange(metric, undo);
          const back = await writeMetric(metric, undo);
          if (back?.success) showSaved(metric, back);
          else showChange(metric, change);
          return back;
        },
        (back) => (back && !back.success ? back.error : "Failed to undo the edit"),
      ),
    });
  }

  function openGoals() {
    setErrorMsg("");
    setGoalsOpen(true);
  }

  // A new opening of the goals form starts from the goals on screen.
  function startGoals() {
    setGoalsBase(goals);
    setGoalInputs(Object.fromEntries(NUTRITION_GOALS.map((g) => [g.key, String(goals[g.key])])) as Record<NutritionGoal, string>);
  }

  async function handleGoalsSubmit(e: React.FormEvent, { stillOpen }: FormOpening) {
    e.preventDefault();
    const next = Object.fromEntries(NUTRITION_GOALS.map((g) => [g.key, Number(goalInputs[g.key])])) as Record<NutritionGoal, number>;
    const bad = NUTRITION_GOALS.find((g) => !Number.isInteger(next[g.key]) || next[g.key] < g.min || next[g.key] > g.max);
    if (bad) return setErrorMsg(`${bad.label.split(" ")[0]} must be between ${formatNumber(bad.min)} and ${formatNumber(bad.max)}`);
    // Only the goals this edit changed are sent, each with the value the form showed, so an older tab never writes back
    // goals it did not touch nor overwrites one another device changed (D-040).
    const patch: Partial<Goals> = changedFields(goalsBase, next);
    const changed = Object.keys(patch) as NutritionGoal[];
    if (changed.length === 0) return setGoalsOpen(false);
    const previous: Partial<Goals> = valuesOf(goalsBase, changed);
    const fromTo = (from: Partial<Goals>, to: Partial<Goals>) => Object.fromEntries(changed.map((key) => [key, { from: from[key], to: to[key] }]));
    setErrorMsg("");
    const res = await updateTargetsAction(fromTo(previous, patch)).catch(() => null);
    if (!res?.success) return refused(res?.error ?? "Failed to save goals", stillOpen, () => setGoalsOpen(false));
    putGoals(patch);
    if (stillOpen()) setGoalsOpen(false);
    showToast({
      message: "Saved nutrition goals",
      type: "success",
      touches: changed.map((key) => `nutrition_targets:${key}`),
      onUndo: undoWith(
        showToast,
        async () => {
          putGoals(previous);
          const back = await updateTargetsAction(fromTo(patch, previous)).catch(() => null);
          if (!back?.success) putGoals(patch);
          return back;
        },
        (back) => (back && !back.success ? back.error : "Failed to undo the edit"),
      ),
    });
  }

  async function handleSendChatMessage() {
    const text = chatInput.trim();
    if (!text) return;

    const userMsg = { role: "user" as const, text };
    setChatMessages((prev) => [...prev, userMsg]);
    setChatInput("");
    setChatLoading(true);

    // Take the message back so it can be sent again.
    const takeBack = (message: string) => {
      setChatMessages((prev) => prev.filter((m) => m !== userMsg));
      setChatInput(text);
      setStatusMessage(message);
    };

    // The server reads only the last 10 turns and rejects more than 20.
    const history = chatMessages.slice(-10).map((m) => ({ role: m.role, text: m.text }));
    const res = await sendFoodChatMessageAction({
      message: text,
      history,
      date: todayDate,
      time: appTime(),
    }).catch(() => null);
    setChatLoading(false);
    if (!res?.success) return takeBack(res?.error ?? "Failed to send message");
    const { meals } = res;
    setChatMessages((prev) => [...prev, { role: "assistant", text: res.reply, meals, leftOut: res.leftOut }]);
    if (res.freshSummary) setSummary(res.freshSummary);
    if (meals.length) {
      showToast({
        message: `Logged ${meals.length} meal${meals.length === 1 ? "" : "s"}`,
        type: "success",
        touches: mealKeys(meals),
        onUndo: undoLogged(meals, (removed) =>
          setChatMessages((prev) => prev.map((m) => (m.meals ? { ...m, meals: m.meals.filter((x) => !removed.has(x.id)) } : m))),
        ),
      });
    }
  }

  // A meal is its name over two lines of numbers: the calories and protein, then the carbs and fat (D-029).
  const mealRow = (meal: MealData) => (
    <div key={meal.id} className="entry-row" onClickCapture={noteTap}>
      <span className="entry-main entry-stack">
        <span>{visible(meal.name) ? meal.name : "Meal"}</span>
        <span className="muted number-tabular">
          {formatNumber(meal.calories)} kcal · P {formatAmount(meal.protein, 1)}
        </span>
        <span className="muted number-tabular">
          C {formatAmount(meal.carbs, 1)} · F {formatAmount(meal.fat, 1)}
        </span>
      </span>
      <DeleteButton label={`Delete ${mealLabel(meal)}`} onClick={() => once(`meal:${meal.id}`, () => handleDeleteMeal(meal), tappedButton.current)} />
    </div>
  );
  const [shownMeals, moreMeals, mealsDialog] = useMoreDialog(summary.meals, "Today's meals", mealRow);

  const macros = [
    { label: "Calories", value: summary.totals.calories, target: goals.calories, unit: " kcal" },
    { label: "Protein", value: summary.totals.protein, target: goals.proteinGrams, unit: "g" },
    { label: "Carbs", value: summary.totals.carbs, target: goals.carbsGrams, unit: "g" },
    { label: "Fat", value: summary.totals.fat, target: goals.fatGrams, unit: "g" },
  ];
  // A zero goal (carbs and fat allow it) counts as met once anything is eaten.
  const pct = (value: number, target: number) => (target > 0 ? Math.min(100, Math.round((value / target) * 100)) : value > 0 ? 100 : 0);
  const waterPct = pct(summary.metrics.waterMl, goals.waterMl);
  const stepsPct = pct(summary.metrics.steps, goals.steps);
  // Mean of the logged days of the last 7; today comes from the live total, so a tap shows at once.
  const weekAverage = (key: "waterMl" | "steps") => {
    const logged = [...weekMetrics.filter((m) => m.date !== todayDate && m.date >= addDays(todayDate, -6)).map((m) => m[key]), summary.metrics[key]].filter((v) => v > 0);
    return logged.length ? Math.round(logged.reduce((a, b) => a + b, 0) / logged.length) : null;
  };
  const average = (key: "waterMl" | "steps", unit: string) => {
    const v = weekAverage(key);
    return `7-day average · ${v === null ? "—" : `${formatNumber(v)}${unit}`}`;
  };
  const waterTap = (ml: number) => (e: React.MouseEvent) => once("water", () => addWater(ml), e.currentTarget);

  return (
    <Page userName={userName}>
      <Toolbar>
        <Segmented
          label="Health sections"
          value={activeTab}
          options={[
            { value: "daily", label: "Today" },
            { value: "shopping", label: "Shopping", short: "Shop" },
            ...(isClaudeEnabled() ? [{ value: "chat", label: "Assistant", short: "AI" }] : []),
          ]}
          onChange={setActiveTab}
        />
      </Toolbar>

      {activeTab === "daily" && (
        <Dashboard>
          <DashboardMain>
            <Card
              id="macros-title"
              title="Nutrition"
              below
              actions={
                <>
                  <SmallButton onClick={openGoals}>Edit goals</SmallButton>
                  <AddButton onClick={openMealForm}>Add meal</AddButton>
                </>
              }
            >
              <div className="macro-grid">
                {macros.map((m) => (
                  <div key={m.label} className="macro-card">
                    <span className="macro-title">{m.label}</span>
                    <span className="macro-numbers">
                      <AnimatedNumber value={m.value} from={m.value} format={(n) => formatNumber(n)} />
                      <span className="macro-target">
                        / {formatNumber(m.target)}
                        {m.unit}
                      </span>
                    </span>
                    <ProgressBar percent={pct(m.value, m.target)} over={m.value > m.target} />
                  </div>
                ))}
              </div>
            </Card>

            <Card
              id="meals-title"
              title="Meals"
              count={summary.meals.length}
              actions={
                copyableMeals ? (
                  <SmallButton onClick={(e) => once("copy-meals", handleCopyYesterday, e.currentTarget)}>Copy yesterday&apos;s meals</SmallButton>
                ) : undefined
              }
            >
              <ListBox wash className="entries">
                {summary.meals.length === 0 && <EmptyNote>No meals logged today.</EmptyNote>}
                {shownMeals.map(mealRow)}
                {moreMeals}
              </ListBox>
              {mealsDialog}
            </Card>

            <WeightCard today={todayDate} initial={initialWeights} />

            <HistoryCard
              today={todayDate}
              nutrition={nutritionHistory}
              metrics={weekMetrics}
              live={{ meals: summary.meals.length > 0, calories: summary.totals.calories, protein: summary.totals.protein, waterMl: summary.metrics.waterMl, steps: summary.metrics.steps }}
              goals={{ calories: goals.calories, protein: goals.proteinGrams, waterMl: goals.waterMl, steps: goals.steps }}
            />
          </DashboardMain>

          <DashboardAside>
            <Card
              id="water-title"
              title="Water"
              end={<EditButton label="Edit water and goal" onClick={() => openMetricEdit("water")} />}
            >
              <BigNumber value={formatNumber(summary.metrics.waterMl)} of={`/ ${formatNumber(goals.waterMl)} ml`} />
              <ProgressBar percent={waterPct} />
              <p className="muted metric-avg number-tabular">{average("waterMl", " ml")}</p>
              <div className="tap-buttons">
                <button type="button" className="secondary tap-btn" disabled={waterSaving} onClick={waterTap(250)}>
                  +250 ml
                </button>
                <button type="button" className="secondary tap-btn" disabled={waterSaving} onClick={waterTap(500)}>
                  +500 ml
                </button>
              </div>
            </Card>

            <Card
              id="steps-title"
              title="Steps"
              end={<EditButton label="Edit steps and goal" onClick={() => openMetricEdit("steps")} />}
            >
              <BigNumber value={formatNumber(summary.metrics.steps)} of={`/ ${formatNumber(goals.steps)}`} />
              <ProgressBar percent={stepsPct} />
              <p className="muted metric-avg number-tabular">{average("steps", "")}</p>
            </Card>
          </DashboardAside>
        </Dashboard>
      )}

      <ShoppingTab active={activeTab === "shopping"} initialItems={initialShoppingList} initialCategories={initialCategories} initialUnits={initialUnits} boughtBefore={boughtBefore} />

      {isClaudeEnabled() && activeTab === "chat" && (
        <Card id="chat-title" title="Food assistant">
          <div className="chat-log" aria-live="polite">
            {chatMessages.map((msg, index) => (
              <div key={index} className={`chat-msg ${msg.role}`}>
                <div className="chat-bubble">{msg.text}</div>
                {msg.meals?.map((m) => (
                  <div key={m.id} className="chat-tool number-tabular">
                    <strong>Added:</strong> {m.name} · {formatNumber(m.calories)} kcal · {formatAmount(m.protein, 1)}g P ·{" "}
                    {formatAmount(m.carbs, 1)}g C · {formatAmount(m.fat, 1)}g F
                  </div>
                ))}
                {msg.leftOut?.map((line, i) => (
                  // The same line can be left out twice, so the place is the key.
                  <div key={i} className="chat-tool">
                    <strong>Left out:</strong> {line}
                  </div>
                ))}
              </div>
            ))}
            {chatLoading && (
              <div className="chat-msg assistant">
                <div className="chat-bubble typing">Calculating macros...</div>
              </div>
            )}
          </div>

          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              // One message at a time (D-047): chatLoading only labels and disables.
              once("chat", handleSendChatMessage, (e.nativeEvent as SubmitEvent).submitter);
            }}
          >
            <input
              type="text"
              aria-label="Message"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              disabled={chatLoading}
            />
            <button type="submit" disabled={chatLoading || !chatInput.trim()}>
              {chatLoading ? "Sending..." : "Send"}
            </button>
          </form>
        </Card>
      )}

      {/* Opened again while its add is out, also after the page was left, it waits for that add with the amounts it sent,
          so a second Save cannot add the meal again (D-047). A fresh opening keeps what was typed. */}
      <FormModal
        isOpen={isMealModalOpen}
        onClose={() => setIsMealModalOpen(false)}
        title="New meal"
        onSubmit={handleLogMeal}
        error={errorMsg}
        keepsOpening
        snapshot={() => ({ name: mealName, calories: mealCalories, protein: mealProtein, carbs: mealCarbs, fat: mealFat })}
        onOpen={(sent) => {
          if (!sent) return;
          setMealName(sent.name);
          setMealCalories(sent.calories);
          setMealProtein(sent.protein);
          setMealCarbs(sent.carbs);
          setMealFat(sent.fat);
        }}
        canSubmit={mealHasValue(entered)}
      >
        {recentFoods.length > 0 && (
          <div className="recent-foods">
            {recentFoods.length > RECENT_SHOWN && (
              <Field
                label="Search recent foods"
                type="text"
                enterKeyHint="search"
                value={foodQuery}
                onChange={(e) => setFoodQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Enter only searches; it does not save the meal.
                  if (e.key === "Enter") e.preventDefault();
                }}
              />
            )}
            {(() => {
              const search = foodQuery.trim().toLowerCase();
              const shown = search ? recentFoods.filter((f) => f.name.toLowerCase().includes(search)) : recentFoods.slice(0, RECENT_SHOWN);
              if (shown.length === 0) return <EmptyNote>No recent food matches.</EmptyNote>;
              return (
                <div className="recent-foods-list">
                  {shown.map((food) => (
                    <button
                      key={food.name}
                      type="button"
                      className="secondary btn-sm"
                      onClick={() => {
                        setMealName(food.name);
                        setMealCalories(String(food.calories));
                        setMealProtein(String(Number(food.protein)));
                        setMealCarbs(String(Number(food.carbs)));
                        setMealFat(String(Number(food.fat)));
                      }}
                    >
                      {food.name} · {formatNumber(food.calories)} kcal
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
        )}
        <Field label="Name" type="text" maxLength={120} placeholder="Meal" value={mealName} onChange={(e) => setMealName(e.target.value)} />
        <FieldPair>
          <Field
            label="Calories (kcal)"
            type="number"
            inputMode="numeric"
            value={mealCalories}
            onChange={(e) => setMealCalories(e.target.value)}
            className="number-tabular"
          />
          <Field
            label="Protein (g)"
            type="number"
            inputMode="decimal"
            value={mealProtein}
            onChange={(e) => setMealProtein(e.target.value)}
            className="number-tabular"
          />
        </FieldPair>
        <FieldPair>
          <Field
            label="Carbs (g)"
            type="number"
            inputMode="decimal"
            value={mealCarbs}
            onChange={(e) => setMealCarbs(e.target.value)}
            className="number-tabular"
          />
          <Field
            label="Fat (g)"
            type="number"
            inputMode="decimal"
            value={mealFat}
            onChange={(e) => setMealFat(e.target.value)}
            className="number-tabular"
          />
        </FieldPair>
      </FormModal>

      {METRICS.map((metric) => (
        <FormModal
          key={metric}
          isOpen={metricOpen === metric}
          onClose={() => setMetricOpen(null)}
          title={metric === "water" ? "Edit water" : "Edit steps"}
          onSubmit={(e, opening) => handleMetricSubmit(e, metric, opening)}
          error={errorMsg}
          keepsOpening
          onOpen={() => startMetricForm(metric)}
          canSubmit={metricForms[metric].amount !== "" && metricForms[metric].goal !== ""}
        >
          <Field
            label={metric === "water" ? "Water today (ml)" : "Steps today"}
            type="number"
            inputMode="numeric"
            required
            value={metricForms[metric].amount}
            onChange={(e) => setMetricForm(metric, { amount: e.target.value })}
            className="number-tabular"
          />
          <Field
            label={metric === "water" ? "Daily goal (ml)" : "Daily goal (steps)"}
            type="number"
            inputMode="numeric"
            required
            value={metricForms[metric].goal}
            onChange={(e) => setMetricForm(metric, { goal: e.target.value })}
            className="number-tabular"
          />
        </FormModal>
      ))}

      <FormModal
        isOpen={goalsOpen}
        onClose={() => setGoalsOpen(false)}
        title="Edit goals"
        onSubmit={handleGoalsSubmit}
        error={errorMsg}
        keepsOpening
        onOpen={startGoals}
        canSubmit={!Object.values(goalInputs).some((v) => v === "")}
      >
        {NUTRITION_GOALS.map((g) => (
          <Field
            key={g.key}
            label={g.label}
            type="number"
            inputMode="numeric"
            required
            value={goalInputs[g.key]}
            onChange={(e) => setGoalInputs((prev) => ({ ...prev, [g.key]: e.target.value }))}
            className="number-tabular"
          />
        ))}
      </FormModal>
    </Page>
  );
}
