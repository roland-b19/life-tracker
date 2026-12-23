import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgressRing } from "../app/components/charts";

describe("ProgressRing at 0%", () => {
  it("keeps the fill, so its round cap stays as a dot, with no fade", () => {
    // A server render shows the ring's first frame, which starts from 0.
    const html = renderToStaticMarkup(createElement(ProgressRing, { percent: 0, label: "done" }));
    expect(html).toContain("ring-track");
    expect(html).toContain("ring-fill");
    // A dash of no length at the top: its round caps draw the dot.
    expect(html).toMatch(/stroke-dasharray="0 [\d.]+"/);
    expect(html).not.toContain("opacity");
    expect(html).toContain(">0%<");
  });
});
