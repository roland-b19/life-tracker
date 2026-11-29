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
