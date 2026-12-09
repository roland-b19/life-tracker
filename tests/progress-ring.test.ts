import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgressRing } from "../app/components/charts";

describe("ProgressRing at 0%", () => {
  it("draws only the track: no fill, so the round cap leaves no dot", () => {
    // A server render shows the ring's first frame, which starts from 0.
    const html = renderToStaticMarkup(createElement(ProgressRing, { percent: 0, label: "done" }));
    expect(html).toContain("ring-track");
    expect(html).not.toContain("ring-fill");
    expect(html).not.toContain("opacity");
    expect(html).toContain(">0%<");
  });
});
