import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { toISODate } from "../../src/lib/format-date";
import {
  andSettle,
  appearance,
  asOwner,
  center,
  expectNoSeriousViolations,
  holdWrites,
  hydrationWarnings,
  newDevice,
  onNewConnection,
  signInThroughForm,
  signedInUserId,
  test,
  theme,
  toast,
  undoIn,
  writesIn,
} from "./helpers";

const claudeCard = (page: Page) => page.getByRole("region", { name: "Claude", exact: true });

async function openSettings(page: Page) {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(claudeCard(page)).toBeVisible();
}

// A throwaway value in the shape the form accepts (`sk-ant-` and at least 20 more characters). It is only stored, encrypted
// with the e2e key, and never sent to Claude, so no real token is ever needed or typed.
const fakeToken = () => `sk-ant-e2e-${randomUUID().replaceAll("-", "")}`;

// Fills the token form that is open (its title is "Connect Claude" or "Edit token") and saves it through `andSettle`.
// Shift ends the Save's tap burst (D-043): the closed form's Save may lie over the row's button that the next step taps.
async function saveToken(page: Page, dialogName: "Connect Claude" | "Edit token", token: string) {
  const form = page.getByRole("dialog", { name: dialogName });
  await form.getByLabel("Token").fill(token);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await expect(form).toBeHidden();
  await page.keyboard.press("Shift");
}

async function connect(page: Page, token: string) {
  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  await saveToken(page, "Connect Claude", token);
  await expect(page.getByText("Connected Claude")).toBeVisible();
}

const notConnected = (page: Page) => claudeCard(page).getByText("Not connected.");
const account = (page: Page) => claudeCard(page).getByText("Claude account", { exact: true });

// Tests tagged @a11y run on every project (desktop and phone width, dark and light); the rest run on desktop only, because only the
// axe scan depends on the width and the color scheme (see playwright.config.ts).
test("the Settings page has no serious violations, also with the connect form open and when connected", { tag: "@a11y" }, async ({ signedInPage: page }) => {
  await openSettings(page);
  await expect(notConnected(page)).toBeVisible();
  await expectNoSeriousViolations(page);

  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  await expect(page.getByRole("dialog", { name: "Connect Claude" })).toBeVisible();
  await expectNoSeriousViolations(page);

  await saveToken(page, "Connect Claude", fakeToken());
  await expect(account(page)).toBeVisible();
  await expectNoSeriousViolations(page);
});

test("a signed-in user connects Claude, with a refusal for a bad token and Undo, also after a reload", async ({ signedInPage: page }) => {
  // The sidebar always links to Settings; the Claude card on it needs the Claude flag (the e2e server sets it).
  await page.goto("/health");
  await page.getByRole("navigation", { name: "Main Navigation" }).getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(notConnected(page)).toBeVisible();

  // A token that is not in the shape `claude setup-token` prints is refused, and the message stays in the form.
  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  const form = page.getByRole("dialog", { name: "Connect Claude" });
  await form.getByLabel("Token").fill("not-a-token");
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await expect(form.getByRole("alert")).toHaveText("Please paste the token that claude setup-token prints");
  await expect(notConnected(page)).toBeVisible();

  // The same form takes a valid one.
  await saveToken(page, "Connect Claude", fakeToken());
  await expect(page.getByText("Connected Claude")).toBeVisible();
  await expect(account(page)).toBeVisible();
  await expect(claudeCard(page).getByText(/^Connected \d/)).toBeVisible();

  // Undo disconnects again, also after a reload.
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(notConnected(page)).toBeVisible();
  await openSettings(page);
  await expect(notConnected(page)).toBeVisible();

  // Connect again: the database keeps it across a reload.
  await connect(page, fakeToken());
  await openSettings(page);
  await expect(account(page)).toBeVisible();
});

test("a signed-in user replaces the token and disconnects, with Undo for each, also after a reload", async ({ signedInPage: page }) => {
  await openSettings(page);
  await connect(page, fakeToken());

  // Replace: the form is titled "Edit token"; Undo puts the earlier token back, so the account stays connected.
  await claudeCard(page).getByRole("button", { name: "Replace the Claude token" }).click();
  await saveToken(page, "Edit token", fakeToken());
  await expect(page.getByText("Saved the new Claude token")).toBeVisible();
  await expect(account(page)).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(account(page)).toBeVisible();
  await openSettings(page);
  await expect(account(page)).toBeVisible();

  // Disconnect: the database keeps it across a reload (a reload also drops the toast, so this round has no Undo).
  await andSettle(page, () => claudeCard(page).getByRole("button", { name: "Disconnect Claude" }).click());
  await expect(page.getByText("Disconnected Claude")).toBeVisible();
  await expect(notConnected(page)).toBeVisible();
  await openSettings(page);
  await expect(notConnected(page)).toBeVisible();

  // Connect again, disconnect, then Undo: the account comes back, also after a reload.
  await connect(page, fakeToken());
  await andSettle(page, () => claudeCard(page).getByRole("button", { name: "Disconnect Claude" }).click());
  await expect(notConnected(page)).toBeVisible();
  await andSettle(page, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(account(page)).toBeVisible();
  await openSettings(page);
  await expect(account(page)).toBeVisible();
});

// The page color is the background of <html> (app/globals.css), a light-dark() token. A change of mode fades it while
// data-theme-fade is set (D-025), so it is read once the fade is over; read before the fade starts, it is already final.
async function pageColor(page: Page) {
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-fade");
  return page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
}

async function pick(page: Page, choice: "Auto" | "Light" | "Dark") {
  await appearance(page).getByRole("tab", { name: choice, exact: true }).click();
  await expect(appearance(page).getByRole("tab", { name: choice, exact: true })).toHaveAttribute("aria-selected", "true");
}

test("a signed-in user picks Light or Dark for this device, with no toast, undone by the same switch, also after a reload", async ({ signedInPage: page }) => {
  // The script in <head> changes <html> before React hydrates; React must not warn about either (InlineScript).
  const reactWarnings = hydrationWarnings(page);

  await openSettings(page);
  await expect(appearance(page).getByRole("tab", { name: "Auto", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await theme(page)).toBe("auto");
  const dark = await pageColor(page); // this project's system scheme is dark
  await page.emulateMedia({ colorScheme: "light" });
  const light = await pageColor(page);
  expect(light).not.toBe(dark);

  // Light against a dark system, with no toast (D-066); Auto, picked again, undoes it, and the page follows the system
  // again.
  await page.emulateMedia({ colorScheme: "dark" });
  await pick(page, "Light");
  await expect(page.locator(".toast-item")).toHaveCount(0);
  expect(await theme(page)).toBe("light");
  expect(await pageColor(page)).toBe(light);
  await pick(page, "Auto");
  expect(await theme(page)).toBe("auto");
  expect(await pageColor(page)).toBe(dark);
  await openSettings(page);
  expect(await theme(page)).toBe("auto");

  // Light is kept across a reload.
  await pick(page, "Light");
  await openSettings(page);
  await expect(appearance(page).getByRole("tab", { name: "Light", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await theme(page)).toBe("light");
  expect(await pageColor(page)).toBe(light);

  // Dark against a light system, also after a reload; then Auto follows the light system.
  await page.emulateMedia({ colorScheme: "light" });
  await pick(page, "Dark");
  expect(await pageColor(page)).toBe(dark);
  await openSettings(page);
  await expect(appearance(page).getByRole("tab", { name: "Dark", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await theme(page)).toBe("dark");
  expect(await pageColor(page)).toBe(dark);
  await pick(page, "Auto");
  expect(await theme(page)).toBe("auto");
  expect(await pageColor(page)).toBe(light);

  // A change of mode fades the colors (data-theme-fade, set right before the new data-theme), but not with reduced motion.
  const pickFades = (choice: "Dark" | "Light") =>
    appearance(page)
      .getByRole("tab", { name: choice, exact: true })
      .evaluate(
        (tab: HTMLElement, mode) =>
          new Promise<boolean>((resolve) => {
            const root = document.documentElement;
            new MutationObserver((_, observer) => {
              if (root.dataset.theme !== mode) return;
              observer.disconnect();
              resolve("themeFade" in root.dataset);
            }).observe(root, { attributeFilter: ["data-theme"] });
            tab.click();
          }),
        choice.toLowerCase(),
      );
  expect(await pickFades("Dark")).toBe(true);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-fade");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await pickFades("Light")).toBe(false);

  expect(reactWarnings).toEqual([]);
});

// A theme pick is a write with no toast (D-066): it takes an older Undo toast away, since that Undo would no longer be
// the last change.
test("a theme pick takes an older Undo toast away", async ({ signedInPage: page }) => {
  await openSettings(page);
  await connect(page, fakeToken());
  await expect(undoIn(page, "Connected Claude")).toBeVisible();
  await pick(page, "Dark");
  await expect(page.locator(".toast-item")).toHaveCount(0);
  expect(await theme(page)).toBe("dark");
});

test("a theme kept before D-047 (a raw light or dark) still applies and is kept as JSON from then on; an unreadable one is Auto", async ({ signedInPage: page }) => {
  const stored = () => page.evaluate(() => localStorage.getItem("lt-theme"));
  await openSettings(page);
  await page.evaluate(() => localStorage.setItem("lt-theme", "light"));
  await openSettings(page);
  expect(await theme(page)).toBe("light");
  await expect(appearance(page).getByRole("tab", { name: "Light", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await stored()).toBe(JSON.stringify("light"));

  await page.evaluate(() => localStorage.setItem("lt-theme", "{not json"));
  await openSettings(page);
  expect(await theme(page)).toBe("auto");
  await expect(appearance(page).getByRole("tab", { name: "Auto", exact: true })).toHaveAttribute("aria-selected", "true");
});

// The head script (app/components/theme.ts) must read the stored JSON: if it misses it, the page paints in the system's
// mode and switches once React applies the choice, a flash. An init script records `data-theme` on <html> when <body>
// first appears (the head script has run, React has not) and every value it takes after that.
test("a theme stored as JSON is on <html> from the first paint after a reload, with no change after (no flash) [D-024, D-047]", async ({ signedInPage: page }) => {
  await openSettings(page);
  await pick(page, "Light"); // against this project's dark system scheme
  expect(await page.evaluate(() => localStorage.getItem("lt-theme"))).toBe(JSON.stringify("light"));
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { themes: string[] }).themes = seen;
    new MutationObserver(() => {
      if (!document.body) return; // <html> too may not be there yet when this script runs
      const now = document.documentElement.dataset.theme ?? "auto";
      if (seen.length === 0) seen.push(`body:${now}`);
      else if (!seen.at(-1)!.endsWith(`:${now}`)) seen.push(`attr:${now}`);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-theme"] });
  });
  await openSettings(page);
  await expect(appearance(page).getByRole("tab", { name: "Light", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => theme(page)).toBe("light"); // hydrated, and the choice applied by then whatever the head did
  expect(await page.evaluate(() => (window as unknown as { themes: string[] }).themes)).toEqual(["body:light"]);
});

test("a signed-out visit to /settings comes back to /settings after sign-in, and the connect date is the app's day [PATH, MORE-02]", async ({ page }) => {
  await signInThroughForm(
    page,
    "/settings",
    (page) => connect(page, fakeToken()),
    async (name) => {
      // 22:30 UTC on 1 March is already 2 March in Bucharest, the app's time zone.
      await asOwner((db) =>
        db.query(
          "UPDATE claude_connections SET connected_at = '2026-03-01T22:30:00Z' FROM users WHERE users.id = claude_connections.user_id AND users.issuer = 'dev' AND users.subject = $1",
          [name],
        ),
      );
      await openSettings(page);
      await expect(claudeCard(page).getByText("Connected 02.03.2026")).toBeVisible();
    },
  );
});

test("a double tap on Save connects once [D-043]", async ({ signedInPage: page }) => {
  await openSettings(page);
  const token = fakeToken();
  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  const form = page.getByRole("dialog", { name: "Connect Claude" });
  await form.getByLabel("Token").fill(token);
  expect(await writesIn(page, center(await form.getByRole("button", { name: "Save" }).boundingBox()), token)).toBe(1);
  await expect(account(page)).toBeVisible();
  await expect(page.getByText("Connected Claude")).toHaveCount(1);
});

// An answer belongs to its opening (D-047): a connect lost after its form was cancelled says so in a toast, the form
// opened next starts with no error, and Claude stays not connected.
test("a token save lost after Cancel shows as a toast, not in the form [D-047]", async ({ signedInPage: page }) => {
  await openSettings(page);
  const token = fakeToken();
  const release = await holdWrites(page, token);
  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  const form = page.getByRole("dialog", { name: "Connect Claude" });
  await form.getByLabel("Token").fill(token);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await release(true);
  await expect(toast(page, "Failed to connect Claude")).toBeVisible();
  await expect(notConnected(page)).toBeVisible();

  await claudeCard(page).getByRole("button", { name: "Connect Claude" }).click();
  await expect(form.getByLabel("Token")).toHaveValue("");
  await expect(form.getByRole("alert")).toHaveCount(0);
});

// The Devices card (D-088).
const devicesCard = (page: Page) => page.getByRole("region", { name: "Devices", exact: true });
const deviceRows = (page: Page) => devicesCard(page).locator(".entry-row");

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const WINDOWS_EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0";

// Signs the page's user in once more, as a device with this user agent, through NextAuth's own endpoint; answers the
// cookies of that sign-in (the new device's session token).
async function signInAs(page: Page, userAgent: string) {
  return onNewConnection(page, async (api) => {
    const name = (await (await api.get("/api/auth/session")).json()).user.name as string;
    const { csrfToken } = await (await api.get("/api/auth/csrf")).json();
    const response = await api.post("/api/auth/callback/credentials", { headers: { "user-agent": userAgent }, form: { csrfToken, name, json: "true" } });
    expect(response.ok()).toBe(true);
    return (await api.storageState()).cookies;
  });
}

const sessionCount = async (page: Page) => {
  const user = await signedInUserId(page);
  return (await asOwner((db) => db.query("SELECT 1 FROM user_sessions WHERE user_id = $1", [user]))).rowCount;
};

test("the Devices card has no serious violations with other devices listed", { tag: "@a11y" }, async ({ signedInPage: page }) => {
  await signInAs(page, IPHONE);
  await signInAs(page, WINDOWS_EDGE);
  await openSettings(page);
  await expect(deviceRows(page)).toHaveCount(3);
  await expectNoSeriousViolations(page);
});

test("the Devices card lists the live sessions, signs a device out or all the others, each with Undo that brings them back working", async ({ signedInPage: page, browser }) => {
  const phoneCookies = await signInAs(page, IPHONE);
  await signInAs(page, WINDOWS_EDGE);
  // The phone's own browser: it holds the phone's session token and nothing else of the page.
  const phone = await newDevice(browser, page);
  await phone.addCookies(phoneCookies);
  const phonePage = await phone.newPage();
  const phoneIsSignedIn = async () => {
    await phonePage.goto("/settings");
    return new URL(phonePage.url()).pathname === "/settings";
  };
  try {
    await openSettings(page);
    // Newest use first, this device marked and without a button.
    await expect(deviceRows(page)).toHaveCount(3);
    await expect(deviceRows(page).nth(0)).toContainText("Windows · Edge");
    await expect(deviceRows(page).nth(1)).toContainText("iPhone · Safari");
    await expect(deviceRows(page).nth(2)).toContainText("This device");
    await expect(deviceRows(page).nth(2).getByRole("button")).toHaveCount(0);
    await expect(devicesCard(page).getByText("This device")).toHaveCount(1);
    expect(await phoneIsSignedIn()).toBe(true);

    // One device: gone at once, its token refused, and Undo brings it back working.
    await andSettle(page, () => devicesCard(page).getByRole("button", { name: "Sign out iPhone · Safari" }).click());
    await expect(toast(page, "Signed out iPhone · Safari")).toBeVisible();
    await expect(deviceRows(page)).toHaveCount(2);
    expect(await sessionCount(page)).toBe(2);
    expect(await phoneIsSignedIn()).toBe(false);
    await andSettle(page, () => undoIn(page, "Signed out iPhone · Safari").click());
    await expect(deviceRows(page)).toHaveCount(3);
    await expect(deviceRows(page).nth(1)).toContainText("iPhone · Safari");
    expect(await sessionCount(page)).toBe(3);
    expect(await phoneIsSignedIn()).toBe(true);

    // Everywhere else: this device stays, and Undo brings the others back, also after a reload.
    await andSettle(page, () => devicesCard(page).getByRole("button", { name: "Sign out everywhere else" }).click());
    await expect(toast(page, "Signed out 2 devices")).toBeVisible();
    await expect(deviceRows(page)).toHaveCount(1);
    await expect(deviceRows(page).first()).toContainText("This device");
    await expect(devicesCard(page).getByRole("button", { name: "Sign out everywhere else" })).toBeHidden();
    expect(await sessionCount(page)).toBe(1);
    expect(await phoneIsSignedIn()).toBe(false);
    await andSettle(page, () => undoIn(page, "Signed out 2 devices").click());
    await expect(deviceRows(page)).toHaveCount(3);
    expect(await phoneIsSignedIn()).toBe(true);
    await page.reload();
    await expect(deviceRows(page)).toHaveCount(3);
  } finally {
    await phone.close();
  }
});

// The proof that the sign-in request's own user agent is read (the callback test mocks it): a real browser signs in
// through the form, and its row is named after that browser, not "Unknown device".
test("a sign-in through the form names this device after the browser", async ({ page }) => {
  await signInThroughForm(
    page,
    "/settings",
    async (landed) => {
      await expect(devicesCard(landed)).toBeVisible();
      await expect(deviceRows(landed)).toHaveCount(1);
      await expect(deviceRows(landed).first()).toContainText(/^(Mac|Windows|Linux) · Chrome/);
      await expect(deviceRows(landed).first()).toContainText("This device");
    },
  );
});

// D-087: the Export card sits under Appearance and its links download the signed-in user's data.
test("the Export card downloads all data as JSON and each area as a CSV, named for the file and today", async ({ signedInPage: page }) => {
  await openSettings(page);
  const card = page.getByRole("region", { name: "Export", exact: true });
  await expect(card).toBeVisible();
  const cards = await page.locator("main section[aria-labelledby]").evaluateAll((sections) => sections.map((s) => s.getAttribute("aria-labelledby")));
  expect(cards.slice(0, 2)).toEqual(["appearance-title", "export-title"]);

  const today = toISODate();
  const files = [
    { name: "All data (JSON)", file: "all", ext: "json" },
    { name: "Meals (CSV)", file: "meals", ext: "csv" },
    { name: "Weight (CSV)", file: "weight", ext: "csv" },
    { name: "Water and steps (CSV)", file: "metrics", ext: "csv" },
    { name: "Gym sets (CSV)", file: "gym", ext: "csv" },
    { name: "Tasks (CSV)", file: "tasks", ext: "csv" },
    { name: "Shopping (CSV)", file: "shopping", ext: "csv" },
    { name: "Wishlist (CSV)", file: "wishlist", ext: "csv" },
  ];
  await expect(card.getByRole("link")).toHaveCount(files.length);
  for (const { name, file, ext } of files) {
    const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: `Download ${name}` }).click()]);
    expect(download.suggestedFilename()).toBe(`life-tracker-${file}-${today}.${ext}`);
  }
  await expect(page).toHaveURL(/\/settings$/);
});
