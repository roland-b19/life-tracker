"use client";

import { Card, ChartControls } from "../components/blocks";
import { Segmented } from "../components/segmented";
import { TrendChart } from "../components/trend-chart";
import { useDeviceState } from "../components/device-state";
import { formatNumber } from "@/lib/number-format";
import { healthHistory, historyValues, HISTORY_DAYS, type HistoryMetric } from "@/lib/health-history";

// The measure shown is kept per device (D-041).
const METRIC_KEY = "lt-health-history";
const FIRST_METRIC: string = "calories";

const METRICS: { value: HistoryMetric; label: string; noun: string; unit: string }[] = [
  { value: "calories", label: "Calories", noun: "Calories eaten", unit: " kcal" },
  { value: "protein", label: "Protein", noun: "Protein eaten", unit: " g" },
  { value: "waterMl", label: "Water", noun: "Water drunk", unit: " ml" },
  { value: "steps", label: "Steps", noun: "Steps walked", unit: "" },
];

/**
 * Health's History card (D-083): one measure at a time over 7, 30 or 90 days, a dashed line at today's goal (goals are
 * not stored per day), the average over the days with a value and, for water and steps, the days the goal was met.
 * A day with nothing logged is a gap, not zero. Today's point is the live total on screen, the earlier days the page's rows.
 */
export function HistoryCard({
  today,
  nutrition,
  metrics,
  live,
  goals,
}: {
  today: string;
  nutrition: { date: string; calories: number; protein: number }[];
  metrics: { date: string; waterMl: number; steps: number }[];
  live: { meals: boolean; calories: number; protein: number; waterMl: number; steps: number };
  goals: Record<HistoryMetric, number>;
}) {
  const [stored, setMetric] = useDeviceState(METRIC_KEY, FIRST_METRIC);
  const metric = METRICS.find((m) => m.value === stored) ?? METRICS[0];
  const values = historyValues(metric.value, nutrition, metrics, live, today);
  const goal = goals[metric.value];
  const countsGoal = metric.value === "waterMl" || metric.value === "steps";
  return (
    <Card id="history-title" title="History">
      <ChartControls>
        <Segmented label="History measure" value={metric.value} options={METRICS.map(({ value, label }) => ({ value, label }))} onChange={setMetric} />
      </ChartControls>
      <TrendChart
        noun={metric.noun}
        days={[7, 30, 90]}
        initial={30}
        today={today}
        entries={healthHistory(values, today, HISTORY_DAYS).points.flatMap((p) => (p.value === null ? [] : [{ date: p.day, value: p.value }]))}
        goal={goal}
        line={(days) => {
          const { average, goalMet } = healthHistory(values, today, days, countsGoal ? goal : undefined);
          if (average === null) return null;
          return (
            <>
              <p className="muted metric-avg number-tabular">{`Average over ${days} days: ${formatNumber(Math.round(average))}${metric.unit}`}</p>
              {goalMet && goalMet.of > 0 && <p className="muted metric-avg number-tabular">{`Goal met on ${goalMet.met} of ${goalMet.of} days`}</p>}
            </>
          );
        }}
      />
    </Card>
  );
}
