import { describe, expect, it } from "vitest";
import { todoHistory } from "@/lib/todo-history";

const today = "2026-11-10";
const none = { done: 0, total: 0 };
const row = (day: string, done: number, total: number) => ({ day, done, total });
const percents = (h: ReturnType<typeof todoHistory>) => h.points.map((p) => p.percent);

describe("todoHistory", () => {
  it("returns one point per day, oldest first, today last, for 7, 30 and 90 days", () => {
    for (const days of [7, 30, 90] as const) {
      const h = todoHistory([], none, today, days);
      expect(h.points).toHaveLength(days);
      expect(h.points[days - 1].day).toBe(today);
      expect(h.points[0].day).toBe(days === 7 ? "2026-11-04" : days === 30 ? "2026-10-12" : "2026-08-13");
    }
  });

  it("is all gaps with no average when there is no row and nothing today", () => {
    const h = todoHistory([], none, today, 7);
    expect(percents(h)).toEqual([null, null, null, null, null, null, null]);
    expect(h.average).toBeNull();
  });

  it("turns a row into a rounded percent", () => {
    const rows = [row("2026-11-09", 1, 3), row("2026-11-08", 2, 3), row("2026-11-07", 3, 3)];
    expect(percents(todoHistory(rows, none, today, 7)).slice(3, 6)).toEqual([100, 67, 33]);
  });

  it("makes a day whose row has no tasks a gap", () => {
    expect(todoHistory([row("2026-11-08", 0, 0)], none, today, 7).points[4].percent).toBeNull();
  });

  it("makes a day with no row 0% after a row with tasks, and a gap after a row with none", () => {
    const rows = [row("2026-11-05", 2, 4), row("2026-11-08", 0, 0)];
    // 04 before the first row; 05 row; 06 and 07 no row after tasks; 08 row without tasks; 09 no row after none; today
    expect(percents(todoHistory(rows, none, today, 7))).toEqual([null, 50, 0, 0, null, null, null]);
  });

  it("leaves the days before the first row as gaps", () => {
    const p = percents(todoHistory([row("2026-11-08", 1, 2)], none, today, 30));
    expect(p.slice(0, 27).every((v) => v === null)).toBe(true);
    expect(p.slice(27)).toEqual([50, 0, null]);
  });

  it("uses a row before the window to decide the days that have no row", () => {
    expect(percents(todoHistory([row("2026-10-01", 1, 2)], none, today, 7))).toEqual([0, 0, 0, 0, 0, 0, null]);
    expect(percents(todoHistory([row("2026-10-01", 0, 0)], none, today, 7)).every((v) => v === null)).toBe(true);
  });

  it("takes today from the live count, ignoring today's row, and gaps it when the live total is 0", () => {
    const rows = [row("2026-11-09", 1, 1), row(today, 5, 5)];
    expect(todoHistory(rows, { done: 1, total: 4 }, today, 7).points[6].percent).toBe(25);
    expect(todoHistory(rows, none, today, 7).points[6].percent).toBeNull();
  });

  it("ignores rows after today", () => {
    const h = todoHistory([row("2026-11-12", 1, 1)], none, today, 7);
    expect(h.points.every((p) => p.percent === null)).toBe(true);
  });

  it("averages only the days with a value, counting 0% days", () => {
    const rows = [row("2026-11-07", 1, 1), row("2026-11-08", 0, 2)];
    const h = todoHistory(rows, { done: 1, total: 2 }, today, 7);
    // 07 100, 08 0, 09 0 (no row after tasks), today 50
    expect(percents(h)).toEqual([null, null, null, 100, 0, 0, 50]);
    expect(h.average).toBe(37.5);
  });

  it("only counts the days inside the window", () => {
    const rows = [row("2026-11-01", 1, 1), row("2026-11-08", 1, 2)];
    expect(todoHistory(rows, none, today, 7).average).toBe(50 / 6); // 04-07 0, 08 50, 09 0
    expect(todoHistory(rows, none, today, 30).average).toBe(150 / 9); // 01 100, 02-07 0, 08 50, 09 0
  });
});
