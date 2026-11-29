export const UNKNOWN_DEVICE = "Unknown device";

// Order matters: an iPad or iPhone user agent also says "Mac OS X", an Android one also says "Linux".
const systems: [RegExp, string][] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Linux|X11/, "Linux"],
];

// Order matters: Edge and Chrome both say "Safari", Edge also says "Chrome".
const browsers: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const first = (table: [RegExp, string][], text: string) => table.find(([pattern]) => pattern.test(text))?.[1];

/** A short device name from a browser's user agent, such as "iPhone · Safari"; "Unknown device" when it says neither. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const text = userAgent ?? "";
  const label = [first(systems, text), first(browsers, text)].filter(Boolean).join(" · ");
  return (label || UNKNOWN_DEVICE).slice(0, 80);
}
