import { describe, expect, it } from "vitest";
import { deviceLabel, UNKNOWN_DEVICE } from "@/lib/device-label";

const agents = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.37 Mobile/15E148 Safari/604.1",
  ipadSafari: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0",
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  linuxFirefox: "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
  headlessLinux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36",
};

describe("deviceLabel", () => {
  it.each([
    [agents.iphoneSafari, "iPhone · Safari"],
    [agents.iphoneChrome, "iPhone · Chrome"],
    [agents.ipadSafari, "iPad · Safari"],
    [agents.macChrome, "Mac · Chrome"],
    [agents.macSafari, "Mac · Safari"],
    [agents.macFirefox, "Mac · Firefox"],
    [agents.androidChrome, "Android · Chrome"],
    [agents.windowsEdge, "Windows · Edge"],
    [agents.linuxFirefox, "Linux · Firefox"],
    [agents.headlessLinux, "Linux · Chrome"],
  ])("names %s", (agent, label) => {
    expect(deviceLabel(agent)).toBe(label);
  });

  it("says only what it can tell", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0)")).toBe("Windows");
    expect(deviceLabel("Firefox/132.0")).toBe("Firefox");
  });

  it("answers Unknown device when the user agent is missing, empty or says neither", () => {
    expect(deviceLabel(null)).toBe(UNKNOWN_DEVICE);
    expect(deviceLabel(undefined)).toBe(UNKNOWN_DEVICE);
    expect(deviceLabel("")).toBe(UNKNOWN_DEVICE);
    expect(deviceLabel("curl/8.4.0")).toBe(UNKNOWN_DEVICE);
  });

  it("is never longer than 80 characters", () => {
    expect(deviceLabel(`${"x".repeat(5000)} iPhone Safari/1`).length).toBeLessThanOrEqual(80);
  });
});
