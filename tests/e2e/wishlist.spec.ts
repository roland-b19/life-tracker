import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  addItem,
  andSettle,
  asOwner,
  burst,
  center,
  countWrites,
  dismissToast,
  expectNoSeriousViolations,
  expectToastWithoutUndo,
  holdRefreshes,
  holdWrites,
  isRefresh,
  itemName,
  loseAnswerOnce,
  openWishlist,
  pauseClock,
  recordStates,
  refreshesDone,
  settled,
  signInThroughForm,
  test,
  toast,
  undoIn,
  wishlistItemState,
} from "./helpers";

// Tests tagged @a11y run on every project (desktop and phone width, dark and light); the rest run on desktop only, because only the
// axe scan depends on the width and the color scheme (see playwright.config.ts).
test("an anonymous visit to the Wishlist goes to a sign-in page without serious violations", { tag: "@a11y" }, async ({ page }) => {
  await page.goto("/wishlist");
  await expect(page).toHaveURL(/\/signin\?next=%2Fwishlist$/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expectNoSeriousViolations(page);
});

test("the Wishlist has no serious violations", { tag: "@a11y" }, async ({ signedInPage: page }) => {
  await openWishlist(page);
  await expectNoSeriousViolations(page);
});

test("a toast is said once, by the one status region that holds the stack, without serious violations [A12]", { tag: "@a11y" }, async ({
  signedInPage: page,
}) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "10");
  await andSettle(page, () => page.getByRole("button", { name: `Delete ${name}`, exact: true }).click());
  const message = page.getByRole("status").getByText(`Removed "${name}"`, { exact: true });
  await expect(message).toBeVisible();
  // The live regions the message sits in: exactly one, which reads only what is added, not the whole stack again.
  const regions = await message.evaluate((el) => {
    const live: { atomic: string | null }[] = [];
    for (let at: Element | null = el; at; at = at.parentElement) {
      const role = at.getAttribute("role");
      const polite = at.getAttribute("aria-live");
      if ((polite && polite !== "off") || role === "status" || role === "alert" || role === "log") live.push({ atomic: at.getAttribute("aria-atomic") });
    }
    return live;
  });
  expect(regions).toEqual([{ atomic: "false" }]);
  await expectNoSeriousViolations(page);
});

// D-066: an add shows on screen and nowhere else; its row's Delete takes it back, and that delete has the Undo.
test("a signed-in user adds an item without a toast, takes it back with Delete and restores it with Undo [D-066]", async ({
  signedInPage: page,
}) => {
  await openWishlist(page);

  const name = itemName();
  const row = page.getByText(name, { exact: true });
  const total = page.getByRole("region", { name: "Estimated investment · All" });
  // The total counts up over about 600 ms, so it is checked with a retrying assertion.
  const expectTotal = (amount: string) => expect(total).toHaveText(new RegExp(`^Estimated investment · All\\s*${amount} RON$`));

  await addItem(page, name, "1234");
  await expectTotal("1\\.234");
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await page.reload();
  await expect(row).toBeVisible();

  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await expect(row).toBeHidden();
  await expectTotal("0");
  await undoIn(page, `Removed "${name}"`).click();
  await expect(row).toBeVisible();
  await expectTotal("1\\.234");
});

// D-066: an Undo toast has no timer. It goes at the next write (an add, which shows no toast, included), on leaving the
// page and on ✕, and a newer toast takes its place, so one is on screen at a time.
test("an Undo toast stays a minute and goes at the next write, on leaving the page and on ✕; a newer one replaces it [D-066]", async ({
  signedInPage: page,
}) => {
  await page.clock.install();
  await openWishlist(page);
  const [a, b, c, d] = [itemName(), itemName(), itemName(), itemName()];
  for (const name of [a, b, c]) await addItem(page, name, "10");
  const remove = (name: string) => andSettle(page, () => page.getByRole("button", { name: `Delete ${name}`, exact: true }).click());

  await remove(a);
  await expect(undoIn(page, `Removed "${a}"`)).toBeVisible();
  await page.clock.runFor(60_000);
  await expect(undoIn(page, `Removed "${a}"`)).toBeVisible();
  await addItem(page, d, "10");
  await expect(page.locator(".toast-item")).toHaveCount(0);

  await remove(b);
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: `Edit ${c}`, exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit item" });
  await form.getByLabel("Price (RON)").fill("15");
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await expect(undoIn(page, `Saved "${c}"`)).toBeVisible();
  await expect(page.locator(".toast-item")).toHaveCount(1);

  const nav = page.getByRole("navigation", { name: "Main Navigation" });
  await nav.getByRole("link", { name: "Tasks" }).click();
  await expect(page).toHaveURL(/\/todos$/);
  await expect(page.locator(".toast-item")).toHaveCount(0);
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await expect(page).toHaveURL(/\/wishlist$/);

  await remove(c);
  await expect(undoIn(page, `Removed "${c}"`)).toBeVisible();
  await dismissToast(page, `Removed "${c}"`);
  await expect(page.getByText(d, { exact: true })).toBeVisible();
});

// D-066: while a toast shows, the page keeps room under its last row, so the row scrolls clear of the toast.
test.describe("at phone width", () => {
  test.use({ viewport: { width: 375, height: 600 } });

  test("the page's last row scrolls fully above the toast [D-066]", async ({ signedInPage: page }) => {
    await openWishlist(page);
    const names = [1, 2, 3, 4, 5].map(() => itemName());
    for (const name of names) await addItem(page, name, "10");
    await andSettle(page, () => page.getByRole("button", { name: `Delete ${names[0]}`, exact: true }).click());
    const shown = toast(page, `Removed "${names[0]}"`);
    await expect(shown).toBeVisible();
    // Scrolled to the end, the lowest box of the page's content (whatever card comes last, not a fixed button) ends
    // above the toast.
    const contentBottom = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const inFlow = (el: Element) => {
        for (let at: Element | null = el; at && at.tagName !== "MAIN"; at = at.parentElement)
          if (["fixed", "sticky"].includes(getComputedStyle(at).position)) return false;
        return true;
      };
      return Math.max(...[...document.querySelectorAll("main *")].filter(inFlow).map((el) => el.getBoundingClientRect().bottom));
    });
    expect(contentBottom).toBeLessThanOrEqual((await shown.boundingBox())!.y);
  });
});

// The toast waits for the write it reports before it runs an Undo (conventions, Undo keys): an Undo tapped while the
// delete is still out puts the item back once the delete has answered, for good.
test("an Undo tapped while the delete is unanswered restores the item once the delete answers", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  const row = page.getByText(name, { exact: true });
  await addItem(page, name);

  const release = await holdWrites(page);
  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await expect(row).toBeHidden();
  await undoIn(page, `Removed "${name}"`).click();
  // The restore is the write that sends the item's createdAt; the delete sends only its id.
  await andSettle(page, async () => release(), `"createdAt"`);
  await expect(row).toBeVisible();

  await page.reload();
  await expect(row).toBeVisible();
});

// ...and one whose delete is then lost writes nothing: there was nothing to undo, and the failed delete has put the item
// back and said why.
test("an Undo tapped while the delete is unanswered sends no restore when the delete is lost", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  const row = page.getByText(name, { exact: true });
  await addItem(page, name);

  const restores = countWrites(page, `"createdAt"`);
  const release = await holdWrites(page);
  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await expect(row).toBeHidden();
  await undoIn(page, `Removed "${name}"`).click();
  await release(true);
  await expect(toast(page, "Failed to remove item")).toBeVisible();
  await expect(row).toBeVisible();
  await settled(page);
  expect(restores).toHaveLength(0);

  await page.reload();
  await expect(row).toBeVisible();
});

// A quick double tap on a form's Save (FormModal, D-043) saves once, and its second tap does not land on what lies under
// the closed dialog: here another item's Edit button, lined up under Save. Both at desktop and at phone width.
for (const size of [
  { width: 1280, height: 720 },
  { width: 375, height: 812 },
]) {
  test(`a double tap on a form's Save saves once and opens nothing under it, at ${size.width} wide`, async ({ signedInPage: page }) => {
    test.slow();
    await page.setViewportSize(size);
    await openWishlist(page);
    const names = [1, 2, 3, 4].map(() => itemName());
    for (const name of names) {
      await addItem(page, name);
    }

    // One item's Edit is lined up under Save of another item's Edit form. The page cannot scroll while the form is
    // open, so it is lined up first, and the form then opens without a scroll (a dispatched click).
    const [under, edited] = [names[0], names[1]];
    const openEdit = page.getByRole("button", { name: `Edit ${edited}`, exact: true });
    const form = page.getByRole("dialog", { name: "Edit item" });
    await openEdit.click();
    const saveBox = await form.getByRole("button", { name: "Save" }).boundingBox();
    const save = center(saveBox);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toBeHidden();
    const edit = page.getByRole("button", { name: `Edit ${under}`, exact: true });
    await page.evaluate((dy) => window.scrollBy(0, dy), center(await edit.boundingBox()).y - save.y);
    const spot = { x: center(await edit.boundingBox()).x, y: save.y };
    expect(Math.abs(center(await edit.boundingBox()).y - spot.y)).toBeLessThan(10);
    expect(spot.x).toBeGreaterThan(saveBox!.x);
    expect(spot.x).toBeLessThan(saveBox!.x + saveBox!.width);

    await openEdit.dispatchEvent("click");
    await form.getByLabel("Link or store (optional)").fill("example.com");
    expect(await burst(page, spot)).toBe(1);
    await expect(page.getByText(`Saved "${edited}"`, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The other item's Edit is where the second tap landed: the guard, not a miss, kept its form closed.
    expect(Math.abs(center(await edit.boundingBox()).y - spot.y)).toBeLessThan(10);
  });
}

// The guard's per-target lock (D-043; the form is one target) on its own: a form submitted again after the tap burst is over, while
// its first save is still unanswered, saves nothing more. The answer is held past the burst; Save and the fields are
// disabled while saving, so the second submit is the form's own requestSubmit().
test("a form submitted again while its save is unanswered saves once", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  const writes = countWrites(page, `"name":"${name}"`);
  const release = await holdWrites(page);

  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Price (RON)").fill("100");
  // Counts the form's submits, so the test knows the second one really happened.
  await page.evaluate(() => {
    const w = window as typeof window & { submits?: number };
    w.submits = 0;
    window.addEventListener("submit", () => (w.submits! += 1), true);
  });
  const submits = () => page.evaluate(() => (window as typeof window & { submits?: number }).submits);
  await form.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  // A keydown ends the tap burst, so only the lock stands in the way of the next submit.
  await page.keyboard.press("Shift");
  await form.locator("form").evaluate((f: HTMLFormElement) => f.requestSubmit());
  expect(await submits()).toBe(2);
  expect(writes).toHaveLength(1);

  await andSettle(page, async () => release(), `"name":"${name}"`);
  // Server actions are sent one at a time, so a second save would go out right after the first answer, well before
  // the refresh the page makes 600 ms after its last answer; `settled` then covers anything sent before that.
  await page.waitForRequest((r) => isRefresh(page, r));
  await settled(page);
  expect(writes).toHaveLength(1);
  await expect(page.getByText(name, { exact: true })).toHaveCount(1);
});

// An item's row, found by what it holds rather than by its class: the innermost element with both its name and its
// Edit button.
const itemRow = (page: Page, name: string) =>
  page
    .locator("*")
    .filter({ has: page.getByText(name, { exact: true }) })
    .filter({ has: page.getByRole("button", { name: `Edit ${name}`, exact: true }) })
    .last();

test("a signed-out visit to /wishlist goes to the sign-in form, which comes back to /wishlist [PATH]", async ({ page }) => {
  await signInThroughForm(page, "/wishlist", (page) => expect(page.getByRole("button", { name: "Add item" })).toBeVisible());
});

test("a price keeps its cents in the badge, the total and the edit form, in the app's number format [WISH-05, WISH-08]", async ({
  signedInPage: page,
}) => {
  await openWishlist(page);
  const [a, b] = [itemName(), itemName()];
  await addItem(page, a, "1234,5");
  await addItem(page, b, "100");
  await expect(itemRow(page, a)).toContainText("1.234,50 RON");
  await expect(itemRow(page, b)).toContainText("100 RON");
  const total = page.getByRole("region", { name: "Estimated investment · All" });
  await expect(total).toHaveText(/^Estimated investment · All\s*1\.334,50 RON$/);
  await page.getByRole("button", { name: `Edit ${a}`, exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Edit item" }).getByLabel("Price (RON)")).toHaveValue("1.234,50");
});

test("the total names the open tab, and the tab and the sort are kept on this device [WISH-09, WISH-11]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const [cheap, dear] = [`E2E cheap ${randomUUID().slice(0, 8)}`, `E2E dear ${randomUUID().slice(0, 8)}`];
  await addItem(page, cheap, "10");
  await addItem(page, dear, "1000");
  await page.getByRole("tab", { name: "< 250" }).click();
  await expect(page.getByRole("region", { name: "Estimated investment · < 250" })).toHaveText(/10 RON$/);
  await page.getByRole("tab", { name: "All" }).click();
  await page.getByLabel("Sort items").selectOption({ label: "Price ↓" });
  // The rows in their order, by their Edit buttons' names
  const edits = page.getByRole("button", { name: new RegExp(`^Edit (${dear}|${cheap})$`) });
  const inOrder = async (...names: string[]) => {
    await expect(edits).toHaveCount(names.length);
    for (const [i, n] of names.entries()) await expect(edits.nth(i)).toHaveAccessibleName(`Edit ${n}`);
  };
  await inOrder(dear, cheap);
  await page.getByRole("tab", { name: "750+" }).click();
  await page.reload();
  await expect(page.getByRole("region", { name: "Estimated investment · 750+" })).toHaveText(/1\.000 RON$/);
  await page.getByRole("tab", { name: "All" }).click();
  await expect(page.getByLabel("Sort items")).toHaveValue("price-desc");
  await inOrder(dear, cheap);
});

test("too-long text shows the server's words in the form and keeps what was typed [WISH-06]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  const long = "x".repeat(121);
  await form.getByLabel("Name", { exact: true }).fill(long);
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(long);
  await form.getByLabel("Price (RON)").fill("10");
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await expect(form.getByText("Too long (max 120)")).toBeVisible();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(long);
});

test("a double tap on an item's Delete deletes it once [WISH-01]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const [a, b] = [itemName(), itemName()];
  await addItem(page, a, "10");
  await addItem(page, b, "20");
  const remove = page.getByRole("button", { name: `Delete ${b}`, exact: true });
  expect(await burst(page, center(await remove.boundingBox()))).toBe(1);
  await expect(page.getByText(`Removed "${b}"`, { exact: true })).toHaveCount(1);
  await expect(page.getByText(a, { exact: true })).toBeVisible();
  await expect(page.getByText(/^Failed/)).toHaveCount(0);
});

// D-066: the next write replaces the category delete's toast; nothing is left that could undo the item's move.
test("a category delete's toast goes once an item it moved is edited [D-040, D-066]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const category = `cat${randomUUID().slice(0, 6)}`;
  await page.getByRole("button", { name: "Add category" }).click();
  const catForm = page.getByRole("dialog", { name: "New category" });
  await catForm.getByLabel("Name", { exact: true }).fill(category);
  await andSettle(page, () => catForm.getByRole("button", { name: "Save" }).click(), `"name":"${category}"`);
  await expect(catForm).toBeHidden();
  const name = itemName();
  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Price (RON)").fill("10");
  await form.getByLabel("Category").selectOption(category);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${name}"`);
  await page.keyboard.press("Shift");
  await andSettle(page, () => page.getByRole("button", { name: `Delete category ${category}`, exact: true }).click());
  const removed = `Removed "${category}"`;
  await expect(undoIn(page, removed)).toBeVisible();
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit item" });
  await edit.getByLabel("Price (RON)").fill("12");
  await andSettle(page, () => edit.getByRole("button", { name: "Save" }).click());
  await expect(undoIn(page, `Saved "${name}"`)).toBeVisible();
  await expect(toast(page, removed)).toHaveCount(0);
});

// "Already added" is a note, which leaves after 5 s: the page's clock stands still from Save again on.
test("an add whose answer was lost, saved again, adds once and says it was already added [D-040]", async ({ signedInPage: page }) => {
  await page.clock.install();
  await openWishlist(page);
  const name = itemName();
  // The first add reaches the server, but its answer never comes back.
  await loseAnswerOnce(page, `"name":"${name}"`);
  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Price (RON)").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Failed to save item. Please try again.")).toBeVisible();
  await page.keyboard.press("Shift");
  await pauseClock(page);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${name}"`);
  await expectToastWithoutUndo(page, `Already added "${name}"`);
  await page.clock.resume();
  await page.reload();
  await expect(page.getByText(name, { exact: true })).toHaveCount(1);
});

test("an edit sends only what it changed, so another tab's change to the item stays [MORE-08, D-040]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "100");
  // This tab opens the edit form; another tab then changes the price.
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit item" });
  const other = await page.context().newPage();
  try {
    await openWishlist(other);
    await other.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    const otherForm = other.getByRole("dialog", { name: "Edit item" });
    await otherForm.getByLabel("Price (RON)").fill("300");
    await andSettle(other, () => otherForm.getByRole("button", { name: "Save" }).click());
    await expect(other.getByText(`Saved "${name}"`, { exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
  // This form still shows the old price; it renames only.
  await expect(form.getByLabel("Price (RON)")).toHaveValue("100");
  await form.getByLabel("Name", { exact: true }).fill(`${name} v2`);
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click());
  await page.reload();
  await expect(itemRow(page, `${name} v2`)).toContainText("300 RON");
});

test("an item deleted in one tab leaves another tab after its refresh, without a reload [SERVER-STATE]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "10");
  const other = await page.context().newPage();
  try {
    await openWishlist(other);
    await expect(other.getByText(name, { exact: true })).toBeVisible();
    // A mark on the window: a reload would drop it.
    await other.evaluate(() => Object.assign(window, { kept: true }));
    await andSettle(page, () => page.getByRole("button", { name: `Delete ${name}`, exact: true }).click());
    await expect(other.getByText(name, { exact: true })).toBeHidden();
    expect(await other.evaluate(() => (window as Window & { kept?: boolean }).kept)).toBe(true);
  } finally {
    await other.close();
  }
});

test("a New item form opened while an earlier save is unanswered stays open when that save answers [WISH-12]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const [first, second] = [itemName(), itemName()];
  const release = await holdWrites(page, `"name":"${first}"`);
  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  await form.getByLabel("Name", { exact: true }).fill(first);
  await form.getByLabel("Price (RON)").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Add item" }).click();
  await form.getByLabel("Name", { exact: true }).fill(second);
  await andSettle(page, async () => release(), `"name":"${first}"`);
  await expect(page.getByText(first, { exact: true })).toBeVisible();
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(second);
  await form.getByLabel("Price (RON)").fill("20");
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${second}"`);
  await expect(page.getByText(second, { exact: true })).toBeVisible();
  await expect(form).toBeHidden();
});

test("a refusal that answers after the form was closed with Cancel shows the server's words in a toast, and nothing is saved [D-040]", async ({
  signedInPage: page,
}) => {
  await openWishlist(page);
  const name = `${itemName()} ${"x".repeat(120)}`;
  const release = await holdWrites(page, `"name":"${name}"`);
  await page.getByRole("button", { name: "Add item" }).click();
  const form = page.getByRole("dialog", { name: "New item" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Price (RON)").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await andSettle(page, async () => release(), `"name":"${name}"`);
  await expect(toast(page, "Too long (max 120)")).toBeVisible();
  await expect(form).toBeHidden();
  expect((await asOwner((db) => db.query("SELECT 1 FROM wishlist_items WHERE name = $1", [name]))).rowCount).toBe(0);
});

test("an edit's Undo puts back on screen only the fields it undoes, so another tab's change to the item stays [D-040]", async ({
  signedInPage: page,
}) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "100");
  // This tab opens the edit form; another tab then changes the price; this form renames only.
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit item" });
  const other = await page.context().newPage();
  try {
    await openWishlist(other);
    await other.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    const otherForm = other.getByRole("dialog", { name: "Edit item" });
    await otherForm.getByLabel("Price (RON)").fill("300");
    await andSettle(other, () => otherForm.getByRole("button", { name: "Save" }).click());
    await expect(other.getByText(`Saved "${name}"`, { exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
  await form.getByLabel("Name", { exact: true }).fill(`${name} v2`);
  // The refresh the rename leaves due has landed before the Undo, so nothing but the Undo changes the row meanwhile.
  await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${name} v2"`);
  await refreshesDone(page);
  await settled(page);
  await expect(itemRow(page, `${name} v2`)).toContainText("300 RON");
  // The Undo's answer is held: the screen shows the old name and keeps the other tab's price.
  const release = await holdWrites(page, `"name":"${name}"`);
  await page.keyboard.press("Shift");
  await undoIn(page, `Saved "${name} v2"`).click();
  await expect(itemRow(page, name)).toContainText("300 RON");
  await andSettle(page, async () => release(), `"name":"${name}"`);
  await expect(itemRow(page, name)).toContainText("300 RON");
});

test("an edit's Undo keeps on screen another tab's change made after the save, also when the Undo fails [D-040]", async ({
  signedInPage: page,
}) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "100");
  const undo = undoIn(page, `Saved "${name} v2"`);
  // Another tab has the item's edit form open with a new price, saved only after this tab's rename.
  const other = await page.context().newPage();
  try {
    await openWishlist(other);
    await other.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    const otherForm = other.getByRole("dialog", { name: "Edit item" });
    await otherForm.getByLabel("Price (RON)").fill("300");
    await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    const form = page.getByRole("dialog", { name: "Edit item" });
    await form.getByLabel("Name", { exact: true }).fill(`${name} v2`);
    await andSettle(page, () => form.getByRole("button", { name: "Save" }).click(), `"name":"${name} v2"`);
    await undo.hover(); // keeps the toast open meanwhile
    await expect(itemRow(page, `${name} v2`)).toContainText("100 RON");
    // The other tab's save reaches this tab with the refresh it tells it to run.
    await andSettle(other, () => otherForm.getByRole("button", { name: "Save" }).click());
    await expect(itemRow(page, `${name} v2`)).toContainText("300 RON");
  } finally {
    await other.close();
  }
  // The Undo's answer is held, then fails: the screen shows the old name while held and the new one after, the other
  // tab's price throughout. A failed answer leaves no refresh due, so only the Undo changes the row.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/wishlist", async (route) => {
    if (route.request().method() !== "POST" || !(route.request().postData() ?? "").includes(`"name":"${name}"`)) return route.fallback();
    await held;
    await route.fulfill({ status: 500, contentType: "text/plain", body: "boom" });
  });
  await undo.click();
  await expect(itemRow(page, name)).toContainText("300 RON");
  release();
  await expect(page.getByText("Failed to undo the edit")).toBeVisible();
  await expect(itemRow(page, `${name} v2`)).toContainText("300 RON");
  // The Retry writes the old name back and keeps the price. The refresh its answer leaves due is held, so the row checked
  // is the one the answer put on screen, not one the refresh corrected: the page asks for that refresh 600 ms after the
  // answer, by when the answer is on screen.
  await page.unroute("**/wishlist");
  const releaseRefresh = await holdRefreshes(page);
  const refreshAsked = page.waitForRequest((r) => isRefresh(page, r));
  await andSettle(page, () => page.getByRole("button", { name: "Retry" }).click(), `"name":"${name}"`);
  await refreshAsked;
  await expect(itemRow(page, name)).toContainText("300 RON");
  await releaseRefresh();
});

// The browser keeps a copy of each page seen (staleTimes in next.config.ts), and only a refresh drops it. A tap on a
// link while a write is unanswered, or before the refresh it left due, waits until that refresh has started
// (app/providers.tsx), so the page it opens is never older than the last write. Each test records every state the page
// goes through (a MutationObserver, which sees each DOM change; the document stays across client navigations), so no
// state slips between two checks and nothing waits by time.

/**
 * For `recordStates`: the Wishlist's categories card, its names or "empty". Tasks has a categories card of its own, so
 * only the Wishlist counts.
 */
function wishlistCategoriesState() {
  if (location.pathname !== "/wishlist") return undefined;
  const card = [...document.querySelectorAll("section")].find((s) => /^Categories\b/.test(s.querySelector("h2")?.textContent ?? ""));
  if (!card) return undefined;
  const names = [...card.querySelectorAll(".category-name")].map((n) => n.textContent);
  return card.textContent?.includes("No categories yet.") ? "empty" : names.join(",");
}

/**
 * Adds two categories, deletes the second while its answer is held, goes to Tasks and back on the given navigation
 * while it is held, then again after the answer. The card never shows the deleted category again, nor no categories.
 */
async function deleteThenNavigate(page: Page, navigation: string, press: (target: Locator) => Promise<void>) {
  await openWishlist(page);
  const [kept, deleted] = [`cat${randomUUID().slice(0, 6)}`, `cat${randomUUID().slice(0, 6)}`];
  const card = page.getByRole("region", { name: /^Categories/ });
  for (const category of [kept, deleted]) {
    await press(page.getByRole("button", { name: "Add category" }));
    const form = page.getByRole("dialog", { name: "New category" });
    await form.getByLabel("Name", { exact: true }).fill(category);
    await andSettle(page, () => press(form.getByRole("button", { name: "Save" })), `"name":"${category}"`);
    await expect(form).toBeHidden();
  }
  // No wait for the refresh after these adds: a tap right after them is the case to cover.
  const release = await holdWrites(page, `"name":"${deleted}"`);
  await press(page.getByRole("button", { name: `Delete category ${deleted}`, exact: true }));
  await expect(card.getByText(deleted, { exact: true })).toBeHidden();
  const seen = await recordStates(page, wishlistCategoriesState);
  // Marks the document: a full reload would drop it.
  await page.evaluate(() => Object.assign(window, { kept: true }));
  const nav = page.getByRole("navigation", { name: navigation });
  await press(nav.getByRole("link", { name: "Tasks" }));
  await settled(page);
  await press(nav.getByRole("link", { name: "Wishlist" }));
  await settled(page);
  await andSettle(page, async () => release(), `"name":"${deleted}"`);
  await expect(page).toHaveURL(/\/wishlist$/);
  await expect(card.getByText(kept, { exact: true })).toBeVisible();
  // Tasks and back again, now that the delete has answered
  await press(nav.getByRole("link", { name: "Tasks" }));
  await expect(page).toHaveURL(/\/todos$/);
  await press(nav.getByRole("link", { name: "Wishlist" }));
  await expect(page).toHaveURL(/\/wishlist$/);
  await expect(card.getByText(kept, { exact: true })).toBeVisible();
  await settled(page);
  expect(await seen()).toEqual([kept]);
  expect(await page.evaluate(() => (window as Window & { kept?: boolean }).kept)).toBe(true);
}

test("Tasks and back while a category delete is unanswered never shows the deleted category or no categories [WISH-13]", async ({
  signedInPage: page,
}) => {
  await deleteThenNavigate(page, "Main Navigation", (target) => target.click());
});

test.describe("at phone width with touch", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("Tasks and back while a category delete is unanswered never shows the deleted category or no categories [WISH-13]", async ({
    signedInPage: page,
  }) => {
    await deleteThenNavigate(page, "Mobile Navigation", (target) => target.tap());
  });
});

test("Tasks and back right after an add never shows the list without the new item [WISH-13]", async ({ signedInPage: page }) => {
  await openWishlist(page);
  const name = itemName();
  await addItem(page, name, "7");
  // Each state from now on: the item list with the item or without it while the Wishlist is on screen, else the page
  const seen = await recordStates(page, wishlistItemState, name);
  // Tasks and back at once, well within the 600 ms after which the refresh would come on its own
  const nav = page.getByRole("navigation", { name: "Main Navigation" });
  await nav.getByRole("link", { name: "Tasks" }).click();
  await expect(page).toHaveURL(/\/todos$/);
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await expect(page).toHaveURL(/\/wishlist$/);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Estimated investment · All" })).toHaveText(/^Estimated investment · All\s*7 RON$/);
  await settled(page);
  expect(await seen()).toEqual(["item", "/todos", "item"]);
});
