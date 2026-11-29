import { describe, expect, it } from "vitest";
import { healthHistory, historyValues } from "@/lib/health-history";

const today = "2026-11-10";
const live = { meals: false, calories: 0, protein: 0, waterMl: 0, steps: 0 };
const nutrition = [
  { date: "2026-11-09", calories: 2000, protein: 120 },
  { date: "2026-11-07", calories: 0, protein: 0 }, // meals logged at 0 kcal are a value, not a gap
];
const metrics = [
  { date: "2026-11-09", waterMl: 2500, steps: 0 },
  { date: "2026-11-08", waterMl: 0, steps: 9000 },
];

describe("historyValues", () => {
  it("keeps a day with a meal, also at 0, and leaves a day with no meal out", () => {
    expect(historyValues("calories", nutrition, metrics, live, today)).toEqual([
      { date: "2026-11-09", value: 2000 },
      { date: "2026-11-07", value: 0 },
    ]);
  });

  it("leaves a water or steps day at 0 out: nothing logged is a gap, not zero", () => {
    expect(historyValues("waterMl", nutrition, metrics, live, today)).toEqual([{ date: "2026-11-09", value: 2500 }]);
    expect(historyValues("steps", nutrition, metrics, live, today)).toEqual([{ date: "2026-11-08", value: 9000 }]);
  });

  it("takes today from the live values, not from its row", () => {
    const rows = [{ date: today, calories: 1, protein: 1 }, ...nutrition];
    expect(historyValues("calories", rows, [], { ...live, meals: true, calories: 600 }, today)).toContainEqual({ date: today, value: 600 });
    expect(historyValues("calories", rows, [], live, today).some((v) => v.date === today)).toBe(false); // no meal today: a gap
    expect(historyValues("steps", [], [{ date: today, waterMl: 0, steps: 5 }], { ...live, steps: 7000 }, today)).toEqual([{ date: today, value: 7000 }]);
  });
});

describe("healthHistory", () => {
  it("returns one point per day, oldest first, today last, with a gap for a day with no value", () => {
    for (const days of [7, 30, 90]) {
      const h = healthHistory([{ date: "2026-11-09", value: 5 }], today, days);
      expect(h.points).toHaveLength(days);
      expect(h.points[days - 1]).toEqual({ day: today, value: null });
      expect(h.points[days - 2]).toEqual({ day: "2026-11-09", value: 5 });
      expect(h.points[0].day).toBe(days === 7 ? "2026-11-04" : days === 30 ? "2026-10-12" : "2026-08-13");
    }
  });

  it("averages only the days with a value, and only those in the period", () => {
    const values = [
      { date: "2026-11-09", value: 100 },
      { date: "2026-11-05", value: 300 },
      { date: "2026-10-01", value: 1000 },
    ];
    expect(healthHistory(values, today, 7).average).toBe(200);
    expect(healthHistory(values, today, 90).average).toBe(466.6666666666667);
  });

  it("has no average and no goal count when no day has a value", () => {
    expect(healthHistory([], today, 30, 8000)).toMatchObject({ average: null, goalMet: { met: 0, of: 0 } });
    expect(healthHistory([], today, 30).goalMet).toBeNull();
  });

  it("has a goal count of 0 of 0 when only today has a value and it is below the goal (the card then hides the line)", () => {
    expect(healthHistory([{ date: today, value: 800 }], today, 7, 2000).goalMet).toEqual({ met: 0, of: 0 });
  });

  it("counts the goal met among the days with a value, a gap being neither met nor missed", () => {
    const values = [
      { date: "2026-11-09", value: 10000 },
      { date: "2026-11-08", value: 9999 },
      { date: "2026-11-06", value: 12000 },
    ];
    expect(healthHistory(values, today, 7, 10000).goalMet).toEqual({ met: 2, of: 3 });
  });

  it("leaves today out of the goal count while it is below the goal, but keeps it in the average", () => {
    const values = [
      { date: "2026-11-09", value: 2000 },
      { date: "2026-11-08", value: 1000 },
      { date: today, value: 800 },
    ];
    const h = healthHistory(values, today, 7, 2000);
    expect(h.goalMet).toEqual({ met: 1, of: 2 });
    expect(h.average).toBeCloseTo((2000 + 1000 + 800) / 3);
  });

  it("counts today in both once it has reached the goal", () => {
    const values = [
      { date: "2026-11-09", value: 1000 },
      { date: today, value: 2000 },
    ];
    const h = healthHistory(values, today, 7, 2000);
    expect(h.goalMet).toEqual({ met: 1, of: 2 });
    expect(h.average).toBe(1500);
  });
});
