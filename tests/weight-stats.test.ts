import { describe, expect, it } from "vitest";
import { weekStart as weekStartOf } from "@/lib/format-date";
import { weightTrend } from "@/lib/weight-stats";

// 2026-11-08 is a Sunday.
const e = (date: string, kilograms: number) => ({ date, kilograms });

describe("weeks", () => {
  it("start on Sunday", () => {
    expect(weekStartOf("2026-11-08")).toBe("2026-11-08");
    expect(weekStartOf("2026-11-10")).toBe("2026-11-08");
    expect(weekStartOf("2026-11-07")).toBe("2026-11-01");
  });
});

describe("weightTrend", () => {
  it("is empty without weigh-ins", () => {
    expect(weightTrend([])).toEqual([]);
  });

  it("starts at the oldest weigh-in and moves a tenth of the gap each day with one", () => {
    const trend = weightTrend([e("2026-11-03", 80), e("2026-11-02", 90), e("2026-11-04", 80)]); // unsorted on purpose
    expect(trend.map((t) => t.date)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04"]);
    expect(trend[0].value).toBe(90);
    expect(trend[1].value).toBeCloseTo(89); // 90 + 0.1 * (80 - 90)
    expect(trend[2].value).toBeCloseTo(88.1); // 89 + 0.1 * (80 - 89)
  });

  it("keeps the trend on a day with no weigh-in, and carries it through the day asked for", () => {
    const trend = weightTrend([e("2026-11-01", 80), e("2026-11-02", 70)], "2026-11-05");
    expect(trend.map((t) => t.date)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]);
    expect(trend.map((t) => t.value)).toEqual([80, 79, 79, 79, 79].map((v) => expect.closeTo(v, 9)));
  });

  it("is one flat value for a single weigh-in", () => {
    expect(weightTrend([e("2026-11-01", 80.4)], "2026-11-03").map((t) => t.value)).toEqual([80.4, 80.4, 80.4]);
  });
});

describe("saveWeightSchema", () => {
  it("accepts two decimals that float math would reject (78.4, 80.1) and refuses three", async () => {
    const { saveWeightSchema } = await import("@/lib/validations/food");
    const id = crypto.randomUUID();
    for (const kilograms of [78.4, 80.1, 72.35]) expect(saveWeightSchema.safeParse({ id, date: "2026-11-11", kilograms }).success).toBe(true);
    expect(saveWeightSchema.safeParse({ id, date: "2026-11-11", kilograms: 78.123 }).success).toBe(false);
  });

  it("refuses a future day, accepts today", async () => {
    const { saveWeightSchema } = await import("@/lib/validations/food");
    const { addDays, toISODate } = await import("@/lib/format-date");
    const id = crypto.randomUUID();
    expect(saveWeightSchema.safeParse({ id, date: toISODate(), kilograms: 80 }).success).toBe(true);
    expect(saveWeightSchema.safeParse({ id, date: addDays(toISODate(), 1), kilograms: 80 }).success).toBe(false);
  });
});
