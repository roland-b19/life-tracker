import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LineChart } from "../app/components/charts";

const render = (props: Partial<Parameters<typeof LineChart>[0]>) =>
  renderToStaticMarkup(
    createElement(LineChart, {
      points: [
        { label: "a", value: null },
        { label: "b", value: null },
      ],
      summary: "chart",
      ...props,
    }),
  );

describe("LineChart goal (D-083)", () => {
  it("draws the empty grid, with no goal line or tick, when there is no data", () => {
    const html = render({ goal: 2000 });
    expect(html).not.toContain("line-goal");
    expect(html).not.toContain("2.000");
    expect(html.match(/line-grid/g)).toHaveLength(3);
    expect(html).toBe(render({}));
  });

  it("draws the goal line when there is data", () => {
    const html = render({
      goal: 2000,
      points: [
        { label: "a", value: 1000 },
        { label: "b", value: 1500 },
      ],
    });
    expect(html).toContain("line-goal");
  });

  it("keeps a goal outside the bounds on the plot", () => {
    const points = [
      { label: "a", value: 10 },
      { label: "b", value: 20 },
    ];
    const ys = (goal: number) => Number(/y1="([\d.-]+)"[^>]*class="line-goal"/.exec(render({ goal, bounds: [0, 100], points }))?.[1]);
    expect(ys(500)).toBe(8);
    expect(ys(-500)).toBe(132);
  });
});

describe("LineChart gaps (D-074)", () => {
  const series = (values: (number | null)[]) => values.map((value, i) => ({ label: `d${i}`, value }));
  // The `d` attribute of the first line (not the second one)
  const pathD = (html: string) => /<path d="([^"]*)" class="line-path"/.exec(html)?.[1] ?? "";
  const count = (d: string, ch: string) => d.split(ch).length - 1;

  it("draws a lone known point as a dot, not a line across the plot", () => {
    const d = pathD(render({ points: series([null, null, null, 50]), gaps: true }));
    expect(d).toContain("h0");
    expect(count(d, "M")).toBe(1);
    expect(count(d, "L")).toBe(0);
    expect(d.startsWith("M592.0")).toBe(true);
  });

  it("leaves the empty days between two points empty", () => {
    const d = pathD(render({ points: series([50, null, null, 80]), gaps: true }));
    expect(count(d, "M")).toBe(2);
    expect(count(d, "L")).toBe(0);
    expect(count(d, "h0")).toBe(2);
  });

  it("joins consecutive points and draws the lone one after a gap as a dot", () => {
    const d = pathD(render({ points: series([50, 60, null, 80]), gaps: true }));
    expect(d).toMatch(/^M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ M[\d.]+ [\d.]+ h0$/);
  });

  it("draws a lone first point as a dot before the next run", () => {
    const d = pathD(render({ points: series([50, null, 60, 70]), gaps: true }));
    expect(d).toMatch(/^M[\d.]+ [\d.]+ h0 M[\d.]+ [\d.]+ L[\d.]+ [\d.]+$/);
  });

  it("draws no line when no day has a value", () => {
    expect(render({ points: series([null, null, null]), gaps: true })).not.toContain("line-path");
  });

  it("keeps the old joined line without gaps", () => {
    const d = pathD(render({ points: series([50, null, null, 80]) }));
    expect(count(d, "M")).toBe(1);
    expect(count(d, "L")).toBe(1);
  });
});
